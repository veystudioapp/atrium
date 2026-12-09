/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import type { AutomationDisableCondition, JsonPrimitive, Message } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import type { JsonValue } from '../../../../../platform/github/common/client/types.js';

/** Whether runs may modify only triggering resources or any repository resource. */
export type AutomationWriteScope = 'trigger' | 'repository';

/** Trigger configuration for one event, including event-specific extension fields. */
export interface AutomationTrigger {
	/** Additional event-specific configuration preserved by the API. */
	readonly [key: string]: JsonValue | undefined;
	/** Event activity types that trigger the automation. */
	readonly types?: readonly string[];
	/** Schedule cadences for a public interval trigger. */
	readonly cadence?: readonly string[];
	/** A GitHub search expression filtering issue or pull request events. */
	readonly query?: string;
	/** A case-insensitive substring to match in the discussion or comment body. */
	readonly body_substring?: string;
	/** Affected assignee logins to match, case-insensitively. */
	readonly assignees?: readonly string[];
	/** Added label names to match, case-insensitively. */
	readonly labels?: readonly string[];
	/** Review states to match for pull_request_review_submitted triggers. */
	readonly states?: readonly string[];
	/** One to three upstream automation IDs in the same repository. */
	readonly automation_ids?: readonly string[];
	/** Discussion category names to match, case-insensitively. */
	readonly categories?: readonly string[];
	/** Discussion comment kinds to match, using comment, reply, or both. */
	readonly comment_types?: readonly string[];
	/** The per-trigger write scope, inheriting the automation's scope when omitted. */
	readonly write_scope?: AutomationWriteScope;
	/** Workflow names required by workflow_run triggers. */
	readonly workflows?: readonly string[];
	/** Workflow conclusions required by workflow_run triggers. */
	readonly conclusions?: readonly string[];
	/** Gitignore-style changed-file globs for pull request triggers. */
	readonly paths?: readonly string[];
	/** The UTC hour anchor, from 0 to 23, for daily or weekly interval triggers. */
	readonly hour_utc?: number;
	/** The UTC weekday anchor, from 0 for Sunday to 6 for Saturday, for weekly triggers. */
	readonly day_of_week?: number;
	/** The UTC minute anchor for daily or weekly interval triggers, defaulting to 0. */
	readonly minute_utc?: 0 | 15 | 30 | 45;
}

/** A configurable field advertised by an automation trigger. */
export interface AutomationTriggerFieldDefinition {
	/** The field identifier returned by the internal API. */
	readonly name?: string;
	/** The field identifier returned by the public API. */
	readonly id?: string;
	/** The human-readable field label returned by the public API. */
	readonly label?: string;
	/** The field value type returned by the public API. */
	readonly type?: 'string' | 'string_array' | 'integer';
	/** Whether the trigger requires this field to be configured. */
	readonly required: boolean;
	/** The allowed selection values, when the server restricts the field. */
	readonly options?: readonly string[];
	/** Optional Markdown guidance for configuring the field. */
	readonly description?: string;
}

/** A trigger available to the authenticated caller and its configuration metadata. */
export interface AutomationTriggerDefinition {
	/** The trigger identifier returned by the internal API, such as issues or interval. */
	readonly name?: string;
	/** The trigger identifier returned by the public API. */
	readonly id?: string;
	/** The human-readable trigger title. */
	readonly title: string;
	/** A short description of when the trigger fires. */
	readonly description: string;
	/** Internal display labels keyed by field name. */
	readonly field_labels?: Readonly<Record<string, string>>;
	/** The configurable fields in the server's order. */
	readonly fields: readonly AutomationTriggerFieldDefinition[];
	/** Whether event-specific run-now simulation is supported; omission indicates support. */
	readonly supports_run_now?: boolean;
}

/**
 * How often an automation runs. `hourly` fires every hour from creation/update;
 * `daily`/`weekly` fire at the configured hour/minute (and day-of-week);
 * `weekdays` fires Monday-Friday at the configured local wall-clock hour/minute;
 * `cron` uses the Agent Host's five-field cron grammar.
 */
