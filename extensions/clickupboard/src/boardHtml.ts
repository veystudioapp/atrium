/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { ClickUpStatus, ClickUpTask, ClickUpUser } from './clickup';
import { pullRequestsOf, type PullRequest, type PullRequestsByTask } from './github';
import type { StageRun, WorkflowRun } from './runs';
import { isDone, type TaskCard } from './tasks';

/** Commands that the board's buttons can run. */
export const boardCommands = ['refresh', 'selectList', 'setToken', 'signInToGitHub'] as const;
export type BoardCommand = typeof boardCommands[number];

/** What the buttons of a card can do with its task's run. `more` offers all of them in a menu. */
export const runActions = ['run', 'unqueue', 'stop', 'reply', 'resume', 'retry', 'skip', 'log', 'more'] as const;
export type RunAction = typeof runActions[number];

/** Whether the board could load pull requests from GitHub. */
export type GitHubStatus =
	| { readonly kind: 'off' }
	| { readonly kind: 'ghMissing' }
	| { readonly kind: 'signedOut' }
	| { readonly kind: 'noRepositories' }
	| { readonly kind: 'loaded'; readonly repositories: readonly string[] }
	| { readonly kind: 'error'; readonly message: string };

/** A task on the board: from the ClickUp list, with its run if it has one. */
export interface BoardItem {
	/** The task in the list. A run whose task left the list has none. */
	readonly card?: TaskCard;
	readonly run?: WorkflowRun;
	/** What the run's stage last did. */
	readonly activity?: string;
}

/**
 * A column of the board: the tasks without a run (`inbox`), the queued runs, the running runs of a
 * stage of the workflow, the runs that need a person, and the finished runs.
 */
export interface BoardColumn {
	readonly kind: 'inbox' | 'queue' | 'stage' | 'needsYou' | 'done';
	readonly id: string;
	readonly label: string;
	readonly items: readonly BoardItem[];
}

/** What the board shows. */
export type BoardContent =
	| { readonly kind: 'message'; readonly message: string; readonly command?: { readonly id: BoardCommand; readonly label: string } }
	| {
		readonly kind: 'board';
		readonly columns: readonly BoardColumn[];
		readonly updated: Date;
		readonly pullRequests: PullRequestsByTask;
		readonly github: GitHubStatus;
		/** The ClickUp user ID of the API token. */
		readonly me?: number;
		readonly error?: string;
		readonly running: number;
		readonly maxParallel: number;
	};

/** A value that a filter of the toolbar offers, with the number of tasks that have it. */
interface FilterOption {
	readonly value: string;
	readonly label: string;
	readonly count: number;
	readonly color?: string;
}

/** A filter of the toolbar. Tasks match it when they have any of its selected values. */
interface Filter {
	/** The name of the `data-*` attribute of the tasks that holds their values for the filter. */
	readonly name: 'assignee' | 'status' | 'priority' | 'due';
	readonly label: string;
	readonly options: readonly FilterOption[];
}

/** Returns the page of the board's webview. The content arrives later, as `render` messages. */
export function getShellHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
	const nonce = createNonce();
	const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'board.css'));
	return `<!DOCTYPE html>
<html lang="${escapeHtml(vscode.env.language)}">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; img-src ${webview.cspSource} https:; script-src 'nonce-${nonce}';">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<link rel="stylesheet" href="${styleUri}">
</head>
<body>
	<header class="toolbar">
		<input id="filter" class="filter" type="search" placeholder="${escapeHtml(vscode.l10n.t('Filter by task, subtask or assignee'))}" aria-label="${escapeHtml(vscode.l10n.t('Filter Tasks'))}">
		<div id="filters" class="filters"></div>
		<button id="clear-filters" class="link" hidden>${escapeHtml(vscode.l10n.t('Clear Filters'))}</button>
		<span id="meta" class="meta" aria-live="polite"></span>
	</header>
	<div id="banner" class="banner" role="alert" hidden></div>
	<main id="content" class="content"></main>
	<script nonce="${nonce}">${boardScript}</script>
</body>
</html>`;
}

