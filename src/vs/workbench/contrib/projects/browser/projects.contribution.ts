/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { ChatEditorInput } from '../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { IFilesConfiguration } from '../../files/common/files.js';
import { autorun } from '../../../../base/common/observable.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { isEqualOrParent } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IProjectActivity, IProjectsService, ProjectActivityKind } from '../../../services/projects/common/projects.js';
import { AgentSessionStatus } from '../../chat/browser/agentSessions/agentSessionsModel.js';
import { getAgentSessionWorktree, getAgentSessionWorktreeFolder } from '../../chat/browser/agentSessions/agentSessionsFilter.js';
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
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		this._register(autorun(reader => {
			this.projectsService.activeProject.read(reader);
			this.projectsService.activeLocation.read(reader);
			this.showActiveProjectRepositories();
			this.openActiveLocationRepository();
		}));
		this._register(this.scmViewService.onDidChangeRepositories(() => this.showActiveProjectRepositories()));
	}

	private showActiveProjectRepositories(): void {
		const location = this.projectsService.activeLocation.get();
		if (!location) {
			return;
		}

		const isOfActiveProject = (repository: ISCMRepository) => {
			const rootUri = repository.provider.rootUri;
			return !!rootUri && (isEqualOrParent(rootUri, location) || isEqualOrParent(location, rootUri));
		};
		this.scmViewService.visibleRepositories = this.scmViewService.repositories.filter(isOfActiveProject);
	}

	/**
	 * Has Git open the repository of where the active project shows when that is outside the project's folder, such as the
	 * worktree of the selected chat, which Git does not find in the workspace's folders. Git answers with the repository it
	 * has open already, if any. Hidden again, not closed, as the project goes back to its folder.
	 */
	private openActiveLocationRepository(): void {
		const project = this.projectsService.activeProject.get();
		const location = this.projectsService.activeLocation.get();
		if (!project || !location || location.scheme !== Schemas.file || isEqualOrParent(location, project.uri)) {
			return;
		}
		this.commandService.executeCommand('git.openRepository', location.fsPath).catch(error => {
			this.logService.warn(`[projects] Could not open the repository of ${location.toString()} in Source Control`, error);
		});
	}
}

registerWorkbenchContribution2(ProjectSourceControlContribution.ID, ProjectSourceControlContribution, WorkbenchPhase.AfterRestored);

/**
 * Has the views of a project show the worktree that the chat the user selected works in: as a chat editor becomes active,
 * its project shows at the chat's worktree, and every other project at its own folder; a chat that works in its project's
 * folder brings the project back there. Another editor, such as a file of the worktree, leaves the projects where they show.
 * While a project shows outside the workspace's folders, its location is watched for file changes, as the Explorer shows them.
 */
class ProjectWorktreeLocationContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.projectWorktreeLocation';

	private readonly locationWatcher = this._register(new MutableDisposable());

	constructor(
		@IProjectsService private readonly projectsService: IProjectsService,
		@IEditorService private readonly editorService: IEditorService,
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IFileService private readonly fileService: IFileService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkspaceTrustEnablementService private readonly workspaceTrustEnablementService: IWorkspaceTrustEnablementService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
	) {
		super();

		this._register(this.editorService.onDidActiveEditorChange(() => this.followSelectedChat()));
		// A chat's worktree becomes known once its first request made it
		this._register(this.agentSessionsService.model.onDidChangeSessions(() => this.followSelectedChat()));
		this.followSelectedChat();

		this._register(autorun(reader => {
			const project = this.projectsService.activeProject.read(reader);
			const location = this.projectsService.activeLocation.read(reader);
			this.locationWatcher.value = project && location ? this.watchOutsideWorkspace(project.uri, location) : undefined;
			if (project && location) {
				this.inheritTrust(project.uri, location).catch(onUnexpectedError);
			}
		}));
	}

	/**
	 * Trusts `location`, a worktree of the project of `project` outside the workspace's folders, where that project is trusted:
	 * its files then open without asking, as for a worktree the window's folder moves to.
	 */
	private async inheritTrust(project: URI, location: URI): Promise<void> {
		if (this.workspaceContextService.getWorkspaceFolder(location) || !this.workspaceTrustEnablementService.isWorkspaceTrustEnabled()) {
			return;
		}
		if ((await this.workspaceTrustManagementService.getUriTrustInfo(location)).trusted) {
			return;
		}
		if ((await this.workspaceTrustManagementService.getUriTrustInfo(project)).trusted) {
			await this.workspaceTrustManagementService.setUrisTrust([location], true);
		}
	}

	private followSelectedChat(): void {
		const editor = this.editorService.activeEditor;
		if (!(editor instanceof ChatEditorInput)) {
			return;
		}
		const target = editor.sessionResource && this.getWorktreeLocation(editor.sessionResource);
		const extUri = this.uriIdentityService.extUri;
		for (const project of this.projectsService.projects.get()) {
			this.projectsService.setProjectLocation(project.uri, target && extUri.isEqual(target.project, project.uri) ? target.location : undefined);
		}
	}

	/** The project the chat of `resource` works in a worktree of, and where that project is in the worktree. */
	private getWorktreeLocation(resource: URI): { readonly project: URI; readonly location: URI } | undefined {
		const session = this.agentSessionsService.getSession(resource);
		const extUri = this.uriIdentityService.extUri;
		const worktree = session && !session.isArchived() ? getAgentSessionWorktree(session, extUri) : undefined;
		if (!worktree) {
			return undefined;
		}
		// The project of the worktree's repository: the active one where several are folders of that repository
		const candidates = this.projectsService.projects.get().filter(project => extUri.isEqualOrParent(project.uri, worktree.repository));
		const activeProject = this.projectsService.activeProject.get();
		const project = candidates.find(candidate => extUri.isEqual(candidate.uri, activeProject?.uri)) ?? candidates[0];
		if (!project) {
			return undefined;
		}
		// A project that is a folder inside its repository is the same folder inside the worktree
		const relative = extUri.relativePath(worktree.repository, project.uri);
		return { project: project.uri, location: relative ? extUri.joinPath(worktree.folder, relative) : worktree.folder };
	}

	/** Watches `location` for the Explorer while it is outside the workspace's folders, with the watcher excludes of `project`. */
	private watchOutsideWorkspace(project: URI, location: URI): IDisposable | undefined {
		if (this.workspaceContextService.getWorkspaceFolder(location)) {
			return undefined;
		}
		const watcherExclude = this.configurationService.getValue<IFilesConfiguration>({ resource: project }).files?.watcherExclude ?? {};
		const excludes = Object.keys(watcherExclude).filter(key => key && watcherExclude[key] === true);
		return this.fileService.watch(location, { recursive: true, excludes });
	}
}

registerWorkbenchContribution2(ProjectWorktreeLocationContribution.ID, ProjectWorktreeLocationContribution, WorkbenchPhase.AfterRestored);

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
