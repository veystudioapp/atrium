/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'node:child_process';
import * as vscode from 'vscode';
import type { ClickUpTask } from './clickup';

/** The most recent pull requests that the board reads per repository. */
const maxPullRequests = 300;

/** A pull request that names ClickUp tasks. */
export interface PullRequest {
	/** `owner/name` of the repository. */
	readonly repository: string;
	readonly number: number;
	readonly title: string;
	readonly url: string;
	readonly state: 'open' | 'draft' | 'merged' | 'closed';
}

/** The pull requests of the board, by the lowercase ID of the ClickUp task they name. */
export type PullRequestsByTask = ReadonlyMap<string, readonly PullRequest[]>;

/** The pull request fields of `gh pr list --json` that the board uses. */
interface GhPullRequest {
	readonly number: number;
	readonly title: string;
	readonly body?: string | null;
	readonly url: string;
	readonly state: 'OPEN' | 'CLOSED' | 'MERGED';
	readonly isDraft?: boolean;
	readonly headRefName?: string;
}

/** The part of the built-in git extension's API that the board uses. */
interface GitApi {
	readonly repositories: readonly {
		readonly rootUri: vscode.Uri;
		readonly state: { readonly remotes: readonly { readonly fetchUrl?: string; readonly pushUrl?: string }[] };
	}[];
}

/** Why the GitHub CLI failed. */
export class GhError extends Error {
	constructor(message: string, readonly reason: 'missing' | 'signedOut' | 'failed') {
		super(message);
	}
}

/**
 * Returns the IDs of the ClickUp tasks that `text` names, in lowercase: as `CU-<id>`, or as a link
 * to the task (`https://app.clickup.com/t/<id>`, optionally with the workspace ID before the task ID).
 */
export function findTaskIds(text: string): string[] {
	const ids = new Set<string>();
	for (const match of text.matchAll(/(?<![a-z0-9])CU-(?<id>[a-z0-9]+)(?![a-z0-9])/gi)) {
		ids.add(match.groups!.id.toLowerCase());
	}
	for (const match of text.matchAll(/app\.clickup\.com\/t\/(?:\d+\/)?(?<id>[a-z0-9]+)(?![a-z0-9])/gi)) {
		ids.add(match.groups!.id.toLowerCase());
	}
	return [...ids];
}

/** Returns the pull requests that name the given tasks, without duplicates. */
export function pullRequestsOf(tasks: readonly ClickUpTask[], prs: PullRequestsByTask): PullRequest[] {
	const result = new Map<string, PullRequest>();
	for (const task of tasks) {
		for (const pr of prs.get(task.id.toLowerCase()) ?? []) {
			result.set(pr.url, pr);
		}
	}
	return [...result.values()];
}

/** Returns `owner/name` of the GitHub repository at a remote URL, such as `git@github.com:owner/name.git`. */
export function parseGitHubRepository(url: string): string | undefined {
	const match = /github\.com[:/](?<owner>[^/\s]+)\/(?<name>[^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
	return match?.groups ? `${match.groups.owner}/${match.groups.name}` : undefined;
}

/** Returns the GitHub repositories of the remotes of the git repositories open in the workspace. */
export async function getWorkspaceRepositories(): Promise<string[]> {
	return [...(await getWorkspaceRepositoryFolders()).keys()];
}

/**
 * Returns the GitHub repositories (`owner/name`) of the remotes of the git repositories open in
 * the workspace, with the root folder of the first git repository that has each.
 */
export async function getWorkspaceRepositoryFolders(): Promise<Map<string, vscode.Uri>> {
	const folders = new Map<string, vscode.Uri>();
	const extension = vscode.extensions.getExtension<{ getAPI(version: 1): GitApi }>('vscode.git');
	if (!extension) {
		return folders;
	}
	try {
		const api = (extension.isActive ? extension.exports : await extension.activate()).getAPI(1);
		for (const repository of api.repositories) {
			for (const remote of repository.state.remotes) {
				const name = parseGitHubRepository(remote.fetchUrl ?? remote.pushUrl ?? '');
				if (name && !folders.has(name)) {
					folders.set(name, repository.rootUri);
				}
			}
		}
	} catch {
		// No repositories then.
	}
	return folders;
}

/**
 * Lists the most recent pull requests of the repositories with the GitHub CLI, and
 * indexes them by the ClickUp tasks that their titles, branches or descriptions name.
 */
export async function fetchPullRequestsByTask(ghPath: string, repositories: readonly string[], token: vscode.CancellationToken): Promise<PullRequestsByTask> {
	const byTask = new Map<string, PullRequest[]>();
	const results = await Promise.all(repositories.map(async repository => ({ repository, pulls: await listPullRequests(ghPath, repository, token) })));
	for (const { repository, pulls } of results) {
		for (const pull of pulls) {
			const taskIds = findTaskIds(`${pull.title}\n${pull.headRefName ?? ''}\n${pull.body ?? ''}`);
			if (!taskIds.length) {
				continue;
			}
			const pullRequest: PullRequest = {
				repository,
				number: pull.number,
				title: pull.title,
				url: pull.url,
				state: pull.state === 'MERGED' ? 'merged' : pull.state === 'CLOSED' ? 'closed' : pull.isDraft ? 'draft' : 'open',
			};
			for (const taskId of taskIds) {
				const pullRequests = byTask.get(taskId) ?? [];
				pullRequests.push(pullRequest);
				byTask.set(taskId, pullRequests);
			}
		}
	}
	return byTask;
}

async function listPullRequests(ghPath: string, repository: string, token: vscode.CancellationToken): Promise<GhPullRequest[]> {
	const args = ['pr', 'list', '--repo', repository, '--state', 'all', '--limit', String(maxPullRequests), '--json', 'number,title,body,url,state,isDraft,headRefName'];
	const stdout = await runGh(ghPath, args, token);
	return JSON.parse(stdout) as GhPullRequest[];
}

function runGh(ghPath: string, args: readonly string[], token: vscode.CancellationToken): Promise<string> {
	const controller = new AbortController();
	const cancellation = token.onCancellationRequested(() => controller.abort());
	return new Promise<string>((resolve, reject) => {
		cp.execFile(ghPath, args, { signal: controller.signal, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } }, (error, stdout, stderr) => {
			cancellation.dispose();
			if (!error) {
				resolve(stdout);
				return;
			}
			const message = stderr.trim() || error.message;
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				reject(new GhError(message, 'missing'));
			} else if (error.code === 4 || /gh auth login/.test(stderr)) {
				reject(new GhError(message, 'signedOut'));
			} else {
				reject(new GhError(message, 'failed'));
			}
		});
	});
}
