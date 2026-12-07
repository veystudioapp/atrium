/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { UriComponents } from '../../../base/common/uri.js';
import { IExtHostContext, extHostNamedCustomer } from '../../services/extensions/common/extHostCustomers.js';
import { DebugConfigurationProviderTriggerKind } from '../common/debugStubTypes.js';
import { DebugSessionUUID, IDataBreakpointDto, IDebugConfiguration, IFunctionBreakpointDto, ISourceMultiBreakpointDto, IStartDebuggingOptions, MainContext, MainThreadDebugServiceShape } from '../common/extHost.protocol.js';

/**
 * No-op stub: the debug feature has been removed. Kept registered so that
 * extension host calls resolve instead of hanging. Debug sessions can never
 * be started, so no debug adapter is ever created.
 */
@extHostNamedCustomer(MainContext.MainThreadDebugService)
export class MainThreadDebugService implements MainThreadDebugServiceShape {

	constructor(_extHostContext: IExtHostContext) { }

	dispose(): void { }

	$registerDebugTypes(_debugTypes: string[]): void { }

	$sessionCached(_sessionID: string): void { }

	$acceptDAMessage(_handle: number, _message: DebugProtocol.ProtocolMessage): void { }

	$acceptDAError(_handle: number, _name: string, _message: string, _stack: string | undefined): void { }

	$acceptDAExit(_handle: number, _code: number | undefined, _signal: string | undefined): void { }

	async $registerDebugConfigurationProvider(_type: string, _triggerKind: DebugConfigurationProviderTriggerKind, _hasProvideMethod: boolean, _hasResolveMethod: boolean, _hasResolve2Method: boolean, _handle: number): Promise<void> { }

	async $registerDebugAdapterDescriptorFactory(_type: string, _handle: number): Promise<void> { }

	$unregisterDebugConfigurationProvider(_handle: number): void { }

	$unregisterDebugAdapterDescriptorFactory(_handle: number): void { }

	async $startDebugging(_folder: UriComponents | undefined, _nameOrConfig: string | IDebugConfiguration, _options: IStartDebuggingOptions): Promise<boolean> {
		return false;
	}

	async $stopDebugging(_sessionId: DebugSessionUUID | undefined): Promise<void> { }

	$setDebugSessionName(_id: DebugSessionUUID, _name: string): void { }

	async $customDebugAdapterRequest(_id: DebugSessionUUID, _command: string, _args: unknown): Promise<undefined> {
		return undefined;
	}

	async $getDebugProtocolBreakpoint(_id: DebugSessionUUID, _breakpoinId: string): Promise<DebugProtocol.Breakpoint | undefined> {
		return undefined;
	}

	$appendDebugConsole(_value: string): void { }

	async $registerBreakpoints(_breakpoints: Array<ISourceMultiBreakpointDto | IFunctionBreakpointDto | IDataBreakpointDto>): Promise<void> { }

	async $unregisterBreakpoints(_breakpointIds: string[], _functionBreakpointIds: string[], _dataBreakpointIds: string[]): Promise<void> { }

	$registerDebugVisualizer(_extensionId: string, _id: string): void { }

	$unregisterDebugVisualizer(_extensionId: string, _id: string): void { }

	$registerDebugVisualizerTree(_treeId: string, _canEdit: boolean): void { }

	$unregisterDebugVisualizerTree(_treeId: string): void { }
}
