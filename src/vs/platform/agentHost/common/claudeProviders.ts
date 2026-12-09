/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Provider token for the Claude agent host's models: the user's own Anthropic
 * account (API key or Claude subscription). It is the prefix of every Claude
 * model-selection id (`@provider=anthropic:<id>`) and the vendor token the chat
 * model picker buckets the Claude models under. Kept in a `common` module so the
 * node backend that stamps it and any browser contribution that names it share
 * a single, compile-checked source of truth.
 */
export const CLAUDE_PROVIDER_ANTHROPIC = 'anthropic';
