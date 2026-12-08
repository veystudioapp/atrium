/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { isEqualOrParent } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IProjectsService } from '../../../services/projects/common/projects.js';
import { ISCMRepository, ISCMViewService } from '../../scm/common/scm.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkingCopyBackupService } from '../../../services/workingCopy/common/workingCopyBackup.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { EditorWorkingSetSwitcher } from '../../workspaces/browser/editorWorkingSetSwitcher.js';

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
