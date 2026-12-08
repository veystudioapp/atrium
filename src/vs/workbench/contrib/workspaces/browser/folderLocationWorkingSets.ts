/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceFolderLocationService } from '../../../../platform/workspace/common/folderLocations.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkingCopyBackupService } from '../../../services/workingCopy/common/workingCopyBackup.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { EditorWorkingSetSwitcher } from './editorWorkingSetSwitcher.js';

export const FOLDER_LOCATION_WORKING_SETS_STORAGE_KEY = 'folderLocation.workingSets';
export const FOLDER_LOCATION_MAX_WORKING_SETS = 20;

/** Marks the working sets owned by this contribution, so that unreferenced ones can be told apart from others. */
export const FOLDER_LOCATION_WORKING_SET_NAME_PREFIX = 'folderLocation:';

/**
 * Keeps one working set of open editors per location of the workspace folder:
 * when the folder switches location, the editors of the location being left are
 * saved and the ones of the location being entered are restored. A location that
 * is visited for the first time starts with no editors.
 */
export class FolderLocationWorkingSetsContribution extends EditorWorkingSetSwitcher implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.folderLocationWorkingSets';

	constructor(
		@IWorkspaceFolderLocationService private readonly folderLocationService: IWorkspaceFolderLocationService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IStorageService storageService: IStorageService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@ILogService logService: ILogService,
		@IWorkingCopyBackupService workingCopyBackupService: IWorkingCopyBackupService,
		@IWorkingCopyService workingCopyService: IWorkingCopyService,
		@IEditorService editorService: IEditorService
	) {
		super({
			storageKey: FOLDER_LOCATION_WORKING_SETS_STORAGE_KEY,
			namePrefix: FOLDER_LOCATION_WORKING_SET_NAME_PREFIX,
			maxWorkingSets: FOLDER_LOCATION_MAX_WORKING_SETS,
			logLabel: 'folderLocation',
		}, editorGroupsService, storageService, uriIdentityService, logService, workingCopyBackupService, workingCopyService, editorService);

		this._register(this.folderLocationService.onDidChangeLocation(() => this.reconcile()));
		this.start();
	}

	/** The folder whose location is tracked: only the folder of a workspace that supports locations. */
	protected getCurrentResource(): URI | undefined {
		const folder = this.contextService.getWorkspace().folders.at(0);
		return folder && this.folderLocationService.canSetLocation(folder) ? folder.uri : undefined;
	}
}
