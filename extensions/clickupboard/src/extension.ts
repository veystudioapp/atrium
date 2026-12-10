/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { BoardController } from './boardPanel';
import { WorkflowOrchestrator } from './orchestrator';
import { RunStore } from './runs';

export function activate(context: vscode.ExtensionContext): void {
	const store = new RunStore(context.workspaceState);
	const orchestrator = new WorkflowOrchestrator(store, context.globalStorageUri);
	const board = new BoardController(context, store, orchestrator);
	context.subscriptions.push(
		store,
		orchestrator,
		board,
		vscode.commands.registerCommand('clickupboard.open', () => board.show()),
		vscode.commands.registerCommand('clickupboard.refresh', () => board.reload()),
		vscode.commands.registerCommand('clickupboard.selectList', () => board.selectList()),
		vscode.commands.registerCommand('clickupboard.chooseRepository', () => board.chooseRepository()),
		vscode.commands.registerCommand('clickupboard.setToken', () => board.setToken()),
		vscode.commands.registerCommand('clickupboard.removeToken', () => board.removeToken()),
	);
}
