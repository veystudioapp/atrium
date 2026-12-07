/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { isEqualOrParent } from '../../../../base/common/resources.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IProjectsService } from '../../../services/projects/common/projects.js';
import { ISCMRepository, ISCMViewService } from '../../scm/common/scm.js';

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