/** Returns the markup of the content, of the toolbar's status and of the error banner. */
export function renderContent(content: BoardContent): { html: string; meta: string; banner: string; filters: readonly Filter[] } {
	if (content.kind === 'message') {
		const button = content.command
			? `<button class="button" data-command="${content.command.id}">${escapeHtml(content.command.label)}</button>`
			: '';
		return { html: `<div class="message"><p>${escapeHtml(content.message)}</p>${button}</div>`, meta: '', banner: '', filters: [] };
	}

	const queued = content.columns.find(column => column.kind === 'queue')?.items.length ?? 0;
	const meta = [
		escapeHtml(vscode.l10n.t('Running {0} of {1}', content.running, content.maxParallel)),
		...(queued ? [escapeHtml(vscode.l10n.t('{0} queued', queued))] : []),
		escapeHtml(vscode.l10n.t('Updated {0}', content.updated.toLocaleTimeString(vscode.env.language))),
	].join(' · ') + renderGitHubStatus(content.github);
	const banner = content.error
		? `${escapeHtml(content.error)} <button class="link" data-command="refresh">${escapeHtml(vscode.l10n.t('Retry'))}</button>`
		: '';
	const html = `<div class="board">${content.columns.map(column => renderColumn(column, content.pullRequests)).join('')}</div>`;
	return { html, meta, banner, filters: getFilters(content.columns, content.me) };
}

function renderColumn(column: BoardColumn, prs: PullRequestsByTask): string {
	return `<section class="column ${column.kind}" data-column="${escapeHtml(column.id)}" aria-label="${escapeHtml(column.label)}">
	<h2 class="column-title"><span>${escapeHtml(column.label)}</span><span class="count">${column.items.length}</span></h2>
	<div class="cards">${column.items.map(item => renderItem(item, prs)).join('')}</div>
</section>`;
}

function renderItem(item: BoardItem, prs: PullRequestsByTask): string {
	const { card, run } = item;
	const task = card?.task;
	const taskId = task?.id ?? run?.taskId ?? '';
	const name = task?.name ?? run?.taskName ?? '';
	const url = task?.url ?? run?.taskUrl ?? '';
	const customId = task?.custom_id ?? run?.customId;
	const state = run?.state ?? 'inbox';

	const pullRequests = card ? pullRequestsOf([card.task, ...card.subtasks], prs) : [];
	const createdPullRequest = run?.pullRequestUrl && !pullRequests.some(pr => pr.url === run.pullRequestUrl)
		? `<span class="pr open" ${linkAttributes(run.pullRequestUrl, run.pullRequestUrl)}><span class="pr-icon"></span>${escapeHtml(vscode.l10n.t('Pull Request'))}</span>`
		: '';
	const prMarkup = renderPullRequests(pullRequests) + createdPullRequest;

	return `<article class="card task state-${state}" data-task="${escapeHtml(taskId)}" data-search="${escapeHtml(searchText(item, name))}" ${filterAttributes(card)} ${linkAttributes(url, name)}>
	<div class="card-head">${task ? `<span class="status" ${statusStyle(task.status)}>${escapeHtml(task.status.status)}</span>` : '<span></span>'}${customId ? `<span class="task-id">${escapeHtml(customId)}</span>` : ''}</div>
	<div class="card-title">${escapeHtml(name)}</div>
	${run ? renderRun(run, item.activity) : ''}
	${prMarkup ? `<div class="prs">${prMarkup}</div>` : ''}
	<div class="card-foot">${task ? renderAssignees(task) : '<span></span>'}<div class="card-actions">${renderActions(run)}</div></div>
</article>`;
}

