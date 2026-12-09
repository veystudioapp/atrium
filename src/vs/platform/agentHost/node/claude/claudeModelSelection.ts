/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IAgentModelInfo } from '../../common/agent.js';
import { createAgentModelGroupMeta } from '../../common/agentModelSource.js';
import { CLAUDE_PROVIDER_ANTHROPIC } from '../../common/claudeProviders.js';
import { parseProviderQualifiedModelId, toProviderQualifiedModelId } from '../../common/providerQualifiedModelId.js';
import type { ModelSelection } from '../../common/state/protocol/state.js';
import { toSdkModelId } from './claudeModelId.js';

/**
 * Resolves the SDK-canonical model id for a selection, peeling off any provider
 * qualification first. Catalog ids are provider-qualified
 * (`@provider=anthropic:claude-sonnet-4-5`); the Claude Agent SDK does not
 * understand that wrapper, so it must be stripped back to the bare model id
 * before {@link toSdkModelId} normalizes the version separators — otherwise the
 * SDK receives `@provider=…` verbatim and the model 400s. A bare / legacy id has
 * no wrapper and round-trips unchanged. `undefined` passes through so callers
 * can convert an optional selection in one step.
 */
export function toClaudeSdkModelId(model: ModelSelection): string;
export function toClaudeSdkModelId(model: ModelSelection | undefined): string | undefined;
export function toClaudeSdkModelId(model: ModelSelection | undefined): string | undefined {
	if (!model) {
		return undefined;
	}
	const modelId = parseProviderQualifiedModelId(model.id)?.modelId ?? model.id;
	return toSdkModelId(modelId);
}

/**
 * Publishes the native (user's own Anthropic account) catalog the picker
 * renders. Each model's id is rewritten to a provider-qualified selection id
 * (`@provider=anthropic:<id>`, the convention persisted sessions already carry)
 * and its picker-group vendor token ({@link CLAUDE_PROVIDER_ANTHROPIC}) is
 * stamped into `_meta` (via {@link createAgentModelGroupMeta}) so the picker
 * buckets it under the Anthropic group.
 *
 * Each model's {@link IAgentModelInfo.provider} is left untouched (the `claude`
 * owner): that field doubles as the owning agent provider for session routing
 * (`sessionServerTools` copies it to `IAgentCreateSessionConfig.provider`), so
 * re-stamping it would misroute a model-selected `create_session`. Every other
 * field is passed through untouched.
 */
export function toClaudeModelCatalog(models: readonly IAgentModelInfo[]): IAgentModelInfo[] {
	return models.map(model => ({
		...model,
		id: toProviderQualifiedModelId(CLAUDE_PROVIDER_ANTHROPIC, model.id),
		_meta: { ...model._meta, ...createAgentModelGroupMeta(CLAUDE_PROVIDER_ANTHROPIC) },
	}));
}
