/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { BoardController } from './boardPanel';

export function activate(context: vscode.ExtensionContext): void {
	const board = new BoardController(context);
	context.subscriptions.push(
		board,
		vscode.commands.registerCommand('clickupboard.open', () => board.show()),
		vscode.commands.registerCommand('clickupboard.refresh', () => board.reload()),
		vscode.commands.registerCommand('clickupboard.selectList', () => board.selectList()),
		vscode.commands.registerCommand('clickupboard.setToken', () => board.setToken()),
		vscode.commands.registerCommand('clickupboard.removeToken', () => board.removeToken()),
	);
}
