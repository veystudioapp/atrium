/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ClaudeMissingError, runClaude, type ClaudeRunResult } from './claude';
import { fetchTaskComments, fetchTaskDetails, type ClickUpComment } from './clickup';
import { prepareWorktree, removeWorktree } from './git';
import type { PullRequest } from './github';
import type { AttentionKind, RunStore, WorkflowRun } from './runs';
import { quoteShellArgument } from './shell';
import { branchName, formatTaskContext } from './taskContext';
import type { TaskCard } from './tasks';

/** The length at which a stage's report, which the later stages read, is cut short. */
const maxReportLength = 8_000;

/** A stage of the `clickupboard.workflow.stages` setting. */
export interface WorkflowStage {
	readonly id: string;
	readonly label: string;
	/** What the agent does in the stage. `${name}` placeholders take the values of the run. */
	readonly prompt: string;
}

/** How the stages run, from the `clickupboard.workflow.*` settings. */
interface WorkflowSettings {
	readonly claudePath: string;
	readonly model: string | undefined;
	readonly permissionMode: string;
	readonly allowedTools: readonly string[];
	readonly maxParallel: number;
	readonly maxBudgetUsd: number;
	readonly worktreesFolder: string;
	readonly baseRef: string;
}

/** How a stage starts: in a new session, or as a reply in the stage's session. */
type StageStart = { readonly kind: 'new' } | { readonly kind: 'reply'; readonly message: string };

/** What a task's run needs to be queued. */
export interface EnqueueOptions {
	readonly listId: string;
	readonly apiToken: string;
	readonly card: TaskCard;
	readonly pullRequests: readonly PullRequest[];
	readonly repository: vscode.Uri;
}

/** Reads the `clickupboard.workflow.stages` setting, leaving out invalid entries. */
export function readStages(): WorkflowStage[] {
	const stages = vscode.workspace.getConfiguration('clickupboard').get<WorkflowStage[]>('workflow.stages', []);
	const seen = new Set<string>();
	return stages
		.filter(stage => stage && typeof stage === 'object' && typeof stage.label === 'string' && stage.label.trim() && typeof stage.prompt === 'string' && stage.prompt.trim())
		.map(stage => ({ id: typeof stage.id === 'string' && stage.id.trim() ? stage.id.trim() : stage.label.trim(), label: stage.label.trim(), prompt: stage.prompt }))
		.filter(stage => !seen.has(stage.id) && !!seen.add(stage.id));
}

/** Returns the most runs that run at once. */
export function readMaxParallel(): number {
	return readSettings().maxParallel;
}

function readSettings(): WorkflowSettings {
	const configuration = vscode.workspace.getConfiguration('clickupboard.workflow');
	const permissionMode = configuration.get<string>('permissionMode', 'acceptEdits');
	return {
		claudePath: configuration.get<string>('claudePath', '').trim() || 'claude',
		model: configuration.get<string>('model', '').trim() || undefined,
		permissionMode: ['acceptEdits', 'bypassPermissions', 'default'].includes(permissionMode) ? permissionMode : 'acceptEdits',
		allowedTools: configuration.get<string[]>('allowedTools', []).filter(tool => typeof tool === 'string' && tool.trim()),
		maxParallel: Math.max(1, Math.floor(configuration.get<number>('maxParallel', 2) || 1)),
		maxBudgetUsd: Math.max(0, configuration.get<number>('maxBudgetUsd', 0) || 0),
		worktreesFolder: configuration.get<string>('worktreesFolder', '').trim(),
		baseRef: configuration.get<string>('baseBranch', '').trim(),
	};
}

/**
 * Runs the workflow on queued tasks: at most `clickupboard.workflow.maxParallel` at once, each in
 * its own git worktree, each stage as a headless Claude Code session that gets the reports of the
 * stages before it. A stage that ends with a question, a failure or denied tools stops its run
 * until a person replies, retries or skips it.
 */
export class WorkflowOrchestrator implements vscode.Disposable {

