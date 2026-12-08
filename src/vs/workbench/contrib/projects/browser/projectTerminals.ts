/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, runOnChange } from '../../../../base/common/observable.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IProjectsService } from '../../../services/projects/common/projects.js';
import { ITerminalGroupService, ITerminalInstance, ITerminalService } from '../../terminal/browser/terminal.js';

const PARKED_TERMINALS_STORAGE_KEY = 'projects.parkedTerminals';

/** The panel terminals of a project that is not the active one: they keep running, out of sight. */
interface IParkedTerminals {
	/** The terminals of each of its groups, in the order of their splits. */
	readonly groups: readonly (readonly ITerminalInstance[])[];
	/** The terminal that was active when the project was left. */
	readonly active: ITerminalInstance | undefined;
}

/** Parked terminals as stored, by the ids of their persistent processes, so that a reload can park them again. */
interface IStoredParkedTerminals {
	readonly groups: number[][];
	readonly active?: number;
}

/** What a terminal's launch config said before it was parked, to put back when it is shown again. */
interface ILaunchFlags {
	readonly forcePersist: boolean | undefined;
	readonly hideFromUser: boolean | undefined;
}

function persistentIdOf(instance: ITerminalInstance): number | undefined {
	return instance.persistentProcessId ?? instance.shellLaunchConfig.attachPersistentProcess?.id;
}

/**
 * Gives every project its own panel terminals: the Terminal panel shows the terminals of the active project, and
 * switching projects moves the ones of the project being left to the background, where they keep running, and brings
 * back the ones of the project being entered, with their splits. A terminal belongs to the project that was active
 * when it showed up in the panel. Terminals in editors are left alone, as they come and go with the project's editors.
 */
class ProjectTerminalsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.projectTerminals';

	/** The project whose terminals the panel shows, by the string of its folder. */
	private shownProject: string | undefined;

	private readonly parked = new Map<string, IParkedTerminals>();
	private readonly flagsBeforeParking = new Map<ITerminalInstance, ILaunchFlags>();
	private readonly sequencer = new Sequencer();

	constructor(
		@IProjectsService private readonly projectsService: IProjectsService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@ITerminalGroupService private readonly terminalGroupService: ITerminalGroupService,
		@IStorageService private readonly storageService: IStorageService,
	) {
		super();

		this.start();
	}

	private async start(): Promise<void> {
		// Wait for the terminals of the last session to come back, the parked ones among them
		await this.terminalService.whenConnected;
		if (this._store.isDisposed) {
			return;
		}

		this.shownProject = this.projectsService.activeProject.get()?.uri.toString();
		this.reviveParkedTerminals();

		this._register(runOnChange(this.projectsService.activeProject, project => {
			const key = project?.uri.toString();
			this.sequencer.queue(() => this.showProject(key));
		}));
		this._register(autorun(reader => {
			const projects = new Set(this.projectsService.projects.read(reader).map(project => project.uri.toString()));
			this.sequencer.queue(() => this.bringBackTerminalsOfRemovedProjects(projects));
		}));
		this._register(this.terminalService.onDidDisposeInstance(instance => this.flagsBeforeParking.delete(instance)));
		this._register(this.storageService.onWillSaveState(() => this.save()));
	}

	/** Parks again the terminals that were parked when the window was last closed or reloaded. */
	private reviveParkedTerminals(): void {
		let stored: Record<string, IStoredParkedTerminals>;
		try {
			stored = JSON.parse(this.storageService.get(PARKED_TERMINALS_STORAGE_KEY, StorageScope.WORKSPACE, '{}'));
		} catch {
			return;
		}

		// Revived parked terminals are background terminals, those not in the panel
		const visible = new Set(this.terminalGroupService.instances);
		const background = new Map<number, ITerminalInstance>();
		for (const instance of this.terminalService.instances) {
			const id = persistentIdOf(instance);
			if (!visible.has(instance) && !instance.isDisposed && id !== undefined) {
				background.set(id, instance);
			}
		}

		for (const [project, storedTerminals] of Object.entries(stored)) {
			if (project === this.shownProject) {
				continue;
			}
			const groups = storedTerminals.groups
				.map(ids => ids.map(id => background.get(id)).filter((instance): instance is ITerminalInstance => !!instance))
				.filter(group => group.length > 0);
			if (groups.length === 0) {
				continue;
			}
			for (const instance of groups.flat()) {
				// Revived background terminals are hidden and persisted by force, which they were not before parking
				this.flagsBeforeParking.set(instance, { forcePersist: undefined, hideFromUser: undefined });
			}
			const active = storedTerminals.active !== undefined ? background.get(storedTerminals.active) : undefined;
			this.parked.set(project, { groups, active });
		}
	}

	private async showProject(project: string | undefined): Promise<void> {
		const previous = this.shownProject;
		if (project === previous) {
			return;
		}
		this.shownProject = project;

		// Without a project, show all terminals
		if (project === undefined) {
			for (const key of [...this.parked.keys()]) {
				await this.bringBack(key);
			}
			this.save();
			return;
		}

		const leavingGroups = previous !== undefined ? this.terminalGroupService.groups.map(group => [...group.terminalInstances]) : [];
		const leavingActive = this.terminalGroupService.activeInstance;

		// Bring the terminals of the entered project back before parking the others, so that the panel does not run
		// out of terminals in between and close
		const entered = await this.bringBack(project);

		if (previous !== undefined && leavingGroups.length > 0) {
			this.parked.set(previous, { groups: leavingGroups, active: leavingActive });
			for (const instance of leavingGroups.flat()) {
				this.park(instance);
			}
		}

		if (entered?.active && !entered.active.isDisposed) {
			this.terminalService.setActiveInstance(entered.active);
		}
		this.save();
	}

	/** Shows the parked terminals of a project in the panel again, in their groups, and returns them. */
	private async bringBack(project: string): Promise<IParkedTerminals | undefined> {
		const parked = this.parked.get(project);
		if (!parked) {
			return undefined;
		}
		this.parked.delete(project);

		for (const group of parked.groups) {
			const instances = group.filter(instance => !instance.isDisposed);
			for (const instance of instances) {
				await this.terminalService.showBackgroundTerminal(instance, true);
				const flags = this.flagsBeforeParking.get(instance);
				this.flagsBeforeParking.delete(instance);
				instance.shellLaunchConfig.forcePersist = flags?.forcePersist;
				instance.shellLaunchConfig.hideFromUser = flags?.hideFromUser;
			}
			if (instances.length > 1) {
				this.terminalGroupService.joinInstances(instances);
			}
		}
		return parked;
	}

	private park(instance: ITerminalInstance): void {
		if (instance.isDisposed) {
			return;
		}
		this.flagsBeforeParking.set(instance, { forcePersist: instance.shellLaunchConfig.forcePersist, hideFromUser: instance.shellLaunchConfig.hideFromUser });
		// Background terminals survive a reload only when persisted by force
		instance.shellLaunchConfig.forcePersist = true;
		this.terminalService.moveToBackground(instance);
	}

	/** Shows the parked terminals of projects that were removed from the window with those of the active project, rather than keeping them out of reach. */
	private async bringBackTerminalsOfRemovedProjects(projects: ReadonlySet<string>): Promise<void> {
		const removed = [...this.parked.keys()].filter(project => !projects.has(project));
		for (const project of removed) {
			await this.bringBack(project);
		}
		if (removed.length > 0) {
			this.save();
		}
	}

	private save(): void {
		const stored: Record<string, IStoredParkedTerminals> = {};
		for (const [project, parked] of this.parked) {
			const groups = parked.groups
				.map(group => group.filter(instance => !instance.isDisposed).map(persistentIdOf).filter((id): id is number => id !== undefined))
				.filter(group => group.length > 0);
			if (groups.length > 0) {
				const active = parked.active && !parked.active.isDisposed ? persistentIdOf(parked.active) : undefined;
				stored[project] = active !== undefined ? { groups, active } : { groups };
			}
		}

		if (Object.keys(stored).length > 0) {
			this.storageService.store(PARKED_TERMINALS_STORAGE_KEY, JSON.stringify(stored), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this.storageService.remove(PARKED_TERMINALS_STORAGE_KEY, StorageScope.WORKSPACE);
		}
	}
}

registerWorkbenchContribution2(ProjectTerminalsContribution.ID, ProjectTerminalsContribution, WorkbenchPhase.AfterRestored);
