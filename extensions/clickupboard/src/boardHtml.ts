/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { ClickUpPriority, ClickUpStatus, ClickUpTask, ClickUpUser } from './clickup';
import type { PullRequest, PullRequestsByTask } from './github';
import type { BoardCard, BoardColumn } from './rules';

/** Commands that the board's buttons can run. */
export const boardCommands = ['refresh', 'selectList', 'setToken', 'signInToGitHub'] as const;
export type BoardCommand = typeof boardCommands[number];

/** Whether the board could load pull requests from GitHub. */
export type GitHubStatus =
	| { readonly kind: 'off' }
	| { readonly kind: 'ghMissing' }
	| { readonly kind: 'signedOut' }
	| { readonly kind: 'noRepositories' }
	| { readonly kind: 'loaded'; readonly repositories: readonly string[] }
	| { readonly kind: 'error'; readonly message: string };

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
		<div class="view-switch" role="group" aria-label="${escapeHtml(vscode.l10n.t('View'))}">
			<button data-view="board" aria-pressed="true">${escapeHtml(vscode.l10n.t('Board'))}</button>
			<button data-view="list" aria-pressed="false">${escapeHtml(vscode.l10n.t('List'))}</button>
		</div>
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

/**
 * Returns the markup of the content (a message, or both the board and the list view, of which the
 * page shows one), of the toolbar's status and of the error banner.
 */
export function renderContent(content: BoardContent): { html: string; meta: string; banner: string; filters: readonly Filter[] } {
	if (content.kind === 'message') {
		const button = content.command
			? `<button class="button" data-command="${content.command.id}">${escapeHtml(content.command.label)}</button>`
			: '';
		return { html: `<div class="message"><p>${escapeHtml(content.message)}</p>${button}</div>`, meta: '', banner: '', filters: [] };
	}

	const updated = escapeHtml(vscode.l10n.t('Updated {0}', content.updated.toLocaleTimeString(vscode.env.language))) + renderGitHubStatus(content.github);
	const banner = content.error
		? `${escapeHtml(content.error)} <button class="link" data-command="refresh">${escapeHtml(vscode.l10n.t('Retry'))}</button>`
		: '';
	const prs = content.pullRequests;
	const html = `<div class="board">${content.columns.map(column => renderColumn(column, prs)).join('')}</div><div class="list"><div class="table">${content.columns.map(column => renderGroup(column, prs)).join('')}</div></div>`;
	return { html, meta: updated, banner, filters: getFilters(content.columns, content.me) };
}

/** The values of a card's task for the filters of the toolbar. */
interface FilterValues {
	/** The IDs of the users assigned to the task or its subtasks, or `none`. */
	readonly assignee: readonly string[];
	readonly status: string;
	/** `urgent`, `high`, `normal`, `low` or `none`. */
	readonly priority: string;
	/** `overdue`, `today` and `week` (the next 7 days), or `none` without a due date. */
	readonly due: readonly string[];
}