export type AutomationInterval = 'manual' | 'once' | 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'cron' | 'custom';

/**
 * Describes the cadence at which an automation should fire.
 *
 * Fields are local wall-clock values unless timeZone is UTC. Presentation
 * may convert UTC fields, but provider definitions retain their original zone.
 */
export interface IAutomationSchedule {
	readonly interval: AutomationInterval;
	/** Absolute ISO-8601 UTC instant, required for `once`; independent of the local time zone. */
	readonly runAt?: string;
	/** Absent for Agent Host local-time semantics. */
	readonly timeZone?: 'UTC';

	/** Five-field AHP cron expression. Required for `cron`. */
	readonly cronExpression?: string;

	/** Preserved host time zone for `cron`; defaults to the local time zone on creation. */
	readonly cronTimeZone?: string;

	/** Hour-of-day, 0-23. Ignored for `manual`, `hourly` and `cron`. */
	readonly scheduleHour: number;

	/** Minute-of-hour, 0-59. Ignored for `manual`, `hourly` and `cron`. */
	readonly scheduleMinute: number;

	/** Day-of-week, 0 (Sunday) through 6 (Saturday). Only used for `weekly`. */
	readonly scheduleDay: number;
}

/** Repository isolation for a workspace-backed Automation target. */
export type AutomationWorkspaceIsolation =
	| { readonly kind: 'default' }
	| { readonly kind: 'folder' }
	| { readonly kind: 'worktree'; readonly branch: string };

/** The mutually exclusive execution targets an Automation can use. */
export type AutomationTarget =
	| {
		readonly kind: 'workspace';
		readonly folderUri: URI;
		readonly providerId?: string;
		readonly sessionTypeId?: string;
		readonly isolation: AutomationWorkspaceIsolation;
	}
	| {
		readonly kind: 'quickChat';
		readonly providerId: string;
		readonly sessionTypeId: string;
	};

/** Provider-owned values used to create each Automation run session. */
export interface IAutomationSessionTemplate {
	/** Optional language model identifier. */
	readonly modelId?: string;
	/** Model-specific preferences, independent of provider session configuration. */
	readonly modelConfiguration?: Readonly<Record<string, JsonPrimitive>>;
	/** Optional custom agent selection. */
	readonly agent?: { readonly uri: string };
	/** Provider-owned session configuration values. */
	readonly config?: Readonly<Record<string, unknown>>;
}

