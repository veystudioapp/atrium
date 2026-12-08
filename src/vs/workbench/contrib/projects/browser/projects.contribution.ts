/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { isEqualOrParent } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IProjectActivity, IProjectsService, ProjectActivityKind } from '../../../services/projects/common/projects.js';
import { AgentSessionStatus } from '../../chat/browser/agentSessions/agentSessionsModel.js';
import { getAgentSessionWorktreeFolder } from '../../chat/browser/agentSessions/agentSessionsFilter.js';
import { IAgentSessionsService } from '../../chat/browser/agentSessions/agentSessionsService.js';
import { ISCMRepository, ISCMViewService } from '../../scm/common/scm.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkingCopyBackupService } from '../../../services/workingCopy/common/workingCopyBackup.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { EditorWorkingSetSwitcher } from '../../workspaces/browser/editorWorkingSetSwitcher.js';
import './projectTerminals.js';

/**
 * Shows the repositories of the active project in Source Control: those inside its folder, and the one its folder is
 * inside of.
 */
class ProjectSourceControlContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.projectSourceControl';

	constructor(
		@IProjectsService private readonly projectsService: IProjectsService,
		@ISCMViewService private readonly scmViewService: ISCMViewService,
	) {
		super();

		this._register(autorun(reader => {
			this.projectsService.activeProject.read(reader);
			this.showActiveProjectRepositories();
		}));
		this._register(this.scmViewService.onDidChangeRepositories(() => this.showActiveProjectRepositories()));
	}

	private showActiveProjectRepositories(): void {
		const activeProject = this.projectsService.activeProject.get();
		if (!activeProject) {
			return;
		}

		const isOfActiveProject = (repository: ISCMRepository) => {
			const rootUri = repository.provider.rootUri;
			return !!rootUri && (isEqualOrParent(rootUri, activeProject.uri) || isEqualOrParent(activeProject.uri, rootUri));
		};
		this.scmViewService.visibleRepositories = this.scmViewService.repositories.filter(isOfActiveProject);
	}
}

registerWorkbenchContribution2(ProjectSourceControlContribution.ID, ProjectSourceControlContribution, WorkbenchPhase.AfterRestored);

/**
 * Tells the projects what their chats are doing, for the badges of the projects bar: how many wait on the user, else
 * how many are running, and how many finished and were not read yet. A chat belongs to the project it works in, or to the one holding the repository of its worktree.
 */
class ProjectChatActivityContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.projectChatActivity';

	private readonly updateScheduler = this._register(new RunOnceScheduler(() => this.update(), 100));

	constructor(
		@IProjectsService private readonly projectsService: IProjectsService,
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
	) {
		super();

		this._register(this.agentSessionsService.model.onDidChangeSessions(() => this.updateScheduler.schedule()));
		this._register(autorun(reader => {
			this.projectsService.projects.read(reader);
			this.updateScheduler.schedule();
		}));
		this.update();
	}

	private update(): void {
		const extUri = this.uriIdentityService.extUri;
		const projects = this.projectsService.projects.get();
		const counts = new Map<string, { needsInput: number; running: number; unread: number }>();
		for (const session of this.agentSessionsService.model.sessions) {
			if (session.isArchived()) {
				continue;
			}
			const isActive = session.status === AgentSessionStatus.NeedsInput || session.status === AgentSessionStatus.InProgress;
			if (!isActive && session.isRead()) {
				continue;
			}
			const worktree = getAgentSessionWorktreeFolder(session);
			const project = worktree && projects.find(project => extUri.isEqualOrParent(worktree.folder, project.uri) || extUri.isEqualOrParent(worktree.repository, project.uri));
			if (!project) {
				continue;
			}
			const key = project.uri.toString();
			const count = counts.get(key) ?? { needsInput: 0, running: 0, unread: 0 };
			if (session.status === AgentSessionStatus.NeedsInput) {
				count.needsInput++;
			} else if (session.status === AgentSessionStatus.InProgress) {
				count.running++;
			} else {
				count.unread++;
			}
			counts.set(key, count);
		}

		const activities = new Map<string, IProjectActivity>();
		for (const [key, count] of counts) {
			activities.set(key, count.needsInput > 0
				? { kind: ProjectActivityKind.NeedsInput, count: count.needsInput, unread: count.unread }
				: count.running > 0
					? { kind: ProjectActivityKind.Running, count: count.running, unread: count.unread }
					: { kind: ProjectActivityKind.Unread, count: count.unread, unread: count.unread });
		}
		this.projectsService.setActivities(activities);
	}
}

registerWorkbenchContribution2(ProjectChatActivityContribution.ID, ProjectChatActivityContribution, WorkbenchPhase.AfterRestored);

/**
 * Gives every project its own editor tabs: switching projects saves the tabs of the project being left and restores the
 * ones of the project being entered. A project entered for the first time starts with no tabs.
 */
class ProjectWorkingSetsContribution extends EditorWorkingSetSwitcher implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.projectWorkingSets';

	constructor(
		@IProjectsService private readonly projectsService: IProjectsService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IStorageService storageService: IStorageService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@ILogService logService: ILogService,
		@IWorkingCopyBackupService workingCopyBackupService: IWorkingCopyBackupService,
		@IWorkingCopyService workingCopyService: IWorkingCopyService,
		@IEditorService editorService: IEditorService
	) {
		super({
			storageKey: 'projects.workingSets',
			namePrefix: 'project:',
			maxWorkingSets: 50,
			logLabel: 'projects',
		}, editorGroupsService, storageService, uriIdentityService, logService, workingCopyBackupService, workingCopyService, editorService);

		this.start();
		this._register(autorun(reader => {
			this.projectsService.activeProject.read(reader);
			this.reconcile();
		}));
	}

	protected getCurrentResource(): URI | undefined {
		return this.projectsService.activeProject.get()?.uri;
	}
}

registerWorkbenchContribution2(ProjectWorkingSetsContribution.ID, ProjectWorkingSetsContribution, WorkbenchPhase.AfterRestored);
