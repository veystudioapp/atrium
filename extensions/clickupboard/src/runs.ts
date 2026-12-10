/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

/** The workspace state that holds the workflow runs. */
const runsStateKey = 'clickupboard.workflow.runs';

/**
 * Where a run is: `queued` until a slot frees up, `running` while a stage runs, `needsYou` when a
 * stage stopped for a person (a question, a failure, denied tools, or a stop), and `done` after its
 * last stage.
 */
export type RunState = 'queued' | 'running' | 'needsYou' | 'done';

/** Where a stage of a run is. `waiting` is a stage that stopped and waits for a person. */
export type StageState = 'pending' | 'running' | 'waiting' | 'done' | 'skipped';

/** Why a run needs a person. */
export type AttentionKind = 'question' | 'failed' | 'denied' | 'interrupted' | 'stopped';

/** A stage of a run, as the workflow was configured when the run was queued. */
export interface StageRun {
	readonly id: string;
	readonly label: string;
	readonly prompt: string;
	readonly state: StageState;
	/** The Claude Code session of the stage's last attempt, which a reply or the terminal resumes. */
	readonly sessionId?: string;
	readonly startedAt?: number;
	readonly endedAt?: number;
	/** The stage's report, which the stages after it read. */
	readonly summary?: string;
	/** The file of the stage's log. */
	readonly logFile?: string;
}

/** A run of the workflow on a ClickUp task. A task has at most one run. */
export interface WorkflowRun {
	readonly taskId: string;
	readonly listId: string;
	readonly taskName: string;
	readonly taskUrl: string;
	readonly customId?: string;
	/** The git repository that the run works on, as a URI. */
	readonly folder: string;
	/** The file with the task's details from ClickUp, as of when the run was queued. */
	readonly contextFile: string;
	/** The URLs of the pull requests that named the task when the run was queued. */
	readonly pullRequests: readonly string[];
	readonly state: RunState;
	readonly stages: readonly StageRun[];
	/** The index of the stage that runs, or that runs next. */
	readonly stageIndex: number;
	readonly queuedAt: number;
	readonly startedAt?: number;
	readonly endedAt?: number;
	/** The path of the run's git worktree, once created. */
	readonly worktree?: string;
	readonly branch?: string;
	/** The ref that the branch starts from, such as `origin/main`. */
	readonly baseRef?: string;
	/** The pull request that the run opened. */
	readonly pullRequestUrl?: string;
	readonly attention?: { readonly kind: AttentionKind; readonly message: string };
	/** What the stages cost in total, in US dollars, as Claude Code reports it. */
	readonly costUsd: number;
}

/**
 * Keeps the workflow runs in the workspace state, and what their running stages last did in memory.
 */
export class RunStore implements vscode.Disposable {

	private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
	/** Fires when a run or its activity changes. */
	readonly onDidChange = this.onDidChangeEmitter.event;

	private readonly runs: Map<string, WorkflowRun>;
	private readonly activities = new Map<string, string>();

	constructor(private readonly memento: vscode.Memento) {
		this.runs = new Map(memento.get<WorkflowRun[]>(runsStateKey, []).map(run => [run.taskId, run]));
	}

	all(): WorkflowRun[] {
		return [...this.runs.values()];
	}

	get(taskId: string): WorkflowRun | undefined {
		return this.runs.get(taskId);
	}

	/** Returns what the running stage of a run last did, such as the command that it runs. */
	getActivity(taskId: string): string | undefined {
		return this.activities.get(taskId);
	}

	set(run: WorkflowRun): WorkflowRun {
		this.runs.set(run.taskId, run);
		if (run.state !== 'running') {
			this.activities.delete(run.taskId);
		}
		this.save();
		return run;
	}

	/** Changes a run with `change`, if it still exists, and returns the run as changed. */
	update(taskId: string, change: (run: WorkflowRun) => WorkflowRun): WorkflowRun | undefined {
		const run = this.runs.get(taskId);
		return run && this.set(change(run));
	}

	/** Changes the stage of a run at `index`. */
	updateStage(taskId: string, index: number, change: (stage: StageRun) => StageRun): WorkflowRun | undefined {
		return this.update(taskId, run => ({ ...run, stages: run.stages.map((stage, i) => i === index ? change(stage) : stage) }));
	}

	setActivity(taskId: string, activity: string): void {
		this.activities.set(taskId, activity);
		this.onDidChangeEmitter.fire();
	}

	delete(taskId: string): void {
		this.runs.delete(taskId);
		this.activities.delete(taskId);
		this.save();
	}

	private save(): void {
		this.memento.update(runsStateKey, [...this.runs.values()]);
		this.onDidChangeEmitter.fire();
	}

	dispose(): void {
		this.onDidChangeEmitter.dispose();
	}
}
