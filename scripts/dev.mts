/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// `pnpm dev`: prepare the dev build, keep the client transpiling on change, and launch the app.
// Extra arguments are passed to the app, e.g. `pnpm dev -- ~/my-project`.
// Reload the window (Cmd/Ctrl+R) to pick up source changes.

import { spawn, spawnSync, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';

const root = path.resolve(import.meta.dirname, '..');
const node = process.execPath;

function runOrExit(args: string[]): void {
	const result = spawnSync(node, args, { cwd: root, stdio: 'inherit' });
	if (result.status !== 0) {
		process.exit(result.status ?? 1);
	}
}

function electronPath(): string {
	const product = JSON.parse(fs.readFileSync(path.join(root, 'product.json'), 'utf8'));
	switch (process.platform) {
		case 'darwin': return path.join(root, '.build', 'electron', `${product.nameLong}.app`, 'Contents', 'MacOS', product.nameShort);
		case 'win32': return path.join(root, '.build', 'electron', `${product.nameShort}.exe`);
		default: return path.join(root, '.build', 'electron', product.applicationName);
	}
}

// 1. Electron, node_modules, a first full compile and the built-in extensions (no-ops when present).
runOrExit(['build/lib/preLaunch.ts']);

// 2. Transpile in watch mode. Its first build cleans and rewrites `out/`, so the app only starts
//    once a build finishes without errors (fix an error and save to start it).
const watcher: ChildProcess = spawn(node, ['build/next/index.ts', 'transpile', '--watch'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
let app: ChildProcess | undefined;

watcher.stdout!.on('data', (chunk: Buffer) => {
	process.stdout.write(chunk);
	if (!app && chunk.toString().includes('Finished transpilation with 0 errors')) {
		app = launchApp();
	}
});

watcher.on('exit', code => {
	if (!app) {
		console.error(`Transpilation stopped (exit code ${code}) before the app could start.`);
		process.exit(code || 1);
	}
});

// 3. Launch the app.
function launchApp(): ChildProcess {
	const child = spawn(electronPath(), ['.', ...process.argv.slice(2)], {
		cwd: root,
		stdio: 'inherit',
		env: {
			...process.env,
			NODE_ENV: 'development',
			VSCODE_DEV: '1',
			VSCODE_CLI: '1',
			ELECTRON_ENABLE_LOGGING: '1',
			ELECTRON_ENABLE_STACK_DUMPING: '1',
		},
	});
	child.on('exit', code => {
		watcher.kill();
		process.exit(code ?? 0);
	});
	return child;
}

const stop = () => {
	watcher.kill();
	app?.kill();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
