/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ClickUpComment, ClickUpTaskDetails, ClickUpUser } from './clickup';
import type { PullRequest } from './github';
import type { TaskCard } from './tasks';

/** The comments of a task that its context includes, the most recent ones. */
const maxComments = 30;
/** The length at which the context cuts a description or comment short. */
const maxDescriptionLength = 20_000;
const maxCommentLength = 2_000;

/** Returns a branch name for a task that the board links its pull requests to, such as `cu-86abc-fix-login`. */
export function branchName(taskId: string, taskName: string): string {
	const slug = taskName.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
	return slug ? `cu-${taskId}-${slug}` : `cu-${taskId}`;
}

/** Returns the task's details as Markdown, which every stage of its workflow reads. */
export function formatTaskContext(details: ClickUpTaskDetails, card: TaskCard, pullRequests: readonly PullRequest[], comments: readonly ClickUpComment[]): string {
	const lines: string[] = [`# ClickUp task: ${details.name}`, ''];
	lines.push(`- ID: ${details.id}${details.custom_id ? ` (${details.custom_id})` : ''}`);
	lines.push(`- URL: ${details.url}`);
	lines.push(`- Status: ${details.status.status}`);
	if (details.assignees?.length) {
		lines.push(`- Assignees: ${details.assignees.map(userName).join(', ')}`);
	}
	if (details.priority?.priority) {
		lines.push(`- Priority: ${details.priority.priority}`);
	}
	if (details.due_date && Number(details.due_date)) {
		lines.push(`- Due: ${new Date(Number(details.due_date)).toISOString().slice(0, 10)}`);
	}
	if (details.tags?.length) {
		lines.push(`- Tags: ${details.tags.map(tag => tag.name).join(', ')}`);
	}
	for (const field of details.custom_fields ?? []) {
		const value = formatFieldValue(field.value);
		if (value) {
			lines.push(`- ${field.name}: ${value}`);
		}
	}

	const description = (details.markdown_description || details.text_content || details.description || '').trim();
	lines.push('', '## Description', '', description ? truncate(description, maxDescriptionLength) : '(no description)');

	const checklists = (details.checklists ?? []).filter(checklist => checklist.items?.length);
	if (checklists.length) {
		lines.push('', '## Checklists');
		for (const checklist of checklists) {
			lines.push('', `### ${checklist.name}`, ...(checklist.items ?? []).map(item => `- [${item.resolved ? 'x' : ' '}] ${item.name}`));
		}
	}

	if (card.subtasks.length) {
		lines.push('', '## Subtasks', '', ...card.subtasks.map(subtask => {
			const assignees = subtask.assignees?.length ? `, ${subtask.assignees.map(userName).join(', ')}` : '';
			return `- ${subtask.name}: ${subtask.status.status}${assignees} (${subtask.url})`;
		}));
	}

	if (pullRequests.length) {
		lines.push('', '## Pull requests', '', ...pullRequests.map(pr => `- ${pr.repository}#${pr.number} ${pr.title} (${pr.state}): ${pr.url}`));
	}

	const recent = comments.slice(-maxComments);
	if (recent.length) {
		lines.push('', '## Comments', '');
		if (recent.length < comments.length) {
			lines.push(`(the ${recent.length} most recent of ${comments.length})`, '');
		}
		for (const comment of recent) {
			const date = comment.date && Number(comment.date) ? ` (${new Date(Number(comment.date)).toISOString().slice(0, 10)})` : '';
			lines.push(`**${comment.user ? userName(comment.user) : 'Unknown'}**${date}:`, truncate(comment.comment_text.trim(), maxCommentLength), '');
		}
	}
	return lines.join('\n').trim();
}

/** Returns a custom field's value as text, if it is a plain value. Fields of other types, such as dropdowns, are left out. */
function formatFieldValue(value: unknown): string | undefined {
	if (typeof value === 'string') {
		return value.trim() || undefined;
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		return String(value);
	}
	return undefined;
}

function truncate(value: string, length: number): string {
	return value.length > length ? `${value.slice(0, length)}\n…(truncated)` : value;
}

function userName(user: ClickUpUser): string {
	return user.username || user.email || String(user.id);
}
