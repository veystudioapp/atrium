/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MainContext, MainThreadNotebookRenderersShape } from '../common/extHost.protocol.js';
import { extHostNamedCustomer, IExtHostContext } from '../../services/extensions/common/extHostCustomers.js';

/**
 * No-op stub: the notebook feature has been removed. Kept registered so that
 * extension host calls resolve instead of hanging.
 */
@extHostNamedCustomer(MainContext.MainThreadNotebookRenderers)
export class MainThreadNotebookRenderers implements MainThreadNotebookRenderersShape {

	constructor(_extHostContext: IExtHostContext) { }

	dispose(): void { }

	async $postMessage(_editorId: string | undefined, _rendererId: string, _message: unknown): Promise<boolean> {
		return false;
	}
}