	private readonly running = new Map<string, vscode.CancellationTokenSource>();

	constructor(private readonly store: RunStore, private readonly storageUri: vscode.Uri) {
		// Runs whose process ended with the window that ran it
		for (const run of store.all()) {
			if (run.state === 'running') {
				this.needsYou(run.taskId, run.stageIndex, 'interrupted', vscode.l10n.t('The run stopped when the window closed.'));
			}
		}
		this.schedule();
	}

	/** The number of runs whose stage runs. */
	get runningCount(): number {
		return this.running.size;
	}

	/** Reads the task's details from ClickUp and queues its run. */
	async enqueue(options: EnqueueOptions, token: vscode.CancellationToken): Promise<void> {
		const { task } = options.card;
		const stages = readStages();
		if (!stages.length) {
			throw new Error(vscode.l10n.t('No stages are set in clickupboard.workflow.stages.'));
		}
		const [details, comments] = await Promise.all([
			fetchTaskDetails(options.apiToken, task.id, token),
			fetchTaskComments(options.apiToken, task.id, token).catch((): ClickUpComment[] => []),
		]);
		const directory = this.runDirectory(task.id);
		await fs.promises.mkdir(directory, { recursive: true });
		const contextFile = path.join(directory, 'task.md');
		await fs.promises.writeFile(contextFile, formatTaskContext(details, options.card, options.pullRequests, comments));
		if (token.isCancellationRequested || this.store.get(task.id)) {
			return;
		}
		this.store.set({
			taskId: task.id,
			listId: options.listId,
			taskName: task.name,
			taskUrl: task.url,
			customId: task.custom_id ?? undefined,
			folder: options.repository.toString(),
			contextFile,
			pullRequests: options.pullRequests.map(pr => pr.url),
			state: 'queued',
			stages: stages.map(stage => ({ ...stage, state: 'pending' })),
			stageIndex: 0,
			queuedAt: Date.now(),
			costUsd: 0,
		});
		this.schedule();
	}

	/** Takes a run that has not started out of the queue. */
	unqueue(taskId: string): void {
		if (this.store.get(taskId)?.state === 'queued') {
			this.store.delete(taskId);
		}
	}

	/** Stops the running stage of a run, which then needs a person. */
	stop(taskId: string): void {
		this.running.get(taskId)?.cancel();
	}

	/** Answers the stage that a run stopped in, in its session, and goes on with the run. */
	reply(taskId: string, message: string): void {
		const run = this.store.get(taskId);
		if (run?.state === 'needsYou' && run.stages[run.stageIndex]?.sessionId) {
			void this.execute(taskId, { kind: 'reply', message });
		}
	}

	/** Goes on with a stage that was stopped or interrupted, in its session. */
	resume(taskId: string): void {
		this.reply(taskId, 'The run stopped before the stage ended. Go on with the stage from where it stopped.');
	}

	/** Runs the stage that a run stopped in again, in a new session. */
	retry(taskId: string): void {
		if (this.store.get(taskId)?.state === 'needsYou') {
			void this.execute(taskId, { kind: 'new' });
		}
	}

	/**
	 * Ends the stage that a run stopped in, as `skipped`, or as `done` when a person finished it
	 * (such as in the terminal), and goes on with the next stage.
	 */
	advance(taskId: string, state: 'done' | 'skipped'): void {
		const run = this.store.get(taskId);
		if (run?.state !== 'needsYou') {
			return;
		}
		const summary = state === 'done' ? 'A person finished this stage by hand.' : 'This stage was skipped.';
		this.store.update(taskId, current => ({
			...current,
			stageIndex: current.stageIndex + 1,
			stages: current.stages.map((stage, index) => index === current.stageIndex ? { ...stage, state, endedAt: Date.now(), summary: stage.summary ? `${stage.summary}\n\n${summary}` : summary } : stage),
		}));
		void this.execute(taskId, { kind: 'new' });
	}

