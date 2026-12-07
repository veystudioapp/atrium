/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ErrorNoTelemetry } from '../../../base/common/errors.js';
import { extHostNamedCustomer, IExtHostContext } from '../../services/extensions/common/extHostCustomers.js';
import { MainContext, MainThreadTaskShape } from '../common/extHost.protocol.js';
import { ITaskDTO, ITaskExecutionDTO, ITaskFilterDTO, ITaskHandleDTO, ITaskSystemInfoDTO } from '../common/shared/tasks.js';
import { TASKS_NOT_SUPPORTED_MESSAGE } from '../common/tasksStubTypes.js';

function notSupported(): Promise<never> {
	return Promise.reject(new ErrorNoTelemetry(TASKS_NOT_SUPPORTED_MESSAGE));
}

/**
 * No-op stub: the tasks feature has been removed. Kept registered so that
 * extension host calls settle instead of hanging. Task providers are accepted
 * but never queried, no tasks are ever reported and executing a task rejects.
 */
@extHostNamedCustomer(MainContext.MainThreadTask)
export class MainThreadTask implements MainThreadTaskShape {

	constructor(_extHostContext: IExtHostContext) { }

	dispose(): void { }

	$createTaskId(_task: ITaskDTO): Promise<string> {
		return notSupported();
	}

	async $registerTaskProvider(_handle: number, _type: string): Promise<void> { }

	async $unregisterTaskProvider(_handle: number): Promise<void> { }

	async $fetchTasks(_filter?: ITaskFilterDTO): Promise<ITaskDTO[]> {
		return [];
	}

	$getTaskExecution(_value: ITaskHandleDTO | ITaskDTO): Promise<ITaskExecutionDTO> {
		return notSupported();
	}

	$executeTask(_value: ITaskHandleDTO | ITaskDTO): Promise<ITaskExecutionDTO> {
		return notSupported();
	}

	$terminateTask(_id: string): Promise<void> {
		return notSupported();
	}

	$registerTaskSystem(_key: string, _info: ITaskSystemInfoDTO): void { }

	$customExecutionComplete(_id: string, _result?: number): Promise<void> {
		return notSupported();
	}

	async $registerSupportedExecutions(_custom?: boolean, _shell?: boolean, _process?: boolean): Promise<void> { }
}
