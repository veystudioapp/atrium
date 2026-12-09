/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CodexModelProvider } from './agentHostTelemetry.js';
import { parseProviderQualifiedModelId, toProviderQualifiedModelId } from './providerQualifiedModelId.js';
import type { ModelSelection } from './state/sessionState.js';

/** Codex's native OpenAI model provider (ChatGPT sign-in or API key). */
export const CODEX_OPENAI_MODEL_PROVIDER = 'openai';

export function toCodexModelSelectionId(modelProvider: string, modelId: string): string {
	return toProviderQualifiedModelId(modelProvider, modelId);
}

/**
 * Splits a Codex model selection into its provider and model id. A bare legacy
 * id does not name its provider and is treated as a native OpenAI model.
 */
export function parseCodexModelSelection(selection: ModelSelection): { readonly modelProvider: string; readonly modelId: string } {
	const parsed = parseProviderQualifiedModelId(selection.id);
	return parsed
		? { modelProvider: parsed.provider, modelId: parsed.modelId }
		: { modelProvider: CODEX_OPENAI_MODEL_PROVIDER, modelId: selection.id };
}

/** Bounds the provider actually used at dispatch; legacy model IDs are not evidence. */
export function toCodexModelProvider(provider: string | undefined): CodexModelProvider {
	return provider === CODEX_OPENAI_MODEL_PROVIDER ? 'openai' : provider ? 'other' : 'unknown';
}
