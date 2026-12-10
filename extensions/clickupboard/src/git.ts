/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** A git worktree that a run works in. */
export interface Worktree {
	readonly path: string;
	readonly branch: string;
	/** The ref that the branch started from, such as `origin/main`. */
	readonly baseRef: string;
}

/** The git commands that change worktrees, one after the other per repository, as git locks them. */
const queues = new Map<string, Promise<unknown>>();

function serialize<T>(repository: string, work: () => Promise<T>): Promise<T> {
	const previous = queues.get(repository) ?? Promise.resolve();
	const next = previous.then(work, work);
	queues.set(repository, next.catch(() => undefined));
	return next;
}

/**
 * Returns the worktree of `branch` of the repository, creating it (and the branch, from the base)
 * where it does not exist. The worktree goes to `worktreesFolder`, or next to the repository, in
 * `<repository>.worktrees`. Without `baseRef`, the branch starts from the remote's default branch.
 */
export function prepareWorktree(repository: string, branch: string, worktreesFolder: string, baseRef: string): Promise<Worktree> {
	return serialize(repository, async () => {
		const root = worktreesFolder || `${repository.replace(/[\\/]+$/, '')}.worktrees`;
		const worktreePath = path.join(root, branch);
		await git(repository, ['fetch', '--quiet', 'origin']).catch(() => undefined);
		const base = baseRef || await findDefaultBranch(repository);
		if (await fs.promises.stat(path.join(worktreePath, '.git')).then(() => true, () => false)) {
			return { path: worktreePath, branch, baseRef: base };
		}
		await fs.promises.mkdir(root, { recursive: true });
		const branchExists = await git(repository, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false);
		await git(repository, branchExists
			? ['worktree', 'add', worktreePath, branch]
			: ['worktree', 'add', '-b', branch, worktreePath, base]);
		return { path: worktreePath, branch, baseRef: base };
	});
}

/** Removes a worktree, with its changes. Its branch stays. */
export function removeWorktree(repository: string, worktreePath: string): Promise<void> {
	return serialize(repository, async () => {
		await git(repository, ['worktree', 'remove', '--force', worktreePath]);
	});
}

/** Returns the remote's default branch, such as `origin/main`, or else the branch checked out in the repository. */
async function findDefaultBranch(repository: string): Promise<string> {
	try {
		return (await git(repository, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])).trim();
	} catch {
		return (await git(repository, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
	}
}

function git(cwd: string, args: readonly string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		cp.execFile('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) => {
			if (error) {
				reject(new Error(stderr.trim() || error.message));
			} else {
				resolve(stdout);
			}
		});
	});
}