	/** Removes a run, stopping it, and its worktree too if asked. The branch stays. */
	async remove(taskId: string, deleteWorktree: boolean): Promise<void> {
		const run = this.store.get(taskId);
		if (!run) {
			return;
		}
		this.running.get(taskId)?.cancel();
		this.store.delete(taskId);
		if (deleteWorktree && run.worktree) {
			try {
				await removeWorktree(vscode.Uri.parse(run.folder, true).fsPath, run.worktree);
			} catch (error) {
				vscode.window.showErrorMessage(vscode.l10n.t('Could not remove the worktree {0}: {1}', run.worktree, errorMessage(error)));
			}
		}
		await fs.promises.rm(this.runDirectory(taskId), { recursive: true, force: true }).catch(() => undefined);
	}

	/**
	 * Opens a terminal in the run's worktree that goes on with the last session of the run in
	 * Claude Code, for a person to take over.
	 */
	openTerminal(taskId: string): void {
		const run = this.store.get(taskId);
		if (!run?.worktree) {
			return;
		}
		// The current stage, else the last that ran
		const stage = [...run.stages.slice(0, run.stageIndex + 1)].reverse().find(item => item.sessionId);
		const terminal = vscode.window.createTerminal({ name: run.customId ?? run.taskName, cwd: run.worktree, iconPath: new vscode.ThemeIcon('sparkle') });
		terminal.show();
		if (stage?.sessionId) {
			terminal.sendText(`${quoteShellArgument(readSettings().claudePath)} --resume ${stage.sessionId}`);
		}
	}

	/** Opens the log of the run's current stage, or of its last stage that ran. */
	async openLog(taskId: string): Promise<void> {
		const run = this.store.get(taskId);
		const current = run?.stages[run.stageIndex];
		const logFile = current?.logFile ?? (run && [...run.stages].reverse().find(stage => stage.logFile)?.logFile);
		if (logFile) {
			await vscode.window.showTextDocument(vscode.Uri.file(logFile), { preview: false });
		}
	}

	/** Starts queued runs, oldest first, while fewer than the most that run at once run. */
	schedule(): void {
		const max = readSettings().maxParallel;
		const queued = this.store.all().filter(run => run.state === 'queued').sort((a, b) => a.queuedAt - b.queuedAt);
		for (const run of queued) {
			if (this.running.size >= max) {
				break;
			}
			void this.execute(run.taskId, { kind: 'new' });
		}
	}