function getFilterValues(card: BoardCard): FilterValues {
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

/** Returns the attributes of a card's task that the toolbar's filters match. */
function filterAttributes(card: BoardCard): string {
	const values = getFilterValues(card);
	return `data-assignee="${escapeHtml(values.assignee.join(' '))}" data-status="${escapeHtml(values.status)}" data-priority="${escapeHtml(values.priority)}" data-due="${escapeHtml(values.due.join(' '))}"`;
}

/** Returns the filters of the toolbar, with the values that the board's tasks have. */
function getFilters(columns: readonly BoardColumn[], me: number | undefined): Filter[] {
	const cards = columns.flatMap(column => column.cards);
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
			options: ['urgent', 'high', 'normal', 'low', 'none'].flatMap(value => option(counts.priority, value, value === 'none' ? vscode.l10n.t('No Priority') : priorityLabel(value), priorityColor(value, cards))),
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

/** Returns the color that ClickUp gives a priority, from a task that has it. */
function priorityColor(priority: string, cards: readonly BoardCard[]): string | undefined {
	return cards.find(card => card.task.priority?.priority === priority)?.task.priority?.color;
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

function isDone(task: ClickUpTask): boolean {
	return task.status.type === 'closed' || task.status.type === 'done';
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
			return ` · <span title="${escapeHtml(github.repositories.join('\n'))}">${escapeHtml(vscode.l10n.t('Pull requests from {0}', github.repositories.length === 1 ? github.repositories[0] : vscode.l10n.t('{0} repositories', github.repositories.length)))}</span>`;
		case 'off':
			return '';
	}
}

/** Returns the pull requests that name the given tasks, without duplicates. */
function pullRequestsOf(tasks: readonly ClickUpTask[], prs: PullRequestsByTask): PullRequest[] {
	const result = new Map<string, PullRequest>();
	for (const task of tasks) {
		for (const pr of prs.get(task.id.toLowerCase()) ?? []) {
			result.set(pr.url, pr);
		}
	}
	return [...result.values()];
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

function renderColumn(column: BoardColumn, prs: PullRequestsByTask): string {
	return `<section class="column" data-phase="${escapeHtml(column.phase)}" aria-label="${escapeHtml(column.phase)}">
	<h2 class="column-title"><span>${escapeHtml(column.phase)}</span><span class="count">${column.cards.length}</span></h2>
	<div class="cards">${column.cards.map(card => renderCard(card, prs)).join('')}</div>
</section>`;
}

/** Returns the text that the filter matches for a card: its task and subtasks, and their assignees. */
function searchText(card: BoardCard): string {
	const { task, subtasks } = card;
	return [task.name, task.custom_id ?? '', ...subtasks.map(subtask => subtask.name), ...[task, ...subtasks].flatMap(item => item.assignees ?? []).map(userName)]
		.join('\n')
		.toLocaleLowerCase();
}

/** Returns the tooltip of a card's task: its name and the rule match that placed it. */
function cardTooltip(card: BoardCard): string {
	const { task } = card;
	const reason = card.decidedBy
		? card.decidedBy === task
			? vscode.l10n.t('Placed by the task status: {0}', task.status.status)
			: vscode.l10n.t('Placed by subtask "{0}": {1}', card.decidedBy.name, card.decidedBy.status.status)
		: vscode.l10n.t('No rule matched');
	return `${task.name}\n${reason}`;
}

/** Returns the attributes that make an element open a URL (of a task or pull request) when clicked. */
function linkAttributes(url: string, tooltip: string): string {
	return `tabindex="0" role="link" data-url="${escapeHtml(url)}" title="${escapeHtml(tooltip)}"`;
}

function renderCard(card: BoardCard, prs: PullRequestsByTask): string {
	const { task } = card;
	const pullRequests = pullRequestsOf([task, ...card.subtasks], prs);
	return `<article class="card task" data-search="${escapeHtml(searchText(card))}" ${filterAttributes(card)} ${linkAttributes(task.url, cardTooltip(card))}>
	<div class="card-head"><span class="status" ${statusStyle(task.status)}>${escapeHtml(task.status.status)}</span>${task.custom_id ? `<span class="task-id">${escapeHtml(task.custom_id)}</span>` : ''}</div>
	<div class="card-title">${escapeHtml(task.name)}</div>
	${pullRequests.length ? `<div class="prs">${renderPullRequests(pullRequests)}</div>` : ''}
	${renderAssignees(task)}
</article>`;
}

/** Returns a group of the list view: the tasks of a phase, as rows. */
function renderGroup(column: BoardColumn, prs: PullRequestsByTask): string {
	const header = `<div class="row header" aria-hidden="true"><span>${escapeHtml(vscode.l10n.t('Name'))}</span><span>${escapeHtml(vscode.l10n.t('Assignee'))}</span><span>${escapeHtml(vscode.l10n.t('Due Date'))}</span><span>${escapeHtml(vscode.l10n.t('Priority'))}</span><span>${escapeHtml(vscode.l10n.t('Status'))}</span><span>${escapeHtml(vscode.l10n.t('Pull Requests'))}</span></div>`;
	return `<section class="group" data-phase="${escapeHtml(column.phase)}">
	<button class="group-title" data-toggle aria-expanded="true"><span class="chevron"></span><span class="phase">${escapeHtml(column.phase)}</span><span class="count">${column.cards.length}</span></button>
	<div class="rows">${header}${column.cards.map(card => renderTaskRows(card, prs)).join('')}</div>
</section>`;
}

/**
 * Returns the rows of a card's task in the list view: the task, then its subtasks indented below
 * it, nested ones deeper, in ClickUp order. The task's expander shows and hides the subtasks.
 */
function renderTaskRows(card: BoardCard, prs: PullRequestsByTask): string {
	const { task, subtasks } = card;
	const childrenById = new Map<string, ClickUpTask[]>();
	const ids = new Set([task.id, ...subtasks.map(subtask => subtask.id)]);
	for (const subtask of subtasks) {
		// A subtask whose parent isn't loaded hangs directly below the task.
		const parent = subtask.parent && ids.has(subtask.parent) ? subtask.parent : task.id;
		const children = childrenById.get(parent) ?? [];
		children.push(subtask);
		childrenById.set(parent, children);
	}
	const subtaskRows: string[] = [];
	const visit = (parent: ClickUpTask, depth: number, seen: Set<string>) => {
		for (const child of childrenById.get(parent.id) ?? []) {
			if (!seen.has(child.id)) {
				seen.add(child.id);
				subtaskRows.push(renderRow(child, depth, `${child.name}: ${child.status.status}`, '<span class="expander"></span>', prs));
				visit(child, depth + 1, seen);
			}
		}
	};
	visit(task, 1, new Set([task.id]));

	const expander = subtasks.length
		? `<button class="expander" data-expand aria-expanded="true" title="${escapeHtml(vscode.l10n.t('Show or Hide Subtasks'))}"><span class="chevron"></span>${subtasks.length}</button>`
		: '<span class="expander"></span>';
	return `<div class="task-rows task" data-task="${escapeHtml(task.id)}" data-search="${escapeHtml(searchText(card))}" ${filterAttributes(card)}>${renderRow(task, 0, cardTooltip(card), expander, prs)}${subtaskRows.length ? `<div class="subtasks">${subtaskRows.join('')}</div>` : ''}</div>`;
}

function renderRow(task: ClickUpTask, depth: number, tooltip: string, expander: string, prs: PullRequestsByTask): string {
	return `<div class="row${depth ? ' subtask' : ''}" ${linkAttributes(task.url, tooltip)}>
	<span class="cell name" style="--depth:${depth}">${expander}<span class="status-dot" ${statusStyle(task.status)}></span><span class="row-title">${escapeHtml(task.name)}</span>${task.custom_id ? `<span class="task-id">${escapeHtml(task.custom_id)}</span>` : ''}</span>
	<span class="cell">${renderAssignees(task)}</span>
	${renderDueDate(task)}
	${renderPriority(task.priority)}
	<span class="cell"><span class="status-pill" ${statusStyle(task.status)}>${escapeHtml(task.status.status)}</span></span>
	<span class="cell prs">${renderPullRequests(pullRequestsOf([task], prs))}</span>
</div>`;
}

function renderDueDate(task: ClickUpTask): string {
	const time = Number(task.due_date);
	if (!task.due_date || !time) {
		return '<span class="cell due"></span>';
	}
	const date = new Date(time);
	const sameYear = date.getFullYear() === new Date().getFullYear();
	const label = date.toLocaleDateString(vscode.env.language, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
	const overdue = !isDone(task) && time < Date.now();
	return `<span class="cell due${overdue ? ' overdue' : ''}" title="${escapeHtml(date.toLocaleString(vscode.env.language))}">${escapeHtml(label)}</span>`;
}

function renderPriority(priority: ClickUpPriority | null | undefined): string {
	if (!priority?.priority) {
		return '<span class="cell priority"></span>';
	}
	const color = safeColor(priority.color);
	return `<span class="cell priority"${color ? ` style="--priority-color:${color}"` : ''}><span class="flag"></span>${escapeHtml(priorityLabel(priority.priority))}</span>`;
}

function renderAssignees(task: ClickUpTask): string {
	const assignees = task.assignees ?? [];
	if (!assignees.length) {
		return '';
	}
	return `<div class="assignees">${assignees.map(user => renderAvatar(user, 'avatar')).join('')}</div>`;
}

/** Returns a user's avatar: the profile picture, over the initials that show if it has none or fails to load. */
function renderAvatar(user: ClickUpUser, className: string): string {
	const color = safeColor(user.color);
	const picture = safeImageUrl(user.profilePicture);
	return `<span class="${className}" title="${escapeHtml(userName(user))}"${color ? ` style="background-color:${color}"` : ''}>${escapeHtml(initials(user))}${picture ? `<img src="${escapeHtml(picture)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</span>`;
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
const viewButtons = document.querySelectorAll('.view-switch [data-view]');
const filtersElement = document.getElementById('filters');
const clearButton = document.getElementById('clear-filters');
const state = Object.assign({ filter: '', view: 'board', collapsed: [], collapsedTasks: [], filters: {} }, vscode.getState());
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

function showView(view) {
	state.view = view === 'list' ? 'list' : 'board';
	document.body.dataset.view = state.view;
	for (const button of viewButtons) {
		button.setAttribute('aria-pressed', String(button.dataset.view === state.view));
	}
	saveState();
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
	// Like ClickUp, the list view leaves out the groups without tasks.
	for (const group of content.querySelectorAll('.group')) {
		const count = group.querySelectorAll('.task:not([hidden])').length;
		group.querySelector('.count').textContent = String(count);
		group.hidden = count === 0;
	}
	state.filter = filter.value;
	updateFilterButtons();
	saveState();
}

function applyCollapsed() {
	for (const group of content.querySelectorAll('.group')) {
		const collapsed = state.collapsed.includes(group.dataset.phase);
		group.classList.toggle('collapsed', collapsed);
		group.querySelector('[data-toggle]').setAttribute('aria-expanded', String(!collapsed));
	}
}

function applyCollapsedTasks() {
	for (const rows of content.querySelectorAll('.task-rows')) {
		const collapsed = state.collapsedTasks.includes(rows.dataset.task);
		rows.classList.toggle('collapsed', collapsed);
		const expander = rows.querySelector('[data-expand]');
		if (expander) {
			expander.setAttribute('aria-expanded', String(!collapsed));
		}
	}
}

function toggleTask(rows) {
	const id = rows.dataset.task;
	state.collapsedTasks = state.collapsedTasks.includes(id) ? state.collapsedTasks.filter(item => item !== id) : [...state.collapsedTasks, id];
	applyCollapsedTasks();
	saveState();
}

function toggleGroup(group) {
	const phase = group.dataset.phase;
	state.collapsed = state.collapsed.includes(phase) ? state.collapsed.filter(item => item !== phase) : [...state.collapsed, phase];
	applyCollapsed();
	saveState();
}

window.addEventListener('message', event => {
	const message = event.data;
	if (message.type !== 'render') {
		return;
	}
	const board = content.querySelector('.board');
	const list = content.querySelector('.list');
	const scrollLeft = board ? board.scrollLeft : 0;
	const listScrollTop = list ? list.scrollTop : 0;
	const scrollTops = new Map(Array.from(content.querySelectorAll('.column'), column => [column.dataset.phase, column.querySelector('.cards').scrollTop]));
	content.innerHTML = message.html;
	meta.innerHTML = message.meta;
	banner.innerHTML = message.banner;
	banner.hidden = !message.banner;
	if (message.filters.length) {
		filterDefinitions = message.filters;
		renderFilters();
	}
	applyCollapsed();
	applyCollapsedTasks();
	applyFilter();
	const newBoard = content.querySelector('.board');
	const newList = content.querySelector('.list');
	if (newBoard) {
		newBoard.scrollLeft = scrollLeft;
	}
	if (newList) {
		newList.scrollTop = listScrollTop;
	}
	for (const column of content.querySelectorAll('.column')) {
		column.querySelector('.cards').scrollTop = scrollTops.get(column.dataset.phase) || 0;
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
for (const button of viewButtons) {
	button.addEventListener('click', () => showView(button.dataset.view));
}

function activate(target) {
	const command = target.closest('[data-command]');
	if (command) {
		vscode.postMessage({ type: 'command', command: command.dataset.command });
		return;
	}
	const expand = target.closest('[data-expand]');
	if (expand) {
		toggleTask(expand.closest('.task-rows'));
		return;
	}
	const toggle = target.closest('[data-toggle]');
	if (toggle) {
		toggleGroup(toggle.closest('.group'));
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

showView(state.view);
vscode.postMessage({ type: 'ready' });
`;