/** Returns the progress of a run: a step per stage, the current stage, and what it does or why it stopped. */
function renderRun(run: WorkflowRun, activity: string | undefined): string {
	const current = run.stages[run.stageIndex];
	const steps = run.stages.map((stage, index) => `<span class="step ${stage.state}" title="${escapeHtml(`${index + 1}. ${stage.label}: ${stageStateLabel(stage)}`)}"></span>`).join('');
	let detail = '';
	switch (run.state) {
		case 'queued':
			detail = `${escapeHtml(vscode.l10n.t('Queued'))} · <span class="since" data-since="${run.queuedAt}"></span>`;
			break;
		case 'running':
			detail = `${escapeHtml(vscode.l10n.t('{0}/{1} {2}', run.stageIndex + 1, run.stages.length, current?.label ?? ''))} · <span class="since" data-since="${current?.startedAt ?? run.startedAt ?? Date.now()}"></span>`;
			break;
		case 'needsYou':
			detail = escapeHtml(vscode.l10n.t('Stopped in {0}/{1} {2}', run.stageIndex + 1, run.stages.length, current?.label ?? ''));
			break;
		case 'done':
			detail = escapeHtml(vscode.l10n.t('Done in {0}', formatDuration((run.endedAt ?? Date.now()) - (run.startedAt ?? run.queuedAt))));
			break;
	}
	const cost = run.costUsd > 0 ? ` · $${run.costUsd.toFixed(2)}` : '';
	const activityMarkup = run.state === 'running' && activity ? `<div class="activity" title="${escapeHtml(activity)}">${escapeHtml(activity)}</div>` : '';
	const attention = run.state === 'needsYou' && run.attention
		? `<div class="attention ${run.attention.kind}" title="${escapeHtml(run.attention.message)}">${escapeHtml(run.attention.message)}</div>`
		: '';
	return `<div class="run">
	<div class="steps">${steps}</div>
	<div class="run-detail">${detail}${escapeHtml(cost)}</div>
	${activityMarkup}${attention}
</div>`;
}

function stageStateLabel(stage: StageRun): string {
	switch (stage.state) {
		case 'pending': return vscode.l10n.t('Not started');
		case 'running': return vscode.l10n.t('Running');
		case 'waiting': return vscode.l10n.t('Stopped');
		case 'done': return vscode.l10n.t('Done');
		case 'skipped': return vscode.l10n.t('Skipped');
	}
}

/** Returns the buttons of a card for what can be done with its run next; the rest is in the `…` menu. */
function renderActions(run: WorkflowRun | undefined): string {
	const button = (action: RunAction, label: string, primary = false) =>
		`<button class="card-action${primary ? ' primary' : ''}" data-action="${action}">${escapeHtml(label)}</button>`;
	const more = `<button class="card-action more" data-action="more" title="${escapeHtml(vscode.l10n.t('More Actions…'))}" aria-label="${escapeHtml(vscode.l10n.t('More Actions…'))}">…</button>`;
	if (!run) {
		return button('run', vscode.l10n.t('Run'), true);
	}
	switch (run.state) {
		case 'queued':
			return button('unqueue', vscode.l10n.t('Remove'));
		case 'running':
			return button('log', vscode.l10n.t('Log')) + button('stop', vscode.l10n.t('Stop'));
		case 'needsYou': {
			const hasSession = !!run.stages[run.stageIndex]?.sessionId;
			const kind = run.attention?.kind;
			const primary = !hasSession || kind === 'failed'
				? button('retry', vscode.l10n.t('Retry'), true)
				: kind === 'interrupted' || kind === 'stopped'
					? button('resume', vscode.l10n.t('Resume'), true)
					: button('reply', vscode.l10n.t('Reply…'), true);
			return primary + more;
		}
		case 'done':
			return button('log', vscode.l10n.t('Log')) + more;
	}
}

/** The values of a task for the filters of the toolbar. */
interface FilterValues {
	/** The IDs of the users assigned to the task or its subtasks, or `none`. */
	readonly assignee: readonly string[];
	readonly status: string;
	/** `urgent`, `high`, `normal`, `low` or `none`. */
	readonly priority: string;
	/** `overdue`, `today` and `week` (the next 7 days), or `none` without a due date. */
	readonly due: readonly string[];
}

function getFilterValues(card: TaskCard | undefined): FilterValues {
	if (!card) {
		return { assignee: ['none'], status: 'none', priority: 'none', due: ['none'] };
	}
	const { task } = card;
	const assignees = new Set([task, ...card.subtasks].flatMap(item => item.assignees ?? []).map(user => String(user.id)));
	return {
		assignee: assignees.size ? [...assignees] : ['none'],
		status: normalizeStatus(task.status.status),
		priority: task.priority?.priority || 'none',
		due: getDueValues(task),
	};
}

