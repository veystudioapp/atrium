/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { apiTokenSecretKey, ClickUpError, fetchList, fetchListTasks, fetchUser, parseListId, type ClickUpList, type ClickUpTask } from './clickup';
import { boardCommands, getShellHtml, renderContent, runActions, type BoardColumn, type BoardCommand, type BoardContent, type BoardItem, type GitHubStatus, type RunAction } from './boardHtml';
import { chooseRepository, resolveRepository } from './folders';
import { fetchPullRequestsByTask, getWorkspaceRepositories, GhError, parseGitHubRepository, pullRequestsOf, type PullRequestsByTask } from './github';
import { readMaxParallel, readStages, type WorkflowOrchestrator } from './orchestrator';
import type { RunStore, WorkflowRun } from './runs';
import { quoteShellArgument } from './shell';
import { groupTasks, isDone, type TaskCard } from './tasks';

/** How long the board waits after a run changes before it renders, so that bursts of changes render once. */
const renderDelay = 250;

/** Messages that the board's webview posts. */
type WebviewMessage =
	| { readonly type: 'ready' }
	| { readonly type: 'open'; readonly url: string }
	| { readonly type: 'command'; readonly command: string }
	| { readonly type: 'action'; readonly action: string; readonly taskId: string };

/** The tasks of a list, as last loaded from ClickUp. */
interface LoadedList {
	readonly listId: string;
	readonly list: ClickUpList;
	readonly tasks: readonly ClickUpTask[];
	readonly updated: Date;
	readonly pullRequests: PullRequestsByTask;
	readonly github: GitHubStatus;
}

interface MenuItem extends vscode.QuickPickItem {
	readonly run: () => unknown;
}

/**
 * Owns the board's webview panel (at most one): loads the configured list from ClickUp while the
 * panel is open, and shows its tasks with the workflow runs of the orchestrator, in a column for
 * the tasks without a run, the queue, each stage, the runs that need a person, and the done ones.
 */
export class BoardController implements vscode.Disposable {

	static readonly viewType = 'clickupboard.board';

