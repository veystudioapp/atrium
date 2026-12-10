/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';

export const IProjectsService = createDecorator<IProjectsService>('projectsService');

/** What the chats of a project are doing, the most pressing first: one waits on the user, one is running, or one finished and was not read yet. */
export const enum ProjectActivityKind {
	NeedsInput = 'needsInput',
	Running = 'running',
	Unread = 'unread',
}

/** The badge a project's avatar carries: what its chats are doing, and how many of them. */
export interface IProjectActivity {
	readonly kind: ProjectActivityKind;
	readonly count: number;
	/** How many of its chats finished and were not read yet, whatever the kind; they show next to a running ring too. */
	readonly unread: number;
}

/**
 * The projects of a window: each folder of its workspace is a project, and one of them is active. Views that show one
 * project at a time, such as the Explorer and Source Control, show the active project, the Terminal panel shows the
 * terminals of the active project, and new terminals start in it.
 */
export interface IProjectsService {
	readonly _serviceBrand: undefined;

	/** The projects of the window, in the order of the folders of its workspace. */
	readonly projects: IObservable<readonly IWorkspaceFolder[]>;

	/** The active project, or `undefined` when the window has no folder. */
	readonly activeProject: IObservable<IWorkspaceFolder | undefined>;

	/** Makes the project of the given folder the active one. Does nothing for a folder that is no project of the window. */
	setActiveProject(folder: URI): void;

	/**
	 * Where the views of the active project show it: the worktree of the project that the chat the user selected works in,
	 * else the project's own folder. `undefined` when the window has no folder.
	 */
	readonly activeLocation: IObservable<URI | undefined>;

	/**
	 * Has the views show the project of `project` at `location`, such as a worktree of its repository, or at its own folder
	 * when `location` is `undefined`. Not remembered across reloads. Does nothing for a folder that is no project of the window.
	 */
	setProjectLocation(project: URI, location: URI | undefined): void;

	/** What the chats of each project are doing, by the string of the project's folder; a project without any is absent. */
	readonly activities: IObservable<ReadonlyMap<string, IProjectActivity>>;

	/** Replaces what the chats of the projects are doing, as reported by the chat sessions. */
	setActivities(activities: ReadonlyMap<string, IProjectActivity>): void;
}