export function isAutomationModelConfiguration(value: unknown, allowUndefined?: false): value is NonNullable<IAutomationSessionTemplate['modelConfiguration']>;
export function isAutomationModelConfiguration(value: unknown, allowUndefined: true): value is Readonly<Record<string, JsonPrimitive | undefined>>;
export function isAutomationModelConfiguration(value: unknown, allowUndefined = false): value is Readonly<Record<string, JsonPrimitive | undefined>> {
	return !!value && typeof value === 'object' && !Array.isArray(value)
		&& (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
		&& Object.values(value).every(entry => entry === null
			|| (allowUndefined && entry === undefined)
			|| typeof entry === 'string'
			|| typeof entry === 'boolean'
			|| (typeof entry === 'number' && Number.isFinite(entry)));
}

export function assertAutomationSessionTemplate(template: IAutomationSessionTemplate | undefined): void {
	if (template?.modelConfiguration === undefined) {
		return;
	}
	if (typeof template.modelId !== 'string' || !template.modelId.trim()) {
		throw new Error('Automation model configuration requires a model identifier.');
	}
	if (!isAutomationModelConfiguration(template.modelConfiguration)) {
		throw new Error('Automation model configuration must contain only JSON primitive values.');
	}
}

/** Cloud-owned event configuration, retained independently of its schedule projection. */
export interface IAutomationCloudTrigger {
	readonly triggers: Readonly<Record<string, AutomationTrigger>>;
	readonly requireActorWritePermission?: boolean;
}

/** A single automation with immutable identity and provider-owned execution configuration. */
export interface IAutomationDescriptor {
	/** Stable client handoff identity, when supplied at creation. */
	readonly creationId?: string;
	/** Opaque identifier, unique across concrete providers as well as within one host. */
	readonly id: string;
	readonly name: string;
	readonly prompt: string;
	/** Distinguishes a captured user request from an ordinary Automation. */
	readonly purpose?: 'scheduledChat';
	/** Complete captured request. Resource attachments use client-space URIs at this boundary. */
	readonly request?: Message;
	/** Existing execution target in client space; does not transfer conversation ownership. */
	readonly conversation?: { readonly sessionResource: URI; readonly chatResource: URI };
	/** Opaque run identity that durably consumed a one-time occurrence. */
	readonly oneTimeRunId?: string;
	/** Durable confirmation of initial-request dispatch, independent of retained run history. */
	readonly oneTimeDispatchedAt?: string;
	/** Positive confirmation that a consumed occurrence failed before submission was attempted. */
	readonly oneTimeDispatchRejectedAt?: string;
	readonly schedule: IAutomationSchedule;
	readonly cloudTrigger?: IAutomationCloudTrigger;

	/** Explicit workspace-backed or workspace-less execution target. */
	readonly target: AutomationTarget;
	/** Provider-owned display metadata for targets whose URI basename is not a useful label. */
	readonly targetDisplay?: { readonly label: string; readonly icon: ThemeIcon };
	readonly externalResource?: URI;
	readonly ownership?: 'user' | 'repository';
	/** Whether the provider identifies the signed-in user as this automation's creator. */
	readonly isCreatedByCurrentUser?: boolean;

	/** Complete provider-owned session template. */
	readonly sessionTemplate?: IAutomationSessionTemplate;

	/** @deprecated Legacy decode alias. New Automations store this in {@link sessionTemplate}. */
	readonly modelId?: string;

	/** @deprecated Legacy decode alias. New Automations store this in {@link sessionTemplate}. */
	readonly mode?: string;

	/** @deprecated Legacy decode alias. New Automations store this in {@link sessionTemplate}. */
	readonly permissionLevel?: string;

	readonly enabled: boolean;
	/** Host-owned conditions; only end dates can be authored by this client. */
	readonly disableConditions?: readonly AutomationDisableCondition[];

	/**
	 * Whether every run sends its prompt in the session of the previous run instead of a new session. `undefined` keeps
	 * the current choice when updating.
	 */
	readonly continueSession?: boolean;

	/** ISO-8601 UTC timestamp. */
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly lastRunAt?: string;

	/** ISO-8601 UTC timestamp; `undefined` when interval is `manual`. */
	readonly nextRunAt?: string;
	readonly readOnlyReason?: string;
}

/**
 * Lifecycle of an automation run. A run stays `running` while its agent session
 * is active or needs input, and becomes terminal when the owning Agent Host
 * reports completion, failure, cancellation, or timeout.
 */
export type AutomationRunStatus = 'pending' | 'running' | 'completed' | 'failed';

export function isAutomationVisible(automation: Pick<IAutomationDescriptor, 'ownership' | 'isCreatedByCurrentUser'>, showSharedByOthers: boolean): boolean {
	return showSharedByOthers || automation.ownership !== 'repository' || automation.isCreatedByCurrentUser === true;
}

/**
 * What kicked off a run. `catch_up` reflects the host's misfire policy for a
 * due-time that passed while the host was not running.
 */
export type AutomationRunTrigger = 'schedule' | 'catch_up' | 'manual' | 'external';

export interface IAutomationRun {
	/** Opaque identifier, unique across concrete providers and historical archives. */
	readonly id: string;
	readonly automationId: string;
	/** Preserves scheduled-chat provenance after the definition is removed. */
	readonly purpose?: 'scheduledChat';
	readonly status: AutomationRunStatus;
	readonly trigger: AutomationRunTrigger;

	/** Session resource URI, recorded as soon as the committed session is available. */
	readonly sessionResource?: URI;
	readonly externalResource?: URI;

	readonly startedAt: string;
	readonly updatedAt?: string;
	readonly completedAt?: string;
	readonly errorMessage?: string;
	readonly needsInput?: boolean;
	readonly statusDescription?: string;
}
