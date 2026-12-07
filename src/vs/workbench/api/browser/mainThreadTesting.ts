/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../base/common/buffer.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { UriComponents } from '../../../base/common/uri.js';
import { SerializableObjectWithBuffers } from '../../services/extensions/common/proxyIdentifier.js';
import { IExtHostContext, extHostNamedCustomer } from '../../services/extensions/common/extHostCustomers.js';
import { ILocationDto, ITestControllerPatch, MainContext, MainThreadTestingShape, TestRunUpdate } from '../common/extHost.protocol.js';
import { CoverageDetails, ExtensionRunTestsRequest, IFileCoverage, ITestItem, ITestMessage, ITestRunProfile, ITestRunTask, ResolvedTestRunRequest, TestControllerCapability, TestResultState, TestsDiffOp } from '../common/testingStubTypes.js';

/**
 * No-op stub: the testing feature has been removed. Kept registered so that
 * extension host calls resolve instead of hanging.
 */
@extHostNamedCustomer(MainContext.MainThreadTesting)
export class MainThreadTesting implements MainThreadTestingShape {

	constructor(_extHostContext: IExtHostContext) { }

	dispose(): void { }

	$registerTestController(_controllerId: string, _label: string, _capability: TestControllerCapability): void { }

	$updateController(_controllerId: string, _patch: ITestControllerPatch): void { }

	$unregisterTestController(_controllerId: string): void { }

	$subscribeToDiffs(): void { }

	$unsubscribeFromDiffs(): void { }

	$publishDiff(_controllerId: string, _diff: TestsDiffOp.Serialized[]): void { }

	async $getCoverageDetails(_resultId: string, _taskIndex: number, _uri: UriComponents, _token: CancellationToken): Promise<CoverageDetails.Serialized[]> {
		return [];
	}

	$publishTestRunProfile(_config: ITestRunProfile): void { }

	$updateTestRunConfig(_controllerId: string, _configId: number, _update: Partial<ITestRunProfile>): void { }

	$removeTestProfile(_controllerId: string, _configId: number): void { }

	$applyTestRunUpdates(_controllerId: string, _runId: string, _updates: SerializableObjectWithBuffers<TestRunUpdate[]>): void { }

	async $runTests(_req: ResolvedTestRunRequest, _token: CancellationToken): Promise<string> {
		return '';
	}

	$addTestsToRun(_controllerId: string, _runId: string, _tests: ITestItem.Serialized[]): void { }

	$updateTestStateInRun(_runId: string, _taskId: string, _testId: string, _state: TestResultState, _duration?: number): void { }

	$appendTestMessagesInRun(_runId: string, _taskId: string, _testId: string, _messages: ITestMessage.Serialized[]): void { }

	$appendOutputToRun(_runId: string, _taskId: string, _output: VSBuffer, _location?: ILocationDto, _testId?: string): void { }

	$appendCoverage(_runId: string, _taskId: string, _coverage: IFileCoverage.Serialized): void { }

	$startedTestRunTask(_runId: string, _task: ITestRunTask): void { }

	$finishedTestRunTask(_runId: string, _taskId: string): void { }

	$startedExtensionTestRun(_req: ExtensionRunTestsRequest): void { }

	$finishedExtensionTestRun(_runId: string): void { }

	$markTestRetired(_testIds: string[] | undefined): void { }
}
