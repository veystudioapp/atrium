/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI, UriComponents } from '../../../base/common/uri.js';
import { extHostCustomer, IExtHostContext } from '../../services/extensions/common/extHostCustomers.js';
import { INotebookDocumentShowOptions, MainContext, MainThreadNotebookDocumentsShape, MainThreadNotebookEditorsShape, NotebookDataDto, NotebookEditorRevealType } from '../common/extHost.protocol.js';
import { ICellRange } from '../common/notebookStubTypes.js';

/**
 * No-op stubs: the notebook feature has been removed. No notebook documents or
 * editors ever exist, so nothing is ever sent to the extension host. The main
 * thread shapes stay registered so that extension host calls resolve instead of hanging.
 */
class MainThreadNotebookDocuments implements MainThreadNotebookDocumentsShape {

	dispose(): void { }

	async $tryCreateNotebook(options: { viewType: string; content?: NotebookDataDto }): Promise<UriComponents> {
		return URI.from({ scheme: 'untitled', path: `Untitled-${options.viewType}` });
	}

	async $tryOpenNotebook(uriComponents: UriComponents): Promise<UriComponents> {
		return uriComponents;
	}

	async $trySaveNotebook(_uri: UriComponents): Promise<boolean> {
		return false;
	}
}

class MainThreadNotebookEditors implements MainThreadNotebookEditorsShape {

	dispose(): void { }

	async $tryShowNotebookDocument(_uriComponents: UriComponents, _viewType: string, _options: INotebookDocumentShowOptions): Promise<string> {
		return '';
	}

	async $tryRevealRange(_id: string, _range: ICellRange, _revealType: NotebookEditorRevealType): Promise<void> { }

	$trySetSelections(_id: string, _range: ICellRange[]): void { }
}

@extHostCustomer
export class MainThreadNotebooksAndEditors {

	private readonly _mainThreadNotebooks = new MainThreadNotebookDocuments();
	private readonly _mainThreadEditors = new MainThreadNotebookEditors();

	constructor(extHostContext: IExtHostContext) {
		extHostContext.set(MainContext.MainThreadNotebookDocuments, this._mainThreadNotebooks);
		extHostContext.set(MainContext.MainThreadNotebookEditors, this._mainThreadEditors);
	}

	dispose(): void {
		this._mainThreadNotebooks.dispose();
		this._mainThreadEditors.dispose();
	}
}
