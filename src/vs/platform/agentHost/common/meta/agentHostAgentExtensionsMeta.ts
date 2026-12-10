/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Present when the host serves `vscode/listAgentExtensions` and `vscode/setAgentExtensionEnabled`. */
export const AgentHostAgentExtensionsCapabilityMetaKey = 'vscode.copilotExtensions';

/** Whether the host advertised {@link AgentHostAgentExtensionsCapabilityMetaKey}. */
export function supportsAgentHostAgentExtensions(result: { readonly _meta?: Readonly<Record<string, unknown>> } | undefined): boolean {
	return result?._meta?.[AgentHostAgentExtensionsCapabilityMetaKey] === true;
}