function getDueValues(task: ClickUpTask): string[] {
	const time = Number(task.due_date);
	if (!task.due_date || !time) {
		return ['none'];
	}
	const now = new Date();
	const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const day = 24 * 60 * 60 * 1000;
	const values: string[] = [];
	if (!isDone(task) && time < now.getTime()) {
		values.push('overdue');
	}
	if (time >= startOfToday && time < startOfToday + day) {
		values.push('today');
	}
	if (time >= startOfToday && time < startOfToday + 7 * day) {
		values.push('week');
	}
	return values;
}

function normalizeStatus(status: string): string {
	return status.trim().toLocaleLowerCase();
}

/** Returns the attributes of a task that the toolbar's filters match. */
function filterAttributes(card: TaskCard | undefined): string {
	const values = getFilterValues(card);
	return `data-assignee="${escapeHtml(values.assignee.join(' '))}" data-status="${escapeHtml(values.status)}" data-priority="${escapeHtml(values.priority)}" data-due="${escapeHtml(values.due.join(' '))}"`;
}

/** Returns the filters of the toolbar, with the values that the board's tasks have. */
function getFilters(columns: readonly BoardColumn[], me: number | undefined): Filter[] {
	const cards = columns.flatMap(column => column.items).flatMap(item => item.card ? [item.card] : []);
	const counts = { assignee: new Map<string, number>(), status: new Map<string, number>(), priority: new Map<string, number>(), due: new Map<string, number>() };
	const users = new Map<string, ClickUpUser>();
	const statuses = new Map<string, ClickUpStatus>();
	const count = (map: Map<string, number>, value: string) => map.set(value, (map.get(value) ?? 0) + 1);
	for (const card of cards) {
		const values = getFilterValues(card);
		values.assignee.forEach(value => count(counts.assignee, value));
		values.due.forEach(value => count(counts.due, value));
		count(counts.status, values.status);
		count(counts.priority, values.priority);
		for (const user of [card.task, ...card.subtasks].flatMap(item => item.assignees ?? [])) {
			users.set(String(user.id), user);
		}
		if (!statuses.has(values.status)) {
			statuses.set(values.status, card.task.status);
		}
	}

	const option = (map: Map<string, number>, value: string, label: string, color?: string): FilterOption[] =>
		map.has(value) ? [{ value, label, count: map.get(value)!, color: safeColor(color) }] : [];
	const assignees = [...users.values()].sort((a, b) => (b.id === me ? 1 : 0) - (a.id === me ? 1 : 0) || userName(a).localeCompare(userName(b)));
	return [
		{
			name: 'assignee',
			label: vscode.l10n.t('Assignee'),
			options: [
				...assignees.flatMap(user => option(counts.assignee, String(user.id), user.id === me ? vscode.l10n.t('{0} (Me)', userName(user)) : userName(user), user.color ?? undefined)),
				...option(counts.assignee, 'none', vscode.l10n.t('Unassigned')),
			],
		},
		{
			name: 'status',
			label: vscode.l10n.t('Status'),
			options: [...statuses].flatMap(([value, status]) => option(counts.status, value, status.status, status.color)),
		},
		{
			name: 'priority',
			label: vscode.l10n.t('Priority'),
			options: ['urgent', 'high', 'normal', 'low', 'none'].flatMap(value => option(counts.priority, value, value === 'none' ? vscode.l10n.t('No Priority') : priorityLabel(value), cards.find(card => card.task.priority?.priority === value)?.task.priority?.color)),
		},
		{
			name: 'due',
			label: vscode.l10n.t('Due Date'),
			options: [
				...option(counts.due, 'overdue', vscode.l10n.t('Overdue')),
				...option(counts.due, 'today', vscode.l10n.t('Today')),
				...option(counts.due, 'week', vscode.l10n.t('Next 7 Days')),
				...option(counts.due, 'none', vscode.l10n.t('No Due Date')),
			],
		},
	];
}

