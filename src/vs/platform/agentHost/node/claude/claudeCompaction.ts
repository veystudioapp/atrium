/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { AgentSystemNotificationKind, AgentSystemNotificationSeverity, toAgentSystemNotificationMeta } from '../../common/meta/agentSystemNotificationMeta.js';
import { ResponsePartKind } from '../../common/state/sessionState.js';
import type { SystemNotificationResponsePart } from '../../common/state/protocol/state.js';

/**
 * What the CLI records about a compaction: how it was started and the size of the conversation either side of it.
 * The live stream and the transcript spell the keys differently, so both are read into this.
 */
export interface IClaudeCompaction {
	readonly trigger: 'manual' | 'auto';
	readonly preTokens: number;
	readonly postTokens?: number;
	readonly durationMs?: number;
}

/** The line a compaction leaves in the conversation, such as `Compacted · 120k → 8.4k in 3.2s`. */
export function formatClaudeCompaction(compaction: IClaudeCompaction): string {
	const how = compaction.trigger === 'manual'
		? localize('claude.compaction.manual', "Compacted")
		: localize('claude.compaction.auto', "Auto-compacted");
	const pre = formatTokens(compaction.preTokens);
	const seconds = compaction.durationMs !== undefined ? (compaction.durationMs / 1000).toFixed(1) : undefined;
	if (compaction.postTokens !== undefined) {
		const post = formatTokens(compaction.postTokens);
		return seconds !== undefined
			? localize('claude.compaction.sizesTimed', "{0} · {1} → {2} in {3}s", how, pre, post, seconds)
			: localize('claude.compaction.sizes', "{0} · {1} → {2}", how, pre, post);
	}
	return seconds !== undefined
		? localize('claude.compaction.fromTimed', "{0} · from {1} in {2}s", how, pre, seconds)
		: localize('claude.compaction.from', "{0} · from {1}", how, pre);
}

/** The response part that marks a compaction in the conversation, or reports why one failed. */
export function claudeCompactionPart(content: string, failed = false): SystemNotificationResponsePart {
	return {
		kind: ResponsePartKind.SystemNotification,
		content,
		_meta: toAgentSystemNotificationMeta({
			kind: AgentSystemNotificationKind.Compaction,
			...(failed ? { severity: AgentSystemNotificationSeverity.Warning } : {}),
		}),
	};
}

/** The notice for a compaction that failed, with the CLI's own reason. */
export function formatClaudeCompactionFailure(error: string | undefined): string {
	return error
		? localize('claude.compaction.failed', "Could not compact the conversation: {0}", error)
		: localize('claude.compaction.failedNoReason', "Could not compact the conversation.");
}

/** The activity shown while the CLI summarizes the conversation. */
export function claudeCompactingActivity(): string {
	return localize('claude.compaction.compacting', "Compacting the conversation…");
}

/** Reads the compaction a transcript's `compact_boundary` record describes, from either spelling of its keys. */
export function readClaudeCompaction(raw: unknown): IClaudeCompaction | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const record = raw as Record<string, unknown>;
	const meta = record.compact_metadata ?? record.compactMetadata;
	if (!meta || typeof meta !== 'object') {
		return undefined;
	}
	const value = meta as Record<string, unknown>;
	const preTokens = finite(value.pre_tokens ?? value.preTokens);
	if (preTokens === undefined) {
		return undefined;
	}
	const postTokens = finite(value.post_tokens ?? value.postTokens);
	const durationMs = finite(value.duration_ms ?? value.durationMs);
	return {
		trigger: value.trigger === 'manual' ? 'manual' : 'auto',
		preTokens,
		...(postTokens !== undefined ? { postTokens } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
	};
}

function finite(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** A token count as `/context` prints it: one decimal below a hundred (`8.4k`), none above (`120k`). */
function formatTokens(tokens: number): string {
	const scaled = (value: number) => value >= 100 ? String(Math.round(value)) : value.toFixed(1);
	if (tokens >= 1_000_000) {
		return `${scaled(tokens / 1_000_000)}M`;
	}
	if (tokens >= 1_000) {
		return `${scaled(tokens / 1_000)}k`;
	}
	return String(Math.round(tokens));
}
