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
}

/** The agent host root configuration key of the {@link IClaudeAccount}s, which the client mirrors from its setting. */
export const AgentHostClaudeAccountsConfigKey = 'claudeAccounts';

/**
 * Permission-mode values advertised in the Claude session-config schema.
 */
export type ClaudePermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'auto' | 'readOnly';

/**
 * The mode a chat runs in when it has none of its own: `acceptEdits`, which edits files and asks before anything
 * else. A chat runs in the user's own working tree, and the mode picker is always at hand to pick another.
 */
export const DEFAULT_CLAUDE_PERMISSION_MODE: ClaudePermissionMode = 'acceptEdits';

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