	private readonly disposables: vscode.Disposable[] = [];
	private panel: vscode.WebviewPanel | undefined;
	private panelDisposables: vscode.Disposable[] = [];
	private timer: ReturnType<typeof setInterval> | undefined;
	private renderTimer: ReturnType<typeof setTimeout> | undefined;
	private refreshCancellation: vscode.CancellationTokenSource | undefined;
	private loaded: LoadedList | undefined;
	private content: BoardContent | undefined;
	/** The tasks of the board as last rendered, by task ID. */
	private cards = new Map<string, TaskCard>();
	/** The ClickUp user of the API token, for the "Me" assignee filter. */
	private me: { readonly apiToken: string; readonly id: number | undefined } | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly store: RunStore,
		private readonly orchestrator: WorkflowOrchestrator,
	) {
		this.disposables.push(
			vscode.window.registerWebviewPanelSerializer(BoardController.viewType, {
				deserializeWebviewPanel: async panel => this.attach(panel),
			}),
			vscode.workspace.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration('clickupboard.workflow.maxParallel')) {
					this.orchestrator.schedule();
				}
				if (!this.panel) {
					return;
				}
				if (event.affectsConfiguration('clickupboard.list') || event.affectsConfiguration('clickupboard.includeClosed') || event.affectsConfiguration('clickupboard.github')) {
					this.refresh();
				} else if (event.affectsConfiguration('clickupboard.workflow')) {
					this.renderLoaded();
				}
				if (event.affectsConfiguration('clickupboard.refreshInterval')) {
					this.updateTimer();
				}
			}),
			context.secrets.onDidChange(event => {
				if (event.key === apiTokenSecretKey && this.panel) {
					this.refresh();
				}
			}),
			store.onDidChange(() => this.scheduleRender()),
		);
	}

	/** Opens the board, or reveals it if it is open. */
	show(): void {
		if (this.panel) {
			this.panel.reveal();
			return;
		}
		const panel = vscode.window.createWebviewPanel(BoardController.viewType, vscode.l10n.t('ClickUpboard'), vscode.ViewColumn.Active, {
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
		});
		this.attach(panel);
	}

	/** Prompts for the ClickUp API token and stores it in the secret storage. */
	async setToken(): Promise<void> {
		const value = await vscode.window.showInputBox({
			title: vscode.l10n.t('ClickUp API Token'),
			prompt: vscode.l10n.t('Paste your personal API token from ClickUp (Settings > Apps > API Token).'),
			password: true,
			ignoreFocusOut: true,
			validateInput: input => input.trim() ? undefined : vscode.l10n.t('Enter a token.'),
		});
		if (value?.trim()) {
			await this.context.secrets.store(apiTokenSecretKey, value.trim());
		}
	}

	/** Removes the stored ClickUp API token. */
	async removeToken(): Promise<void> {
		await this.context.secrets.delete(apiTokenSecretKey);
	}

	/** Prompts for the list that the board shows and saves it in the settings. */
	async selectList(): Promise<void> {
		const configuration = vscode.workspace.getConfiguration('clickupboard');
		const value = await vscode.window.showInputBox({
			title: vscode.l10n.t('ClickUp List'),
			prompt: vscode.l10n.t('Enter the ID of a ClickUp list, or paste the URL of the list.'),
			value: configuration.get<string>('list', ''),
			ignoreFocusOut: true,
			validateInput: input => parseListId(input) ? undefined : vscode.l10n.t('This is not a list ID or the URL of a list.'),
		});
		const listId = value ? parseListId(value) : undefined;
		if (!listId) {
			return;
		}
		const target = vscode.workspace.workspaceFolders?.length ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
		await configuration.update('list', listId, target);
		this.show();
	}

	/** Asks for the git repository that the runs of the list's tasks work on. */
	async chooseRepository(): Promise<void> {
		const listId = parseListId(vscode.workspace.getConfiguration('clickupboard').get<string>('list', ''));
		if (listId) {
			await chooseRepository(this.context.workspaceState, listId);
		}
	}

	/** Reloads the board, opening it if it is closed. */
	reload(): void {
		if (this.panel) {
			this.refresh();
		} else {
			this.show();
		}
	}

	/** Reloads the list from ClickUp, if the board is open. */
	async refresh(): Promise<void> {
		if (!this.panel) {
			return;
		}
		this.refreshCancellation?.cancel();
		this.refreshCancellation?.dispose();
		const cancellation = this.refreshCancellation = new vscode.CancellationTokenSource();

		const apiToken = await this.context.secrets.get(apiTokenSecretKey);
		if (cancellation.token.isCancellationRequested) {
			return;
		}
		if (!apiToken) {
			this.loaded = undefined;
			this.setContent({ kind: 'message', message: vscode.l10n.t('Set your ClickUp API token to load the board.'), command: { id: 'setToken', label: vscode.l10n.t('Set API Token') } });
			return;
		}
		const listId = parseListId(vscode.workspace.getConfiguration('clickupboard').get<string>('list', ''));
		if (!listId) {
			this.loaded = undefined;
			this.setContent({ kind: 'message', message: vscode.l10n.t('Choose the ClickUp list whose tasks the AI works on.'), command: { id: 'selectList', label: vscode.l10n.t('Select List') } });
			return;
		}

		if (this.loaded?.listId !== listId) {
			this.loaded = undefined;
			this.setContent({ kind: 'message', message: vscode.l10n.t('Loading the list from ClickUp…') });
		}
		const includeClosed = vscode.workspace.getConfiguration('clickupboard').get<boolean>('includeClosed', false);
		try {
			const [list, tasks, { pullRequests, github }] = await Promise.all([
				fetchList(apiToken, listId, cancellation.token),
				fetchListTasks(apiToken, listId, includeClosed, cancellation.token),
				this.loadPullRequests(cancellation.token),
				this.loadMe(apiToken, cancellation.token),
			]);
			if (cancellation.token.isCancellationRequested) {
				return;
			}
			this.loaded = { listId, list, tasks, updated: new Date(), pullRequests, github };
			this.renderLoaded();
		} catch (error) {
			if (cancellation.token.isCancellationRequested) {
				return;
			}
			this.showError(error);
		} finally {
			if (this.refreshCancellation === cancellation) {
				this.refreshCancellation = undefined;
			}
			cancellation.dispose();
		}
	}

	/**
	 * Loads, with the GitHub CLI, the pull requests that name ClickUp tasks from the configured GitHub
	 * repositories, or from those of the workspace's git remotes. Never throws: GitHub problems only
	 * show as a status.
	 */
	private async loadPullRequests(token: vscode.CancellationToken): Promise<{ pullRequests: PullRequestsByTask; github: GitHubStatus }> {
		const configuration = vscode.workspace.getConfiguration('clickupboard');
		const none: PullRequestsByTask = new Map();
		if (!configuration.get<boolean>('github.enabled', true)) {
			return { pullRequests: none, github: { kind: 'off' } };
		}
		const configured = configuration.get<string[]>('github.repositories', [])
			.filter(repository => typeof repository === 'string')
			.map(repository => parseGitHubRepository(repository) ?? repository.trim())
			.filter(repository => /^[^/\s]+\/[^/\s]+$/.test(repository));
		const repositories = configured.length ? configured : await getWorkspaceRepositories();
		if (!repositories.length) {
			return { pullRequests: none, github: { kind: 'noRepositories' } };
		}
		try {
			return { pullRequests: await fetchPullRequestsByTask(ghPath(), repositories, token), github: { kind: 'loaded', repositories } };
		} catch (error) {
			if (error instanceof GhError && error.reason === 'missing') {
				return { pullRequests: none, github: { kind: 'ghMissing' } };
			}
			if (error instanceof GhError && error.reason === 'signedOut') {
				return { pullRequests: none, github: { kind: 'signedOut' } };
			}
			// Keep showing the pull requests of the last load.
			return { pullRequests: this.loaded?.pullRequests ?? none, github: { kind: 'error', message: error instanceof Error ? error.message : String(error) } };
		}
	}

	/** Loads the ClickUp user of the API token, once per token. Never throws. */
	private async loadMe(apiToken: string, token: vscode.CancellationToken): Promise<void> {
		if (this.me?.apiToken === apiToken) {
			return;
		}
		try {
			this.me = { apiToken, id: (await fetchUser(apiToken, token)).id };
		} catch {
			// The filter offers no "Me" then.
		}
	}

	/** Runs `gh auth login` in a terminal. The board loads the pull requests when it next refreshes. */
	private signInToGitHub(): void {
		const terminal = vscode.window.createTerminal({ name: vscode.l10n.t('GitHub CLI') });
		terminal.show();
		terminal.sendText(`${quoteShellArgument(ghPath())} auth login`);
	}

	private showError(error: unknown): void {
		const status = error instanceof ClickUpError ? error.status : 0;
		if (status === 401) {
			this.loaded = undefined;
			this.setContent({ kind: 'message', message: vscode.l10n.t('ClickUp rejected the API token. Set a valid token.'), command: { id: 'setToken', label: vscode.l10n.t('Set API Token') } });
			return;
		}
		if (status === 404 || (status === 400 && !this.loaded)) {
			this.loaded = undefined;
			this.setContent({ kind: 'message', message: vscode.l10n.t('ClickUp could not find the list, or the token has no access to it.'), command: { id: 'selectList', label: vscode.l10n.t('Select List') } });
			return;
		}
		const detail = error instanceof Error ? error.message : String(error);
		const message = status === 429
			? vscode.l10n.t('ClickUp is limiting requests. The board will try again later.')
			: vscode.l10n.t('Could not load the list from ClickUp: {0}', detail);
		if (this.content?.kind === 'board') {
			this.setContent({ ...this.content, error: message });
		} else {
			this.setContent({ kind: 'message', message, command: { id: 'refresh', label: vscode.l10n.t('Retry') } });
		}
	}

	private scheduleRender(): void {
		if (this.renderTimer || !this.panel) {
			return;
		}
		this.renderTimer = setTimeout(() => {
			this.renderTimer = undefined;
			this.renderLoaded();
		}, renderDelay);
	}

	private renderLoaded(): void {
		if (!this.loaded || !this.panel) {
			return;
		}
		this.panel.title = this.loaded.list.name;
		const cards = groupTasks(this.loaded.tasks);
		this.cards = new Map(cards.map(card => [card.task.id, card]));
		this.setContent({
			kind: 'board',
			columns: this.buildColumns(cards, this.loaded.listId),
			updated: this.loaded.updated,
			pullRequests: this.loaded.pullRequests,
			github: this.loaded.github,
			me: this.me?.id,
			running: this.orchestrator.runningCount,
			maxParallel: readMaxParallel(),
		});
	}

	/** Returns the columns of the board: Inbox, Queue, a column per stage, Needs You and Done. */
	private buildColumns(cards: readonly TaskCard[], listId: string): BoardColumn[] {
		const includeClosed = vscode.workspace.getConfiguration('clickupboard').get<boolean>('includeClosed', false);
		const runs = this.store.all().filter(run => run.listId === listId);
		const runIds = new Set(runs.map(run => run.taskId));
		const item = (run: WorkflowRun): BoardItem => ({ run, card: this.cards.get(run.taskId), activity: this.store.getActivity(run.taskId) });

		const stageColumns = new Map<string, { label: string; items: BoardItem[] }>(readStages().map(stage => [stage.id, { label: stage.label, items: [] }]));
		for (const run of runs.filter(candidate => candidate.state === 'running').sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))) {
			const stage = run.stages[run.stageIndex];
			if (!stage) {
				continue;
			}
			let column = stageColumns.get(stage.id);
			if (!column) {
				// A stage that was removed from the settings after the run was queued
				column = { label: stage.label, items: [] };
				stageColumns.set(stage.id, column);
			}
			column.items.push(item(run));
		}

		return [
			{ kind: 'inbox', id: 'inbox', label: vscode.l10n.t('Inbox'), items: cards.filter(card => !runIds.has(card.task.id) && (includeClosed || !isDone(card.task))).map(card => ({ card })) },
			{ kind: 'queue', id: 'queue', label: vscode.l10n.t('Queue'), items: runs.filter(run => run.state === 'queued').sort((a, b) => a.queuedAt - b.queuedAt).map(item) },
			...[...stageColumns].map(([id, column]): BoardColumn => ({ kind: 'stage', id: `stage:${id}`, label: column.label, items: column.items })),
			{ kind: 'needsYou', id: 'needsYou', label: vscode.l10n.t('Needs You'), items: runs.filter(run => run.state === 'needsYou').map(item) },
			{ kind: 'done', id: 'done', label: vscode.l10n.t('Done'), items: runs.filter(run => run.state === 'done').sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0)).map(item) },
		];
	}

	private setContent(content: BoardContent): void {
		this.content = content;
		this.postContent();
	}

	private postContent(): void {
		if (this.panel && this.content) {
			this.panel.webview.postMessage({ type: 'render', ...renderContent(this.content) });
		}
	}

	private attach(panel: vscode.WebviewPanel): void {
		this.detach();
		this.panel = panel;
		panel.iconPath = new vscode.ThemeIcon('sparkle');
		panel.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
		};
		panel.webview.html = getShellHtml(panel.webview, this.context.extensionUri);
		this.panelDisposables.push(
			panel.webview.onDidReceiveMessage((message: WebviewMessage) => this.onMessage(message)),
			panel.onDidChangeViewState(() => {
				this.updateTimer();
				if (panel.visible && this.isStale()) {
					this.refresh();
				}
			}),
			panel.onDidDispose(() => {
				if (this.panel === panel) {
					this.detach();
				}
			}),
		);
		this.updateTimer();
		this.refresh();
	}

	private detach(): void {
		this.refreshCancellation?.cancel();
		this.refreshCancellation?.dispose();
		this.refreshCancellation = undefined;
		this.panelDisposables.forEach(disposable => disposable.dispose());
		this.panelDisposables = [];
		this.panel = undefined;
		this.content = undefined;
		this.cards = new Map();
		this.updateTimer();
	}

	private onMessage(message: WebviewMessage): void {
		switch (message.type) {
			case 'ready':
				this.postContent();
				break;
			case 'open': {
				const uri = vscode.Uri.parse(message.url, true);
				if (uri.scheme === 'https' && (uri.authority === 'app.clickup.com' || uri.authority === 'github.com')) {
					vscode.env.openExternal(uri);
				}
				break;
			}
			case 'command':
				if ((boardCommands as readonly string[]).includes(message.command)) {
					this.runBoardCommand(message.command as BoardCommand);
				}
				break;
			case 'action':
				if ((runActions as readonly string[]).includes(message.action) && typeof message.taskId === 'string') {
					this.runAction(message.action as RunAction, message.taskId);
				}
				break;
		}
	}

	private runBoardCommand(command: BoardCommand): void {
		switch (command) {
			case 'refresh': this.refresh(); break;
			case 'selectList': this.selectList(); break;
			case 'setToken': this.setToken(); break;
			case 'signInToGitHub': this.signInToGitHub(); break;
		}
	}

	private async runAction(action: RunAction, taskId: string): Promise<void> {
		switch (action) {
			case 'run': await this.enqueue(taskId); break;
			case 'unqueue': this.orchestrator.unqueue(taskId); break;
			case 'stop': this.orchestrator.stop(taskId); break;
			case 'reply': await this.reply(taskId); break;
			case 'resume': this.orchestrator.resume(taskId); break;
			case 'retry': this.orchestrator.retry(taskId); break;
			case 'skip': this.orchestrator.advance(taskId, 'skipped'); break;
			case 'log': await this.orchestrator.openLog(taskId); break;
			case 'more': await this.showMore(taskId); break;
		}
	}

	/** Queues the run of a task of the Inbox, in the repository of the task. */
	private async enqueue(taskId: string): Promise<void> {
		const card = this.cards.get(taskId);
		const loaded = this.loaded;
		const apiToken = await this.context.secrets.get(apiTokenSecretKey);
		if (!card || !loaded || !apiToken || this.store.get(taskId)) {
			return;
		}
		const pullRequests = pullRequestsOf([card.task, ...card.subtasks], loaded.pullRequests);
		const repository = await resolveRepository(this.context.workspaceState, loaded.listId, pullRequests);
		if (!repository) {
			return;
		}
		try {
			await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Queuing {0}…', card.task.name) }, (_progress, token) =>
				this.orchestrator.enqueue({ listId: loaded.listId, apiToken, card, pullRequests, repository }, token));
		} catch (error) {
			vscode.window.showErrorMessage(vscode.l10n.t('Could not queue {0}: {1}', card.task.name, error instanceof Error ? error.message : String(error)));
		}
	}

	/** Asks for the answer to the stage that a run stopped in, and goes on with the run. */
	private async reply(taskId: string): Promise<void> {
		const run = this.store.get(taskId);
		if (!run) {
			return;
		}
		const answer = await vscode.window.showInputBox({
			title: vscode.l10n.t('Reply to {0}', run.stages[run.stageIndex]?.label ?? run.taskName),
			prompt: run.attention?.message,
			ignoreFocusOut: true,
			validateInput: input => input.trim() ? undefined : vscode.l10n.t('Enter a reply.'),
		});
		if (answer?.trim()) {
			this.orchestrator.reply(taskId, answer);
		}
	}

	/** Offers everything that can be done with a task's run. */
	private async showMore(taskId: string): Promise<void> {
		const run = this.store.get(taskId);
		if (!run) {
			return;
		}
		const stage = run.stages[run.stageIndex];
		const items: MenuItem[] = [];
		if (run.state === 'needsYou') {
			if (stage?.sessionId) {
				items.push(
					{ label: vscode.l10n.t('Reply…'), detail: vscode.l10n.t('Answer the stage in its session, and go on'), run: () => this.reply(taskId) },
					{ label: vscode.l10n.t('Resume'), detail: vscode.l10n.t('Go on with the stage in its session'), run: () => this.orchestrator.resume(taskId) },
				);
			}
			items.push(
				{ label: vscode.l10n.t('Retry Stage'), detail: vscode.l10n.t('Run the stage again in a new session'), run: () => this.orchestrator.retry(taskId) },
				{ label: vscode.l10n.t('Skip Stage'), detail: vscode.l10n.t('Go on with the next stage'), run: () => this.orchestrator.advance(taskId, 'skipped') },
				{ label: vscode.l10n.t('Mark Stage Done'), detail: vscode.l10n.t('You finished the stage, such as in the terminal; go on with the next stage'), run: () => this.orchestrator.advance(taskId, 'done') },
			);
		}
		if (run.state === 'running') {
			items.push({ label: vscode.l10n.t('Stop'), run: () => this.orchestrator.stop(taskId) });
		}
		if (run.state === 'queued') {
			items.push({ label: vscode.l10n.t('Remove from Queue'), run: () => this.orchestrator.unqueue(taskId) });
		}
		if (run.worktree && run.state !== 'running') {
			items.push({ label: vscode.l10n.t('Continue in Terminal'), detail: vscode.l10n.t('Open Claude Code on the last session of the run, in its worktree'), run: () => this.orchestrator.openTerminal(taskId) });
		}
		if (run.stages.some(item => item.logFile)) {
			items.push({ label: vscode.l10n.t('Open Log'), run: () => this.orchestrator.openLog(taskId) });
		}
		items.push({ label: vscode.l10n.t('Open Task Details'), detail: vscode.l10n.t('What the stages read about the task'), run: () => vscode.window.showTextDocument(vscode.Uri.file(run.contextFile), { preview: true }) });
		if (run.pullRequestUrl) {
			items.push({ label: vscode.l10n.t('Open Pull Request'), run: () => vscode.env.openExternal(vscode.Uri.parse(run.pullRequestUrl!, true)) });
		}
		items.push({ label: vscode.l10n.t('Open in ClickUp'), run: () => vscode.env.openExternal(vscode.Uri.parse(run.taskUrl, true)) });
		if (run.state !== 'queued') {
			items.push({ label: vscode.l10n.t('Remove Run…'), detail: vscode.l10n.t('Put the task back in the Inbox'), run: () => this.remove(taskId) });
		}
		const picked = await vscode.window.showQuickPick(items, { title: run.taskName });
		await picked?.run();
	}

	private async remove(taskId: string): Promise<void> {
		const run = this.store.get(taskId);
		if (!run) {
			return;
		}
		const removeRun = vscode.l10n.t('Remove Run');
		const removeWorktree = vscode.l10n.t('Remove Run and Worktree');
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t('Remove the run of "{0}"?', run.taskName),
			{ modal: true, detail: run.worktree ? vscode.l10n.t('The task goes back to the Inbox. The worktree {0} and the branch {1} stay unless you remove the worktree too; the branch always stays.', run.worktree, run.branch ?? '') : vscode.l10n.t('The task goes back to the Inbox.') },
			...(run.worktree ? [removeRun, removeWorktree] : [removeRun]),
		);
		if (choice) {
			await this.orchestrator.remove(taskId, choice === removeWorktree);
		}
	}

	private refreshIntervalMs(): number {
		return Math.max(30, vscode.workspace.getConfiguration('clickupboard').get<number>('refreshInterval', 120)) * 1000;
	}

	private isStale(): boolean {
		return !this.loaded || Date.now() - this.loaded.updated.getTime() >= this.refreshIntervalMs();
	}

	/** Polls ClickUp only while the board is visible. */
	private updateTimer(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
		if (this.panel?.visible) {
			this.timer = setInterval(() => this.refresh(), this.refreshIntervalMs());
		}
	}

	dispose(): void {
		if (this.renderTimer) {
			clearTimeout(this.renderTimer);
		}
		this.panel?.dispose();
		this.detach();
		this.disposables.forEach(disposable => disposable.dispose());
	}
}

/** Returns the path of the GitHub CLI. */
function ghPath(): string {
	return vscode.workspace.getConfiguration('clickupboard').get<string>('github.ghPath', '').trim() || 'gh';
}