function priorityLabel(priority: string): string {
	const labels: Record<string, string> = {
		urgent: vscode.l10n.t('Urgent'),
		high: vscode.l10n.t('High'),
		normal: vscode.l10n.t('Normal'),
		low: vscode.l10n.t('Low'),
	};
	return labels[priority] ?? priority;
}

function renderGitHubStatus(github: GitHubStatus): string {
	switch (github.kind) {
		case 'ghMissing':
			return ` · <span title="${escapeHtml(vscode.l10n.t('Install the GitHub CLI (gh), or set clickupboard.github.ghPath.'))}">${escapeHtml(vscode.l10n.t('GitHub CLI not found'))}</span>`;
		case 'signedOut':
			return ` · <button class="link" data-command="signInToGitHub" title="${escapeHtml(vscode.l10n.t('Run gh auth login in a terminal'))}">${escapeHtml(vscode.l10n.t('Sign in to GitHub CLI to Show Pull Requests'))}</button>`;
		case 'noRepositories':
			return ` · <span title="${escapeHtml(vscode.l10n.t('Open a folder with a GitHub remote, or set clickupboard.github.repositories.'))}">${escapeHtml(vscode.l10n.t('No GitHub repository for pull requests'))}</span>`;
		case 'error':
			return ` · <span class="meta-error" title="${escapeHtml(github.message)}">${escapeHtml(vscode.l10n.t('Could not load pull requests'))}</span>`;
		case 'loaded':
		case 'off':
			return '';
	}
}