	/** Runs the stages of a run from its current stage until one stops or the last ends. */
	private async execute(taskId: string, start: StageStart): Promise<void> {
		if (this.running.has(taskId)) {
			return;
		}
		const cancellation = new vscode.CancellationTokenSource();
		this.running.set(taskId, cancellation);
		try {
			let run = this.store.update(taskId, current => ({ ...current, state: 'running', attention: undefined, startedAt: current.startedAt ?? Date.now() }));
			if (!run) {
				return;
			}
			const settings = readSettings();
			if (!run.worktree) {
				this.store.setActivity(taskId, vscode.l10n.t('Creating the worktree…'));
				const worktree = await prepareWorktree(vscode.Uri.parse(run.folder, true).fsPath, branchName(run.taskId, run.taskName), settings.worktreesFolder, settings.baseRef);
				run = this.store.update(taskId, current => ({ ...current, worktree: worktree.path, branch: worktree.branch, baseRef: worktree.baseRef }));
			}

			let next = start;
			while (run && run.stageIndex < run.stages.length) {
				if (cancellation.token.isCancellationRequested) {
					this.needsYou(taskId, run.stageIndex, 'stopped', vscode.l10n.t('Stopped.'));
					return;
				}
				const index = run.stageIndex;
				const stage = run.stages[index];
				const reply = next.kind === 'reply' && stage.sessionId ? next.message : undefined;
				next = { kind: 'new' };
				const sessionId = reply !== undefined && stage.sessionId ? stage.sessionId : randomUUID();
				const logFile = stage.logFile ?? path.join(this.runDirectory(taskId), `${index + 1}-${stage.id.replace(/[^\w-]+/g, '-')}.log`);
				run = this.store.updateStage(taskId, index, current => ({ ...current, state: 'running', sessionId, logFile, startedAt: reply !== undefined ? current.startedAt : Date.now(), endedAt: undefined }));
				if (!run) {
					return;
				}
				this.store.setActivity(taskId, vscode.l10n.t('Starting {0}…', stage.label));
				const result = await runClaude({
					claudePath: settings.claudePath,
					cwd: run.worktree!,
					prompt: reply !== undefined ? createReplyPrompt(reply) : await createStagePrompt(run, index),
					sessionId,
					resume: reply !== undefined,
					model: settings.model,
					permissionMode: settings.permissionMode,
					allowedTools: settings.allowedTools,
					maxBudgetUsd: settings.maxBudgetUsd,
					logFile,
					onActivity: activity => this.store.setActivity(taskId, activity),
				}, cancellation.token);

				run = this.store.update(taskId, current => ({ ...current, costUsd: current.costUsd + result.costUsd, pullRequestUrl: findPullRequestUrl(result.text) ?? current.pullRequestUrl }));
				if (!run) {
					// Removed while it ran
					return;
				}
				if (result.cancelled) {
					this.needsYou(taskId, index, 'stopped', vscode.l10n.t('Stopped.'));
					return;
				}
				const status = parseStatus(result);
				if (status.kind !== 'done') {
					this.needsYou(taskId, index, status.kind, status.message, status.report);
					return;
				}
				// A reply's report adds to the report of the stage before the reply
				const report = reply !== undefined && stage.summary ? `${stage.summary}\n\n${status.report}` : status.report;
				run = this.store.update(taskId, current => ({
					...current,
					stageIndex: index + 1,
					stages: current.stages.map((item, i) => i === index ? { ...item, state: 'done', endedAt: Date.now(), summary: truncate(report, maxReportLength) } : item),
				}));
			}
			this.store.update(taskId, current => ({ ...current, state: 'done', endedAt: Date.now() }));
		} catch (error) {
			const run = this.store.get(taskId);
			if (run) {
				const message = error instanceof ClaudeMissingError
					? vscode.l10n.t('Claude Code (claude) was not found. Install it, or set clickupboard.workflow.claudePath.')
					: errorMessage(error);
				this.needsYou(taskId, run.stageIndex, 'failed', message);
			}
		} finally {
			this.running.delete(taskId);
			cancellation.dispose();
			this.schedule();
		}
	}

	/** Stops a run at the stage at `index` until a person acts. */
	private needsYou(taskId: string, index: number, kind: AttentionKind, message: string, report?: string): void {
		this.store.update(taskId, run => ({
			...run,
			state: 'needsYou',
			attention: { kind, message },
			stages: run.stages.map((stage, i) => i === index ? { ...stage, state: 'waiting', summary: report ? truncate(report, maxReportLength) : stage.summary } : stage),
		}));
	}

	private runDirectory(taskId: string): string {
		return path.join(this.storageUri.fsPath, 'runs', taskId.replace(/[^\w-]+/g, '-'));
	}

	dispose(): void {
		for (const cancellation of this.running.values()) {
			cancellation.cancel();
		}
	}
}

