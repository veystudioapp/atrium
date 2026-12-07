/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';

export function getWebCdnConfiguration(args: readonly string[], quality: string | undefined, commit: string | undefined) {
	assert.ok(args.length === 0, 'Usage: upload-cdn.ts');
	return { source: '../vscode-web', prefix: `${quality}/${commit}/`, patterns: ['**'] };
}
