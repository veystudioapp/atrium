/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ClickUpTask } from './clickup';

/** A top-level task of a list, with its subtasks. */
export interface TaskCard {
	readonly task: ClickUpTask;
	/** All subtasks of the task, nested ones included, in ClickUp order. */
	readonly subtasks: readonly ClickUpTask[];
}

/**
 * Groups the tasks of a list (as returned with `subtasks=true`) into its top-level tasks with
 * their subtasks, most recently updated first.
 */
export function groupTasks(tasks: readonly ClickUpTask[]): TaskCard[] {
	const byId = new Map(tasks.map(task => [task.id, task]));
	const subtasksByRoot = new Map<string, ClickUpTask[]>();
	const roots: ClickUpTask[] = [];
	for (const task of tasks) {
		const root = findRoot(task, byId);
		if (root === task) {
			roots.push(task);
		} else {
			let subtasks = subtasksByRoot.get(root.id);
			if (!subtasks) {
				subtasks = [];
				subtasksByRoot.set(root.id, subtasks);
			}
			subtasks.push(task);
		}
	}
	return roots
		.map(task => ({ task, subtasks: (subtasksByRoot.get(task.id) ?? []).sort(compareOrder) }))
		.sort((a, b) => updatedTime(b.task) - updatedTime(a.task));
}

/** Whether ClickUp counts the task as done or closed. */
export function isDone(task: ClickUpTask): boolean {
	return task.status.type === 'closed' || task.status.type === 'done';
}

/** Returns the top-level task above `task` among the loaded tasks, or `task` itself. */
function findRoot(task: ClickUpTask, byId: ReadonlyMap<string, ClickUpTask>): ClickUpTask {
	const seen = new Set<string>([task.id]);
	let current = task;
	while (current.parent) {
		const parent = byId.get(current.parent);
		if (!parent || seen.has(parent.id)) {
			break;
		}
		seen.add(parent.id);
		current = parent;
	}
	return current;
}

function compareOrder(a: ClickUpTask, b: ClickUpTask): number {
	return Number(a.orderindex ?? 0) - Number(b.orderindex ?? 0);
}

function updatedTime(task: ClickUpTask): number {
	return Number(task.date_updated ?? 0);
}
