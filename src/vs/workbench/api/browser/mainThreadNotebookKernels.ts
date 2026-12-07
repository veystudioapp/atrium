/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { UriComponents } from '../../../base/common/uri.js';
import { extHostNamedCustomer, IExtHostContext } from '../../services/extensions/common/extHostCustomers.js';
import { SerializableObjectWithBuffers } from '../../services/extensions/common/proxyIdentifier.js';
import { ICellExecuteUpdateDto, ICellExecutionCompleteDto, INotebookKernelDto2, MainContext, MainThreadNotebookKernelsShape, VariablesResult } from '../common/extHost.protocol.js';

/**
 * No-op stub: the notebook feature has been removed. Kept registered so that
 * extension host calls resolve instead of hanging.
 */
@extHostNamedCustomer(MainContext.MainThreadNotebookKernels)
export class MainThreadNotebookKernels implements MainThreadNotebookKernelsShape {

	constructor(_extHostContext: IExtHostContext) { }

	dispose(): void { }

	async $postMessage(_handle: number, _editorId: string | undefined, _message: unknown): Promise<boolean> {
		return false;
	}

	async $addKernel(_handle: number, _data: INotebookKernelDto2): Promise<void> { }

	$updateKernel(_handle: number, _data: Partial<INotebookKernelDto2>): void { }

	$removeKernel(_handle: number): void { }

	$updateNotebookPriority(_handle: number, _uri: UriComponents, _value: number | undefined): void { }

	$createExecution(_handle: number, _controllerId: string, _uri: UriComponents, _cellHandle: number): void { }

	$updateExecution(_handle: number, _data: SerializableObjectWithBuffers<ICellExecuteUpdateDto[]>): void { }

	$completeExecution(_handle: number, _data: SerializableObjectWithBuffers<ICellExecutionCompleteDto>): void { }

	$createNotebookExecution(_handle: number, _controllerId: string, _uri: UriComponents): void { }

	$beginNotebookExecution(_handle: number): void { }

	$completeNotebookExecution(_handle: number): void { }

	async $addKernelDetectionTask(_handle: number, _notebookType: string): Promise<void> { }

	$removeKernelDetectionTask(_handle: number): void { }

	async $addKernelSourceActionProvider(_handle: number, _eventHandle: number, _notebookType: string): Promise<void> { }

	$removeKernelSourceActionProvider(_handle: number, _eventHandle: number): void { }

	$emitNotebookKernelSourceActionsChangeEvent(_eventHandle: number): void { }

	$receiveVariable(_requestId: string, _variable: VariablesResult): void { }

	$variablesUpdated(_notebookUri: UriComponents): void { }
}
