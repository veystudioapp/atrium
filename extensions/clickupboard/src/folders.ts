/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import * as vscode from 'vscode';
import { getWorkspaceRepositoryFolders, type PullRequest } from './github';

/** The workspace state of the repositories that runs work on, by list ID. */
const foldersStateKey = 'clickupboard.workflow.folders';

/** A folder to work in, or, without `uri`, the item that browses for one. */
interface FolderItem extends vscode.QuickPickItem {
	readonly uri?: vscode.Uri;
}

/**
 * Returns the git repository that a task's run works on: the `clickupboard.workflow.folder`
 * setting, else the repository of the task's pull requests, else the one last chosen for the list,
 * else the workspace's only folder, else the one that the user chooses (and that is remembered).
 */
export async function resolveRepository(memento: vscode.Memento, listId: string, pullRequests: readonly PullRequest[]): Promise<vscode.Uri | undefined> {
	const configured = vscode.workspace.getConfiguration('clickupboard').get<string>('workflow.folder', '').trim();
	if (configured) {
		const base = vscode.workspace.workspaceFolders?.[0]?.uri;
		return path.isAbsolute(configured) || !base ? vscode.Uri.file(configured) : vscode.Uri.joinPath(base, configured);
	}
	if (pullRequests.length) {
		const folders = await getWorkspaceRepositoryFolders();
		for (const pullRequest of pullRequests) {
			const folder = folders.get(pullRequest.repository);
			if (folder) {
				return folder;
			}
		}
	}
	const remembered = memento.get<Record<string, string>>(foldersStateKey, {})[listId];
	if (remembered) {
		return vscode.Uri.parse(remembered, true);
	}
	const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
	if (workspaceFolders.length === 1) {
		return workspaceFolders[0].uri;
	}
	return chooseRepository(memento, listId);
}

/** Asks for the git repository that the runs of the list's tasks work on, and remembers it. */
export async function chooseRepository(memento: vscode.Memento, listId: string): Promise<vscode.Uri | undefined> {
	const browse: FolderItem = { label: vscode.l10n.t('Browse…') };
	const folderItems = (vscode.workspace.workspaceFolders ?? []).map((folder): FolderItem => ({ label: folder.name, description: folder.uri.fsPath, uri: folder.uri }));
	const picked = folderItems.length
		? await vscode.window.showQuickPick([...folderItems, browse], { title: vscode.l10n.t('Repository of the Tasks'), placeHolder: vscode.l10n.t('Choose the git repository that the tasks of this list change') })
		: browse;
	if (!picked) {
		return undefined;
	}
	const folder = picked.uri ?? (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: vscode.l10n.t('Choose Repository') }))?.[0];
	if (folder) {
		const folders = memento.get<Record<string, string>>(foldersStateKey, {});
		await memento.update(foldersStateKey, { ...folders, [listId]: folder.toString() });
	}
	return folder;
}
