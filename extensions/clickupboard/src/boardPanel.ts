/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ClickUpError, fetchList, fetchListTasks, fetchUser, parseListId, type ClickUpList, type ClickUpTask } from './clickup';
import { boardCommands, getShellHtml, renderContent, type BoardCommand, type BoardContent, type GitHubStatus } from './boardHtml';
import { fetchPullRequestsByTask, getWorkspaceRepositories, GhError, parseGitHubRepository, type PullRequestsByTask } from './github';
import { buildBoard, type BoardConfig, type PhaseRule } from './rules';

const tokenSecretKey = 'clickupboard.apiToken';


/** Messages that the board's webview posts. */
type WebviewMessage =
	| { readonly type: 'ready' }
	| { readonly type: 'open'; readonly url: string }
	| { readonly type: 'command'; readonly command: string };

/** The tasks of a list, as last loaded from ClickUp. */
interface LoadedList {
	readonly listId: string;
	readonly list: ClickUpList;
	readonly tasks: readonly ClickUpTask[];
	readonly updated: Date;
	readonly pullRequests: PullRequestsByTask;
	readonly github: GitHubStatus;
}

/**
 * Owns the board's webview panel (at most one): loads the configured list from ClickUp while the
 * panel is open, reloads it on an interval while the panel is visible, and renders it.
 */
export class BoardController implements vscode.Disposable {

	static readonly viewType = 'clickupboard.board';

	private readonly disposables: vscode.Disposable[] = [];
	private panel: vscode.WebviewPanel | undefined;
	private panelDisposables: vscode.Disposable[] = [];
	private timer: ReturnType<typeof setInterval> | undefined;
	private refreshCancellation: vscode.CancellationTokenSource | undefined;
	private loaded: LoadedList | undefined;
	private content: BoardContent | undefined;
	/** The ClickUp user of the API token, for the "Me" assignee filter. */
	private me: { readonly apiToken: string; readonly id: number | undefined } | undefined;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.disposables.push(
			vscode.window.registerWebviewPanelSerializer(BoardController.viewType, {
				deserializeWebviewPanel: async panel => this.attach(panel),
			}),
			vscode.workspace.onDidChangeConfiguration(event => {
				if (!this.panel) {
					return;
				}
				if (event.affectsConfiguration('clickupboard.list') || event.affectsConfiguration('clickupboard.includeClosed') || event.affectsConfiguration('clickupboard.github')) {
					this.refresh();
				} else if (event.affectsConfiguration('clickupboard.phases') || event.affectsConfiguration('clickupboard.defaultPhase') || event.affectsConfiguration('clickupboard.rules')) {
					this.renderLoaded();
				}
				if (event.affectsConfiguration('clickupboard.refreshInterval')) {
					this.updateTimer();
				}
			}),
			context.secrets.onDidChange(event => {
				if (event.key === tokenSecretKey && this.panel) {
					this.refresh();
				}
			}),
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
			await this.context.secrets.store(tokenSecretKey, value.trim());
		}
	}

	/** Removes the stored ClickUp API token. */
	async removeToken(): Promise<void> {
		await this.context.secrets.delete(tokenSecretKey);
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

		const apiToken = await this.context.secrets.get(tokenSecretKey);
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
			this.setContent({ kind: 'message', message: vscode.l10n.t('Choose the ClickUp list that the board shows.'), command: { id: 'selectList', label: vscode.l10n.t('Select List') } });
			return;
		}

		if (this.loaded?.listId !== listId) {
			this.loaded = undefined;
			this.setContent({ kind: 'message', message: vscode.l10n.t('Loading the list from ClickUp…') });
		}
		const includeClosed = vscode.workspace.getConfiguration('clickupboard').get<boolean>('includeClosed', true);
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

	private renderLoaded(): void {
		if (!this.loaded || !this.panel) {
			return;
		}
		this.panel.title = this.loaded.list.name;
		this.setContent({ kind: 'board', columns: buildBoard(this.loaded.tasks, readBoardConfig()), updated: this.loaded.updated, pullRequests: this.loaded.pullRequests, github: this.loaded.github, me: this.me?.id });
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
		panel.iconPath = new vscode.ThemeIcon('project');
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
		this.panel?.dispose();
		this.detach();
		this.disposables.forEach(disposable => disposable.dispose());
	}
}

/** Returns the path of the GitHub CLI. */
function ghPath(): string {
	return vscode.workspace.getConfiguration('clickupboard').get<string>('github.ghPath', '').trim() || 'gh';
}

/** Quotes a command for a shell, unless it is a plain word. */
function quoteShellArgument(value: string): string {
	return /^[\w./-]+$/.test(value) ? value : `"${value.replace(/["\\$`]/g, character => `\\${character}`)}"`;
}

function readBoardConfig(): BoardConfig {
	const configuration = vscode.workspace.getConfiguration('clickupboard');
	const phases = configuration.get<string[]>('phases', []).filter(phase => typeof phase === 'string' && phase.trim());
	const rules = configuration.get<PhaseRule[]>('rules', []).filter(rule => rule && typeof rule === 'object');
	const defaultPhase = configuration.get<string>('defaultPhase', '').trim() || phases[0] || vscode.l10n.t('Not Started');
	return { phases, defaultPhase, rules };
}
