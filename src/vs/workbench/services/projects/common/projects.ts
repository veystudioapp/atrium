/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';

export const IProjectsService = createDecorator<IProjectsService>('projectsService');

/**
 * The projects of a window: each folder of its workspace is a project, and one of them is active. Views that show one
 * project at a time, such as the Explorer and Source Control, show the active project, and new terminals start in it.
 */
export interface IProjectsService {
	readonly _serviceBrand: undefined;

	/** The projects of the window, in the order of the folders of its workspace. */
	readonly projects: IObservable<readonly IWorkspaceFolder[]>;

	/** The active project, or `undefined` when the window has no folder. */
	readonly activeProject: IObservable<IWorkspaceFolder | undefined>;

	/** Makes the project of the given folder the active one. Does nothing for a folder that is no project of the window. */
	setActiveProject(folder: URI): void;
}
