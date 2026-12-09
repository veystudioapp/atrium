/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { RootState } from '../state/protocol/state.js';

/**
 * How much of a claude.ai plan's rate limits each Claude account has used: the numbers `/usage` in the CLI shows. The
 * Claude agent publishes them as a transient root value under {@link CLAUDE_PLAN_USAGE_META_KEY}, by account, and asks
 * the CLI of an account again when a client sets {@link CLAUDE_PLAN_USAGE_REFRESH_REQUEST_KEY} to a fresh
 * {@link IClaudePlanUsageRequest} naming it.
 */
export const CLAUDE_PLAN_USAGE_META_KEY = 'vscode.claudePlanUsage';
export const CLAUDE_PLAN_USAGE_REFRESH_REQUEST_KEY = 'vscode.claudePlanUsage.refreshRequest';

/** A client's ask for the usage of one account. */
export interface IClaudePlanUsageRequest {
	/** A fresh nonce, which tells this ask from the last. */
	readonly id: string;
	/** The account, as a chat's `account` configuration names it: a configuration directory or `CLAUDE_DEFAULT_ACCOUNT`. */
	readonly account: string;
}

/** The request a client set, or `undefined` when the value is not one. */
export function readClaudePlanUsageRequest(value: unknown): IClaudePlanUsageRequest | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const request = value as Partial<IClaudePlanUsageRequest>;
	return typeof request.id === 'string' && typeof request.account === 'string' ? { id: request.id, account: request.account } : undefined;
}

/** One rate-limit window of the plan, such as `five_hour` or `seven_day`. */
export interface IClaudePlanUsageWindow {
	readonly id: string;
	/** Percent used, 0 to 100. */
	readonly utilization: number;
	/** Unix milliseconds at which the window resets. */
	readonly resetsAt?: number;
}

export interface IClaudePlanUsage {
	/** Whether the account has plan limits at all: an API key, Bedrock or Vertex has none. */
	readonly available: boolean;
	/** The plan, such as `max` or `pro`. */
	readonly subscription?: string;
	readonly windows: readonly IClaudePlanUsageWindow[];
	/** Why the CLI could not be asked, when it could not. */
	readonly error?: string;
	/** Unix milliseconds at which the CLI answered. */
	readonly observedAt: number;
}

/** The last usage the agent host published for `account`, or `undefined` when it has published none. */
export function readClaudePlanUsage(state: RootState | undefined, account: string): IClaudePlanUsage | undefined {
	const published = state?.config?.values[CLAUDE_PLAN_USAGE_META_KEY] ?? state?._meta?.[CLAUDE_PLAN_USAGE_META_KEY];
	if (!published || typeof published !== 'object') {
		return undefined;
	}
	const value = (published as Record<string, unknown>)[account];
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const usage = value as Partial<IClaudePlanUsage>;
	if (typeof usage.available !== 'boolean' || typeof usage.observedAt !== 'number' || !Array.isArray(usage.windows)) {
		return undefined;
	}
	return {
		available: usage.available,
		subscription: typeof usage.subscription === 'string' ? usage.subscription : undefined,
		windows: usage.windows.filter((window): window is IClaudePlanUsageWindow => typeof window?.id === 'string' && typeof window.utilization === 'number'),
		error: typeof usage.error === 'string' ? usage.error : undefined,
		observedAt: usage.observedAt,
	};
}

/**
 * The CLI's answer to its usage control request, narrowed to what the meter shows. Every window the answer carries is
 * kept, not only the five-hour and seven-day ones: per-model windows arrive under keys of their own. A window without
 * a utilization is a limit the plan does not have, and is left out.
 */
export function parseClaudePlanUsage(raw: unknown, now: number): IClaudePlanUsage {
	if (!raw || typeof raw !== 'object') {
		return { available: false, windows: [], error: 'Claude answered with nothing readable.', observedAt: now };
	}
	const answer = raw as Record<string, unknown>;
	const subscription = typeof answer.subscription_type === 'string' ? answer.subscription_type : undefined;
	const limits = answer.rate_limits;
	if (answer.rate_limits_available !== true || !limits || typeof limits !== 'object') {
		return { available: false, subscription, windows: [], observedAt: now };
	}
	const windows: IClaudePlanUsageWindow[] = [];
	for (const [id, value] of Object.entries(limits as Record<string, unknown>)) {
		if (!value || typeof value !== 'object') {
			continue;
		}
		const entry = value as Record<string, unknown>;
		if (typeof entry.utilization !== 'number') {
			continue;
		}
		const resetsAt = typeof entry.resets_at === 'string' ? Date.parse(entry.resets_at) : Number.NaN;
		windows.push({
			id,
			utilization: Math.max(0, Math.min(100, entry.utilization)),
			resetsAt: Number.isNaN(resetsAt) ? undefined : resetsAt,
		});
	}
	return { available: true, subscription, windows, observedAt: now };
}

/** The window the meter headlines: the five-hour one when there is one, otherwise the fullest. */
export function getClaudePlanUsageHeadline(windows: readonly IClaudePlanUsageWindow[]): IClaudePlanUsageWindow | undefined {
	return windows.find(window => window.id === 'five_hour') ?? [...windows].sort((a, b) => b.utilization - a.utilization)[0];
}