/** Returns the request that starts the stage at `index` of a run. */
async function createStagePrompt(run: WorkflowRun, index: number): Promise<string> {
	const stage = run.stages[index];
	const context = await fs.promises.readFile(run.contextFile, 'utf8').catch(() => `# ClickUp task: ${run.taskName}\n\n- URL: ${run.taskUrl}`);
	const pullRequests = [...run.pullRequests, ...(run.pullRequestUrl && !run.pullRequests.includes(run.pullRequestUrl) ? [run.pullRequestUrl] : [])];
	const values: Record<string, string> = {
		taskId: run.taskId,
		customId: run.customId ?? '',
		taskName: run.taskName,
		taskUrl: run.taskUrl,
		branch: run.branch ?? '',
		baseRef: run.baseRef ?? '',
		baseBranch: (run.baseRef ?? '').replace(/^origin\//, ''),
		worktree: run.worktree ?? '',
		pullRequests: pullRequests.length ? pullRequests.join(', ') : 'none',
	};
	const fill = (text: string) => text.replace(/\$\{(?<name>\w+)\}/g, (placeholder, name: string) => values[name] ?? placeholder);

	const lines = [
		`You are running stage ${index + 1} of ${run.stages.length}, "${stage.label}", of an automated workflow on a ClickUp task. You work in the git worktree ${values.worktree}, on the branch \`${values.branch}\`, which starts from \`${values.baseRef}\`. Nobody watches this run, so do not wait for confirmation: where something is unclear, choose the most reasonable option, note it as an assumption, and go on. Do only this stage; the stages after it follow.`,
		'',
		'## This stage',
		'',
		fill(stage.prompt.trim()),
	];
	const earlier = run.stages.slice(0, index);
	if (earlier.length) {
		lines.push('', '## Earlier stages');
		earlier.forEach((item, i) => lines.push('', `### ${i + 1}. ${item.label}${item.state === 'skipped' ? ' (skipped)' : ''}`, '', item.summary?.trim() || '(no report)'));
	}
	const later = run.stages.slice(index + 1);
	if (later.length) {
		lines.push('', `Later stages: ${later.map(item => item.label).join(', ')}.`);
	}
	lines.push(
		'',
		'## The task',
		'',
		context.trim(),
		'',
		'## How to finish',
		'',
		'End with a short report of this stage for the stages after it: what you did, the assumptions you made, and what is left. Then write, as the very last line, exactly one of:',
		'',
		'STATUS: DONE',
		'STATUS: NEEDS_INPUT <the question that only a person can answer>',
		'STATUS: FAILED <why the stage cannot be done>',
	);
	return lines.join('\n');
}

/** Returns the request that answers a stage in its session. */
function createReplyPrompt(message: string): string {
	return `${message.trim()}\n\nGo on with the stage. End as before: with the report of the stage, then the STATUS line.`;
}

/** Reads how a stage ended from the STATUS line that ends its last message. */
function parseStatus(result: ClaudeRunResult): { readonly kind: 'done' | AttentionKind; readonly message: string; readonly report: string } {
	const lines = result.text.trimEnd().split('\n');
	const match = /^[*_`\s]*STATUS:\s*(?<status>DONE|NEEDS_INPUT|FAILED)\b[\s:—-]*(?<detail>.*?)[*_`\s]*$/i.exec(lines.at(-1) ?? '');
	const report = (match ? lines.slice(0, -1).join('\n') : result.text).trim();
	const status = match?.groups?.status.toUpperCase();
	const detail = match?.groups?.detail.trim() ?? '';
	if (result.isError) {
		return { kind: 'failed', message: truncate(result.text.trim(), 500) || vscode.l10n.t('The stage failed.'), report };
	}
	if (status !== 'DONE' && result.permissionDenials.length) {
		const denied = vscode.l10n.t('Denied: {0}', result.permissionDenials.join('; '));
		return { kind: 'denied', message: detail ? `${detail}\n${denied}` : denied, report };
	}
	if (status === 'NEEDS_INPUT') {
		return { kind: 'question', message: detail || lastParagraph(report), report };
	}
	if (status === 'FAILED') {
		return { kind: 'failed', message: detail || lastParagraph(report), report };
	}
	return { kind: 'done', message: '', report };
}

/** Returns the URL of the last GitHub pull request that `text` names. */
function findPullRequestUrl(text: string): string | undefined {
	return [...text.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g)].at(-1)?.[0];
}

function lastParagraph(text: string): string {
	return truncate(text.split(/\n\s*\n/).filter(Boolean).at(-1)?.trim() ?? '', 500);
}

function truncate(value: string, length: number): string {
	return value.length > length ? `${value.slice(0, length)}…` : value;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
