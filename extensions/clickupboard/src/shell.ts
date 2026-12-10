/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Quotes an argument for a shell, unless it is a plain word. */
export function quoteShellArgument(value: string): string {
	return /^[\w./-]+$/.test(value) ? value : `"${value.replace(/["\\$`]/g, character => `\\${character}`)}"`;
}
