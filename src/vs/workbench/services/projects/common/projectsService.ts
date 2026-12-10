/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { derived, IObservable, observableValue } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { IProjectActivity, IProjectsService } from './projects.js';

const ACTIVE_PROJECT_STORAGE_KEY = 'workbench.projects.activeProject';

export class ProjectsService extends Disposable implements IProjectsService {

	declare readonly _serviceBrand: undefined;

	private readonly _projects = observableValue<readonly IWorkspaceFolder[]>(this, []);
	readonly projects: IObservable<readonly IWorkspaceFolder[]> = this._projects;

	/** The folder of the project the user made active last, which may no longer be a project of the window. */
	private readonly _activeFolder = observableValue<URI | undefined>(this, undefined);

	readonly activeProject: IObservable<IWorkspaceFolder | undefined> = derived(this, reader => {
		const projects = this._projects.read(reader);
		const activeFolder = this._activeFolder.read(reader);
		return projects.find(project => isEqual(project.uri, activeFolder)) ?? projects[0];
	});

	/** Where the views show each project that is not at its own folder, by the string of the project's folder. */
	private readonly _locations = observableValue<ReadonlyMap<string, URI>>(this, new Map());

	readonly activeLocation: IObservable<URI | undefined> = derived(this, reader => {
		const project = this.activeProject.read(reader);
		return project && (this._locations.read(reader).get(project.uri.toString()) ?? project.uri);
	});

	private readonly _activities = observableValue<ReadonlyMap<string, IProjectActivity>>(this, new Map());
	readonly activities: IObservable<ReadonlyMap<string, IProjectActivity>> = this._activities;

	constructor(
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();

		const storedActiveFolder = this.storageService.get(ACTIVE_PROJECT_STORAGE_KEY, StorageScope.WORKSPACE);
		if (storedActiveFolder) {
			try {
				this._activeFolder.set(URI.parse(storedActiveFolder), undefined);
			} catch {
				// Ignore an unreadable stored folder: the first project is active then
			}
		}
		this._projects.set(this.contextService.getWorkspace().folders, undefined);

		this._register(this.contextService.onDidChangeWorkspaceFolders(e => {
			this._projects.set(this.contextService.getWorkspace().folders, undefined);

			// A project the user adds becomes the active one
			const added = e.added.at(-1);
			if (added) {
				this.setActiveProject(added.uri);
			}
		}));
	}

	setActiveProject(folder: URI): void {
		const project = this._projects.get().find(project => isEqual(project.uri, folder));
		if (!project) {
			return;
		}

		this._activeFolder.set(project.uri, undefined);
		this.storageService.store(ACTIVE_PROJECT_STORAGE_KEY, project.uri.toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	setProjectLocation(project: URI, location: URI | undefined): void {
		const folder = this._projects.get().find(candidate => isEqual(candidate.uri, project));
		if (!folder) {
			return;
		}
		const key = folder.uri.toString();
		const target = location && !isEqual(location, folder.uri) ? location : undefined;
		const current = this._locations.get();
		if (isEqual(current.get(key), target)) {
			return;
		}
		const locations = new Map(current);
		if (target) {
			locations.set(key, target);
		} else {
			locations.delete(key);
		}
		this._locations.set(locations, undefined);
	}

	setActivities(activities: ReadonlyMap<string, IProjectActivity>): void {
		const current = this._activities.get();
		const unchanged = current.size === activities.size && [...activities].every(([key, activity]) => {
			const previous = current.get(key);
			return previous?.kind === activity.kind && previous.count === activity.count && previous.unread === activity.unread;
		});
		if (!unchanged) {
			this._activities.set(activities, undefined);
		}
	}
}

registerSingleton(IProjectsService, ProjectsService, InstantiationType.Delayed);
