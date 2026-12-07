/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// `pnpm build [--arch <arch>]`: build the minified, packaged app for the platform this runs on.
// The result lands next to the repository, in `../VSCode-<platform>-<arch>`.
//
// Native modules (node-pty, sqlite, watcher, keymap...) are compiled for the machine that ran
// `pnpm install`, so each platform has to be built on that platform: macOS on a Mac, Windows on
// Windows, Linux on Linux (or in CI with one job per OS).

import { spawnSync } from 'child_process';
import path from 'path';
import { getPnpmCommand } from '../build/lib/pnpm.ts';

const root = path.resolve(import.meta.dirname, '..');

const targets: Record<string, string[]> = {
	darwin: ['x64', 'arm64'],
	win32: ['x64', 'arm64'],
	linux: ['x64', 'arm64', 'armhf'],
};

const platform = process.platform;
const archIndex = process.argv.indexOf('--arch');
const arch = archIndex !== -1 ? process.argv[archIndex + 1] : process.arch;

if (!targets[platform]) {
	console.error(`Unsupported platform: ${platform}. Build on macOS, Windows or Linux.`);
	process.exit(1);
}
if (!targets[platform].includes(arch)) {
	console.error(`Unsupported arch '${arch}' for ${platform}. Use one of: ${targets[platform].join(', ')}.`);
	process.exit(1);
}
if (arch !== process.arch) {
	console.warn(`Warning: building for ${arch} on a ${process.arch} machine. Native modules must be installed for ${arch} (npm_config_arch=${arch} pnpm install), or the app will not start.`);
}

const task = `vscode-${platform}-${arch}-min`;
console.log(`Building ${task}...`);

const pnpm = getPnpmCommand();
const result = spawnSync(pnpm.command, [...pnpm.args, 'run', 'gulp', task], { cwd: root, stdio: 'inherit', shell: pnpm.shell });
if (result.status !== 0) {
	process.exit(result.status ?? 1);
}

console.log(`\nDone: ${path.join(path.dirname(root), `VSCode-${platform}-${arch}`)}`);