function renderPullRequests(pullRequests: readonly PullRequest[]): string {
	const states: Record<PullRequest['state'], string> = {
		open: vscode.l10n.t('Open'),
		draft: vscode.l10n.t('Draft'),
		merged: vscode.l10n.t('Merged'),
		closed: vscode.l10n.t('Closed'),
	};
	return pullRequests.map(pr => `<span class="pr ${pr.state}" ${linkAttributes(pr.url, `${pr.repository}#${pr.number}: ${pr.title} (${states[pr.state]})`)}><span class="pr-icon"></span>#${pr.number}</span>`).join('');
}

/** Returns the text that the filter matches for a task: its name, subtasks and assignees. */
function searchText(item: BoardItem, name: string): string {
	const card = item.card;
	const parts = card
		? [name, card.task.custom_id ?? '', ...card.subtasks.map(subtask => subtask.name), ...[card.task, ...card.subtasks].flatMap(task => task.assignees ?? []).map(userName)]
		: [name, item.run?.customId ?? ''];
	return parts.join('\n').toLocaleLowerCase();
}

/** Returns the attributes that make an element open a URL (of a task or pull request) when clicked. */
function linkAttributes(url: string, tooltip: string): string {
	return `tabindex="0" role="link" data-url="${escapeHtml(url)}" title="${escapeHtml(tooltip)}"`;
}

function renderAssignees(task: ClickUpTask): string {
	const assignees = task.assignees ?? [];
	return `<div class="assignees">${assignees.map(user => renderAvatar(user)).join('')}</div>`;
}

/** Returns a user's avatar: the profile picture, over the initials that show if it has none or fails to load. */
function renderAvatar(user: ClickUpUser): string {
	const color = safeColor(user.color);
	const picture = safeImageUrl(user.profilePicture);
	return `<span class="avatar" title="${escapeHtml(userName(user))}"${color ? ` style="background-color:${color}"` : ''}>${escapeHtml(initials(user))}${picture ? `<img src="${escapeHtml(picture)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</span>`;
}

/** Returns `url` if it is an https URL, the only images that the board's content security policy loads. */
function safeImageUrl(url: string | null | undefined): string | undefined {
	if (!url) {
		return undefined;
	}
	try {
		return new URL(url).protocol === 'https:' ? url : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Returns the initials of a user, from the first letters of the first two words of their name.
 * ClickUp's own `initials` can include punctuation, such as `H(` for `Harry (Duong)`.
 */
function initials(user: ClickUpUser): string {
	const letters = userName(user).split(/\s+/).map(word => /\p{L}|\p{N}/u.exec(word)?.[0]).filter(letter => letter !== undefined);
	return (letters.length ? letters.slice(0, 2).join('') : user.initials || '?').toLocaleUpperCase();
}

function userName(user: ClickUpUser): string {
	return user.username || user.email || String(user.id);
}

function statusStyle(status: ClickUpStatus): string {
	const color = safeColor(status.color);
	return color ? `style="--status-color:${color}"` : '';
}

/** Returns `color` if it is a hex color, so that API values can't inject CSS. */
function safeColor(color: string | null | undefined): string | undefined {
	return color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : undefined;
}

function formatDuration(milliseconds: number): string {
	const minutes = Math.max(0, Math.round(milliseconds / 60_000));
	return minutes < 60 ? vscode.l10n.t('{0}m', minutes) : vscode.l10n.t('{0}h {1}m', Math.floor(minutes / 60), minutes % 60);
}

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}

function createNonce(): string {
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The script of the board's webview. It renders the content it receives and reports clicks. */
const boardScript = `
const vscode = acquireVsCodeApi();
const content = document.getElementById('content');
const meta = document.getElementById('meta');
const filter = document.getElementById('filter');
const banner = document.getElementById('banner');
const filtersElement = document.getElementById('filters');
const clearButton = document.getElementById('clear-filters');
const state = Object.assign({ filter: '', filters: {} }, vscode.getState());
filter.value = state.filter;
let filterDefinitions = [];
let openFilter;

function escapeText(value) {
	return String(value).replace(/[&<>"']/g, character => '&#' + character.charCodeAt(0) + ';');
}

function selectedValues(name) {
	return state.filters[name] || [];
}

function hasFilters() {
	return !!filter.value.trim() || Object.values(state.filters).some(values => values.length > 0);
}

/** Renders the filter menus of the toolbar, keeping the selections that the new options still offer. */
function renderFilters() {
	for (const definition of filterDefinitions) {
		const offered = definition.options.map(option => option.value);
		state.filters[definition.name] = selectedValues(definition.name).filter(value => offered.includes(value));
	}
	filtersElement.innerHTML = filterDefinitions.map(definition => {
		const selected = selectedValues(definition.name);
		const options = definition.options.map(option =>
			'<label class="filter-option"><input type="checkbox" value="' + escapeText(option.value) + '"' + (selected.includes(option.value) ? ' checked' : '') + '>'
			+ (option.color ? '<span class="filter-dot" style="background-color:' + option.color + '"></span>' : '')
			+ '<span class="filter-label">' + escapeText(option.label) + '</span><span class="filter-option-count">' + option.count + '</span></label>').join('');
		const open = openFilter === definition.name;
		return '<div class="filter-menu-host" data-filter="' + definition.name + '">'
			+ '<button class="filter-button" aria-haspopup="true" aria-expanded="' + open + '"><span>' + escapeText(definition.label) + '</span><span class="filter-count"></span><span class="chevron"></span></button>'
			+ '<div class="filter-menu"' + (open ? '' : ' hidden') + '>' + options + '</div></div>';
	}).join('');
	updateFilterButtons();
}

function updateFilterButtons() {
	for (const host of filtersElement.querySelectorAll('.filter-menu-host')) {
		const count = selectedValues(host.dataset.filter).length;
		host.classList.toggle('active', count > 0);
		host.querySelector('.filter-count').textContent = count ? String(count) : '';
	}
	clearButton.hidden = !hasFilters();
}

function setOpenFilter(name) {
	openFilter = name;
	for (const host of filtersElement.querySelectorAll('.filter-menu-host')) {
		const open = host.dataset.filter === name;
		host.querySelector('.filter-menu').hidden = !open;
		host.querySelector('.filter-button').setAttribute('aria-expanded', String(open));
	}
}

/** Returns a task's values for a filter: one for status and priority, a list for the others. */
function taskValues(task, name) {
	const value = task.dataset[name] || '';
	return name === 'status' || name === 'priority' ? [value] : value.split(' ').filter(Boolean);
}

function saveState() {
	vscode.setState(state);
}

function applyFilter() {
	const query = filter.value.trim().toLocaleLowerCase();
	const active = Object.entries(state.filters).filter(([, values]) => values.length > 0);
	for (const task of content.querySelectorAll('.task')) {
		const matchesQuery = !query || task.dataset.search.includes(query);
		task.hidden = !matchesQuery || !active.every(([name, values]) => taskValues(task, name).some(value => values.includes(value)));
	}
	for (const column of content.querySelectorAll('.column')) {
		column.querySelector('.count').textContent = String(column.querySelectorAll('.task:not([hidden])').length);
	}
	state.filter = filter.value;
	updateFilterButtons();
	saveState();
}

/** Shows how long ago each \`data-since\` time was. */
function updateTimes() {
	const now = Date.now();
	for (const element of content.querySelectorAll('[data-since]')) {
		const minutes = Math.max(0, Math.floor((now - Number(element.dataset.since)) / 60000));
		element.textContent = minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
	}
}

window.addEventListener('message', event => {
	const message = event.data;
	if (message.type !== 'render') {
		return;
	}
	const board = content.querySelector('.board');
	const scrollLeft = board ? board.scrollLeft : 0;
	const scrollTops = new Map(Array.from(content.querySelectorAll('.column'), column => [column.dataset.column, column.querySelector('.cards').scrollTop]));
	content.innerHTML = message.html;
	meta.innerHTML = message.meta;
	banner.innerHTML = message.banner;
	banner.hidden = !message.banner;
	if (message.filters.length) {
		filterDefinitions = message.filters;
		renderFilters();
	}
	applyFilter();
	updateTimes();
	const newBoard = content.querySelector('.board');
	if (newBoard) {
		newBoard.scrollLeft = scrollLeft;
	}
	for (const column of content.querySelectorAll('.column')) {
		column.querySelector('.cards').scrollTop = scrollTops.get(column.dataset.column) || 0;
	}
});

filter.addEventListener('input', applyFilter);

filtersElement.addEventListener('click', event => {
	const button = event.target.closest('.filter-button');
	if (button) {
		const name = button.closest('.filter-menu-host').dataset.filter;
		setOpenFilter(openFilter === name ? undefined : name);
	}
});
filtersElement.addEventListener('change', event => {
	const host = event.target.closest('.filter-menu-host');
	if (host) {
		state.filters[host.dataset.filter] = Array.from(host.querySelectorAll('input:checked'), input => input.value);
		applyFilter();
	}
});
document.addEventListener('click', event => {
	if (openFilter && !event.target.closest('.filter-menu-host')) {
		setOpenFilter(undefined);
	}
});
document.addEventListener('keydown', event => {
	if (event.key === 'Escape' && openFilter) {
		const button = filtersElement.querySelector('[data-filter="' + openFilter + '"] .filter-button');
		setOpenFilter(undefined);
		button?.focus();
	}
});
clearButton.addEventListener('click', () => {
	filter.value = '';
	state.filters = {};
	renderFilters();
	applyFilter();
});

function activate(target) {
	const command = target.closest('[data-command]');
	if (command) {
		vscode.postMessage({ type: 'command', command: command.dataset.command });
		return;
	}
	const action = target.closest('[data-action]');
	if (action) {
		vscode.postMessage({ type: 'action', action: action.dataset.action, taskId: action.closest('[data-task]').dataset.task });
		return;
	}
	const link = target.closest('[data-url]');
	if (link) {
		vscode.postMessage({ type: 'open', url: link.dataset.url });
	}
}

content.addEventListener('click', event => activate(event.target));
banner.addEventListener('click', event => activate(event.target));
meta.addEventListener('click', event => activate(event.target));
// A profile picture that fails to load leaves the initials under it visible.
content.addEventListener('error', event => {
	if (event.target instanceof HTMLImageElement) {
		event.target.remove();
	}
}, true);
content.addEventListener('keydown', event => {
	if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-url]')) {
		event.preventDefault();
		activate(event.target);
	}
});

setInterval(updateTimes, 30000);
vscode.postMessage({ type: 'ready' });
`;
