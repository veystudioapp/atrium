/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CancellationToken } from 'vscode';

const apiBase = 'https://api.clickup.com/api/v2';

/** The tasks endpoint returns at most 100 tasks per page. This caps a list at 10,000 tasks. */
const maxPages = 100;

/** A status of a ClickUp task, as the API returns it. */
export interface ClickUpStatus {
	readonly status: string;
	readonly color?: string;
	readonly type?: string;
}

/** A user assigned to a ClickUp task, as the API returns it. */
export interface ClickUpUser {
	readonly id: number;
	readonly username?: string | null;
	readonly email?: string | null;
	readonly initials?: string | null;
	readonly color?: string | null;
	/** The URL of the user's profile picture. */
	readonly profilePicture?: string | null;
}

/** The priority of a ClickUp task, as the API returns it. */
export interface ClickUpPriority {
	/** `urgent`, `high`, `normal` or `low`. */
	readonly priority: string;
	readonly color?: string;
}

/** A ClickUp task or subtask, with the fields that the board uses. */
export interface ClickUpTask {
	readonly id: string;
	readonly custom_id?: string | null;
	readonly name: string;
	readonly status: ClickUpStatus;
	readonly assignees?: readonly ClickUpUser[];
	readonly url: string;
	/** The ID of the parent task, for a subtask. */
	readonly parent?: string | null;
	/** Unix time in milliseconds, as a string. */
	readonly date_updated?: string | null;
	/** Unix time in milliseconds, as a string. */
	readonly due_date?: string | null;
	readonly priority?: ClickUpPriority | null;
	readonly orderindex?: string | number | null;
}

/** A ClickUp list. */
export interface ClickUpList {
	readonly id: string;
	readonly name: string;
}

/** An error response of the ClickUp API. `status` is the HTTP status, or 0 when no response arrived. */
export class ClickUpError extends Error {
	constructor(message: string, readonly status: number) {
		super(message);
	}
}

/**
 * Returns the ID of the ClickUp list that `input` names: either the ID itself, or the URL of the
 * list (`…/v/li/<id>`) or of one of its views (`…/v/l/<type>-<id>-<n>`).
 */
export function parseListId(input: string): string | undefined {
	const value = input.trim();
	if (/^\d+$/.test(value)) {
		return value;
	}
	const match = /\/li\/(?<id>\d+)/.exec(value) ?? /\/v\/l\/\d+-(?<id>\d+)-\d+/.exec(value);
	return match?.groups?.id;
}

/** Fetches the user that the API token belongs to. */
export async function fetchUser(apiToken: string, token: CancellationToken): Promise<ClickUpUser> {
	return (await request<{ user: ClickUpUser }>(apiToken, '/user', token)).user;
}

/** Fetches the list with the given ID. */
export async function fetchList(apiToken: string, listId: string, token: CancellationToken): Promise<ClickUpList> {
	return request<ClickUpList>(apiToken, `/list/${encodeURIComponent(listId)}`, token);
}

/** Fetches all tasks of the list with the given ID, with their subtasks, from every page. */
export async function fetchListTasks(apiToken: string, listId: string, includeClosed: boolean, token: CancellationToken): Promise<ClickUpTask[]> {
	const tasks: ClickUpTask[] = [];
	for (let page = 0; page < maxPages; page++) {
		const query = new URLSearchParams({
			subtasks: 'true',
			include_closed: String(includeClosed),
			archived: 'false',
			page: String(page),
		});
		const result = await request<{ tasks: ClickUpTask[]; last_page?: boolean }>(apiToken, `/list/${encodeURIComponent(listId)}/task?${query}`, token);
		tasks.push(...result.tasks);
		if (result.last_page !== false || result.tasks.length === 0) {
			break;
		}
	}
	return tasks;
}

async function request<T>(apiToken: string, path: string, token: CancellationToken): Promise<T> {
	const controller = new AbortController();
	const cancellation = token.onCancellationRequested(() => controller.abort());
	try {
		let response: Response;
		try {
			response = await fetch(`${apiBase}${path}`, {
				headers: { 'Authorization': apiToken, 'Accept': 'application/json' },
				signal: controller.signal,
			});
		} catch (error) {
			throw new ClickUpError(error instanceof Error ? error.message : String(error), 0);
		}
		if (!response.ok) {
			let message = response.statusText;
			try {
				const body = await response.json() as { err?: string; ECODE?: string };
				message = body.err ?? message;
			} catch {
				// Keep the status text.
			}
			throw new ClickUpError(message, response.status);
		}
		return await response.json() as T;
	} finally {
		cancellation.dispose();
	}
}
