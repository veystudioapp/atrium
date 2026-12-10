/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ClickUpTask } from './clickup';

/** A rule of the `clickupboard.rules` setting. */
export interface PhaseRule {
	/** The name of the subtask that the rule matches; without it, the rule matches the task itself. */
	readonly subtask?: string;
	/** The status, or statuses, that the subtask (or task) must have; without it, any status matches. */
	readonly status?: string | readonly string[];
	/** The column of the task when the rule matches. */
	readonly phase: string;
}

/** How the board places tasks in columns. */
export interface BoardConfig {
	readonly phases: readonly string[];
	readonly defaultPhase: string;
	readonly rules: readonly PhaseRule[];
}

/** A task on the board, with its subtasks and the rule matches that placed it. */
export interface BoardCard {
	readonly task: ClickUpTask;
	/** All subtasks of the task, nested ones included, in ClickUp order. */
	readonly subtasks: readonly ClickUpTask[];
	readonly phase: string;
	/** The subtask (or the task itself) whose rule decided the column, if a rule matched. */
	readonly decidedBy?: ClickUpTask;
}

/** A column of the board. */
export interface BoardColumn {
	readonly phase: string;
	readonly cards: readonly BoardCard[];
}

type Matcher = (value: string) => boolean;

interface CompiledRule {
	readonly subtask: Matcher | undefined;
	readonly status: Matcher | undefined;
	readonly rank: number;
}

/**
 * Returns a matcher for a name or status pattern. `/source/flags` is a regular expression; any
 * other pattern matches the whole value, ignoring case and surrounding whitespace.
 */
function createMatcher(pattern: string): Matcher {
	const regex = /^\/(?<source>.+)\/(?<flags>[a-z]*)$/.exec(pattern.trim());
	if (regex?.groups) {
		try {
			// Drop the flags that make `test` stateful.
			const expression = new RegExp(regex.groups.source, regex.groups.flags.replace(/[gy]/g, ''));
			return value => expression.test(value);
		} catch {
			return () => false;
		}
	}
	const expected = normalize(pattern);
	return value => normalize(value) === expected;
}

function normalize(value: string): string {
	return value.trim().toLocaleLowerCase();
}

function createStatusMatcher(status: string | readonly string[] | undefined): Matcher | undefined {
	if (status === undefined) {
		return undefined;
	}
	const matchers = (typeof status === 'string' ? [status] : status).map(createMatcher);
	return value => matchers.some(matcher => matcher(value));
}

/**
 * Returns the columns of the board, in order: the configured phases, then any phase that only the
 * rules or the default phase name.
 */
export function getPhases(config: BoardConfig): string[] {
	const phases: string[] = [];
	for (const phase of [...config.phases, config.defaultPhase, ...config.rules.map(rule => rule.phase)]) {
		if (phase && !phases.includes(phase)) {
			phases.push(phase);
		}
	}
	return phases;
}

/**
 * Groups the tasks of a list (as returned with `subtasks=true`) into cards and places each card in
 * a column. A card's column comes from the rules that match the card's task or its subtasks; when
 * several match, the column furthest to the right wins.
 */
export function buildBoard(tasks: readonly ClickUpTask[], config: BoardConfig): BoardColumn[] {
	const phases = getPhases(config);
	const rules: CompiledRule[] = config.rules
		.filter(rule => typeof rule?.phase === 'string' && rule.phase)
		.map(rule => ({
			subtask: typeof rule.subtask === 'string' ? createMatcher(rule.subtask) : undefined,
			status: createStatusMatcher(rule.status),
			rank: phases.indexOf(rule.phase),
		}));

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

	const defaultRank = phases.indexOf(config.defaultPhase);
	const cardsByRank = phases.map((): BoardCard[] => []);
	for (const task of roots) {
		const subtasks = (subtasksByRoot.get(task.id) ?? []).sort(compareOrder);
		let rank = -1;
		let decidedBy: ClickUpTask | undefined;
		for (const rule of rules) {
			if (rule.rank <= rank) {
				continue;
			}
			const candidates = rule.subtask ? subtasks.filter(subtask => rule.subtask!(subtask.name)) : [task];
			const match = candidates.find(candidate => !rule.status || rule.status(candidate.status.status));
			if (match) {
				rank = rule.rank;
				decidedBy = match;
			}
		}
		cardsByRank[rank === -1 ? defaultRank : rank].push({ task, subtasks, phase: phases[rank === -1 ? defaultRank : rank], decidedBy });
	}

	return phases.map((phase, index) => ({
		phase,
		cards: cardsByRank[index].sort((a, b) => updatedTime(b.task) - updatedTime(a.task)),
	}));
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
