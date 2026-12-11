/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { createReadStream, readdirSync, writeFileSync } from 'fs';
import path from 'path';

/**
 * Writes the `update-<platform>.json` files a release carries for in-app updates.
 *
 * Usage: `node build/update-manifest.ts <installers dir> <owner/name> <tag> <commit>`
 *
 * With `updateUrl` set to `https://github.com/<owner>/<repo>/releases`, VS Code's update service reads
 * `releases/latest/download/update-<platform>.json` (see `createUpdateURL` in abstractUpdateService.ts).
 * Each file holds what an update server would answer for that platform: the fields of `IUpdate`, plus the
 * `name`/`notes`/`pub_date` Squirrel.Mac reads (Electron hands `notes` and `name` back as the commit and
 * product version).
 *
 * The installers are named `<app>-<release>-<platform>-<arch><kind>` by release.yml. Only the kinds the
 * update service installs from are listed: the macOS zip (Squirrel.Mac), the Windows user setup and
 * portable zip, and the Linux tarball (which it only links to).
 */

const INSTALLER_NAME = /-(?<platform>darwin|win32|linux)-(?<arch>x64|arm64)(?<kind>-user-setup\.exe|\.zip|\.tar\.gz)$/;

/**
 * The platform segment each platform's `buildUpdateFeedUrl` uses, or `undefined` for installers the update
 * service does not use.
 */
function getUpdatePlatform(platform: string, arch: string, kind: string): string | undefined {
	if (platform === 'darwin' && kind === '.zip') {
		return arch === 'x64' ? 'darwin' : 'darwin-arm64';
	}
	if (platform === 'win32' && kind === '-user-setup.exe') {
		return `win32-${arch}-user`;
	}
	if (platform === 'win32' && kind === '.zip') {
		return `win32-${arch}-archive`;
	}
	if (platform === 'linux' && kind === '.tar.gz') {
		return `linux-${arch}`;
	}
	return undefined;
}

async function sha256(file: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(file)) {
		hash.update(chunk);
	}
	return hash.digest('hex');
}

async function main(): Promise<void> {
	const [installersDir, repository, tag, commit] = process.argv.slice(2);
	if (!installersDir || !repository || !tag || !commit) {
		throw new Error('usage: node build/update-manifest.ts <installers dir> <owner/name> <tag> <commit>');
	}

	const productVersion = tag.replace(/^v/, '');
	const timestamp = Date.now();

	for (const file of readdirSync(installersDir).sort()) {
		const groups = INSTALLER_NAME.exec(file)?.groups;
		const updatePlatform = groups && getUpdatePlatform(groups.platform, groups.arch, groups.kind);
		if (!updatePlatform) {
			continue;
		}

		const update = {
			url: `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(file)}`,
			version: commit,
			productVersion,
			timestamp,
			sha256hash: await sha256(path.join(installersDir, file)),
			name: productVersion,
			notes: commit,
			pub_date: new Date(timestamp).toISOString(),
		};
		const output = `update-${updatePlatform}.json`;
		writeFileSync(path.join(installersDir, output), JSON.stringify(update, undefined, '\t') + '\n');
		console.log(`${output}: ${file}`);
	}
}

await main();
