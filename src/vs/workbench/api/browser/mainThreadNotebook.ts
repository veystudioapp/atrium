/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MainContext, MainThreadNotebookShape } from '../common/extHost.protocol.js';
import { INotebookContributionData, NotebookExtensionDescription, TransientOptions } from '../common/notebookStubTypes.js';
import { extHostNamedCustomer, IExtHostContext } from '../../services/extensions/common/extHostCustomers.js';

/**
 * No-op stub: the notebook feature has been removed. Kept registered so that
 * extension host calls resolve instead of hanging.
 */
@extHostNamedCustomer(MainContext.MainThreadNotebook)
export class MainThreadNotebooks implements MainThreadNotebookShape {

	constructor(_extHostContext: IExtHostContext) { }

	dispose(): void { }

	$registerNotebookSerializer(_handle: number, _extension: NotebookExtensionDescription, _viewType: string, _options: TransientOptions, _registration: INotebookContributionData | undefined): void { }

	$unregisterNotebookSerializer(_handle: number): void { }

	async $registerNotebookCellStatusBarItemProvider(_handle: number, _eventHandle: number | undefined, _viewType: string): Promise<void> { }

	async $unregisterNotebookCellStatusBarItemProvider(_handle: number, _eventHandle: number | undefined): Promise<void> { }

	$emitCellStatusBarEvent(_eventHandle: number): void { }
}
