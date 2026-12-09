/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Well-known session-config keys advertised by the agent-host Claude
 * provider in its `resolveSessionConfig` schema.
 *
 * Claude collapses the platform's two-axis approval model
 * (`autoApprove` × `mode`) onto a single `permissionMode` axis matching
 * the Claude SDK's native `PermissionMode` (see
 * `@anthropic-ai/claude-agent-sdk` typings, `sdk.d.ts:1560`). Five of the
 * values mirror the SDK enum values that VS Code exposes, excluding
 * `dontAsk`. The sixth, `readOnly`, has no SDK counterpart: it runs as the
 * SDK's `default`, which asks before anything but reading, and the
 * `canUseTool` gate refuses what it would ask about (see
 * `toClaudeSdkPermissionMode`).
 *
 * The platform `Permissions` key (allow/deny tool lists) is reused
 * unchanged from `platformSessionSchema` because the Claude SDK accepts
 * `allowedTools` / `disallowedTools` natively.
 */
export const enum ClaudeSessionConfigKey {
	/** `'permissionMode'` — Claude SDK approval mode. */
	PermissionMode = 'permissionMode',
	/**
	 * `'account'` — the Claude account a chat runs on: the configuration
	 * directory of one of the {@link IClaudeAccount}s, or
	 * {@link CLAUDE_DEFAULT_ACCOUNT} for the account the user's own `claude`
	 * is signed in to.
	 */
	Account = 'account',
}

/** The {@link ClaudeSessionConfigKey.Account} of a chat that runs on the account the user's own `claude` is signed in to. */
export const CLAUDE_DEFAULT_ACCOUNT = 'default';

/**
 * Another Claude account the user signed in to, beside the one their own
 * `claude` is signed in to: a Claude Code configuration directory
 * (`CLAUDE_CONFIG_DIR`) with a login of its own.
 */
export interface IClaudeAccount {
	/** What the user calls the account, such as `Work`. */
	readonly name: string;
	/** Its configuration directory, absolute or under `~`. */
	readonly configDir: string;
	/** Set for an account that reaches an Anthropic-compatible endpoint with a key, rather than signing in. */
	readonly api?: IClaudeAccountApi;
}

/**
 * The endpoint of an API account: a GLM, Kimi or DeepSeek coding plan, OpenRouter, a company's gateway. Its key is
 * never listed here: it is kept in {@link CLAUDE_ACCOUNT_API_KEY_FILE} in the account's directory.
 */
export interface IClaudeAccountApi {
	/** `ANTHROPIC_BASE_URL`: https, or http to this machine. */
	readonly baseUrl: string;
	/** The model the endpoint serves for Claude's Opus and Sonnet, where it does not map Claude's names itself. */
	readonly model?: string;
	/** The model for Claude's background calls, which go to Haiku; the main model where unset. */
	readonly fastModel?: string;
}

/** The file in an API account's configuration directory that holds its key, readable by the user alone. */
export const CLAUDE_ACCOUNT_API_KEY_FILE = 'atrium-api-key';

/** Whether `url` can be an endpoint: https with a host, or http to this machine, since a key sent in the clear to anywhere else is given away. */
export function isValidClaudeApiBaseUrl(url: string): boolean {
	try {
		const parsed = new URL(url.trim());
		if (parsed.protocol === 'https:') {
			return parsed.hostname !== '';
		}
		return parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
	} catch {
		return false;
	}
}

/** The agent host root configuration key of the {@link IClaudeAccount}s, which the client mirrors from its setting. */
export const AgentHostClaudeAccountsConfigKey = 'claudeAccounts';

/**
 * Permission-mode values advertised in the Claude session-config schema.
 */
export type ClaudePermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'auto' | 'readOnly';

/**
 * The mode a chat runs in when it has none of its own: `auto`, under which Claude decides whether to ask for each
 * tool operation. The mode picker is always at hand to pick another.
 */
export const DEFAULT_CLAUDE_PERMISSION_MODE: ClaudePermissionMode = 'auto';

/**
 * Single source of truth for narrowing an arbitrary runtime value to the
 * closed {@link ClaudePermissionMode} union. Returns `undefined` for
 * non-strings or unmatched strings; callers apply their own fallback.
 */
export function narrowClaudePermissionMode(raw: unknown): ClaudePermissionMode | undefined {
	switch (raw) {
		case 'default':
		case 'acceptEdits':
		case 'bypassPermissions':
		case 'plan':
		case 'auto':
		case 'readOnly':
			return raw;
		default:
			return undefined;
	}
}

/** The setting listing the {@link IClaudeAccount}s, mirrored to {@link AgentHostClaudeAccountsConfigKey}. */
export const ClaudeAccountsSettingId = 'chat.agentHost.claudeAccounts';
