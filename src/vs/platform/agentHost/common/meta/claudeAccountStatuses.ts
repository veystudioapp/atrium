/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { RootState } from '../state/protocol/state.js';

/**
 * Whom each Claude account is signed in to, as `claude auth status` reports it. The Claude agent publishes it as a
 * transient root value under {@link CLAUDE_ACCOUNT_STATUSES_META_KEY}, and asks every account again when a client sets
 * {@link CLAUDE_ACCOUNT_STATUSES_REFRESH_REQUEST_KEY} to a fresh nonce.
 */
export const CLAUDE_ACCOUNT_STATUSES_META_KEY = 'vscode.claudeAccountStatuses';
export const CLAUDE_ACCOUNT_STATUSES_REFRESH_REQUEST_KEY = 'vscode.claudeAccountStatuses.refreshRequest';

/** Whom an account's directory is signed in as, as `claude auth status` reports it, or for an API account, whether it has a key. */
export interface IClaudeAccountStatus {
	/** Signed in, or for an API account, given a key. */
	readonly loggedIn: boolean;
	readonly email?: string;
	readonly subscriptionType?: string;
	/** The endpoint of an API account. */
	readonly apiBaseUrl?: string;
}

export interface IClaudeAccountStatuses {
	/**
	 * By the configuration directory of the account as listed, or `CLAUDE_DEFAULT_ACCOUNT` for the user's own; `null`
	 * for an account whose `claude` could not be asked.
	 */
	readonly statuses: Readonly<Record<string, IClaudeAccountStatus | null>>;
	/** Unix milliseconds at which the accounts were asked. */
	readonly observedAt: number;
}

/** The last statuses the agent host published, or `undefined` when it has published none. */
export function readClaudeAccountStatuses(state: RootState | undefined): IClaudeAccountStatuses | undefined {
	const value = state?.config?.values[CLAUDE_ACCOUNT_STATUSES_META_KEY] ?? state?._meta?.[CLAUDE_ACCOUNT_STATUSES_META_KEY];
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const published = value as Partial<IClaudeAccountStatuses>;
	if (typeof published.observedAt !== 'number' || !published.statuses || typeof published.statuses !== 'object') {
		return undefined;
	}
	const statuses: Record<string, IClaudeAccountStatus | null> = {};
	for (const [configDir, status] of Object.entries(published.statuses)) {
		statuses[configDir] = status && typeof status.loggedIn === 'boolean'
			? {
				loggedIn: status.loggedIn,
				email: typeof status.email === 'string' ? status.email : undefined,
				subscriptionType: typeof status.subscriptionType === 'string' ? status.subscriptionType : undefined,
				apiBaseUrl: typeof status.apiBaseUrl === 'string' ? status.apiBaseUrl : undefined,
			}
			: null;
	}
	return { statuses, observedAt: published.observedAt };
}
