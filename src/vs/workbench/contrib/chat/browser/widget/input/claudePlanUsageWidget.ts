/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import type { IHoverWidget } from '../../../../../../base/browser/ui/hover/hover.js';
import { getDefaultHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { disposableTimeout, RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import type { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { CLAUDE_PLAN_USAGE_REFRESH_REQUEST_KEY, getClaudePlanUsageHeadline, readClaudePlanUsage, type IClaudePlanUsage, type IClaudePlanUsageRequest, type IClaudePlanUsageWindow } from '../../../../../../platform/agentHost/common/meta/claudePlanUsage.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { CLAUDE_DEFAULT_ACCOUNT, ClaudeSessionConfigKey } from '../../../../../../platform/agentHost/common/claudeSessionConfigKeys.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ROOT_STATE_URI } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { getAgentHostSessionConfig } from '../../agentSessions/agentHost/applyAgentHostSessionConfig.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';

/** A usage this old is asked again when the meter is shown; a turn ending asks regardless. */
const STALE_AFTER_MS = 60_000;

/** An ask that gets no answer stops counting as in flight after this, so a click can ask again. */
const REFRESH_GIVE_UP_MS = 30_000;

const $ = dom.$;

/**
 * The composer's meter of the claude.ai plan's rate limits, beside the context usage: a gauge, the five-hour window
 * (or the fullest one) as a bar and a percent, and a panel on click with every window, when it resets, and Refresh.
 * Shown in Claude chats only, and only once the CLI has answered: a meter at 0% would claim a window nobody measured.
 * Measures the account the chat runs on, and asks again when the chat's account changes.
 */
export class ClaudePlanUsageWidget extends Disposable {

	readonly domNode: HTMLElement;
	private readonly _name: HTMLElement;
	private readonly _fill: HTMLElement;
	private readonly _percent: HTMLElement;

	/** The open panel's body, re-rendered in place when a refresh answers, and the hover showing it. */
	private _details: { readonly element: HTMLElement; hover?: IHoverWidget } | undefined;
	private readonly _detailsDisposables = this._register(new DisposableStore());

	private _usage: IClaudePlanUsage | undefined;
	/** The chat's account, as its `account` configuration names it. */
	private _account = CLAUDE_DEFAULT_ACCOUNT;
	private _visible = false;
	private _refreshing = false;
	private readonly _refreshGiveUp = this._register(new MutableDisposable());

	constructor(
		private readonly _getSessionResource: () => URI | undefined,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IHoverService private readonly _hoverService: IHoverService,
		@IAgentHostUntitledProvisionalSessionService private readonly _provisionalService: IAgentHostUntitledProvisionalSessionService,
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
	) {
		super();
		this.domNode = $('.chat-plan-usage-widget', { role: 'button', tabIndex: 0, 'aria-haspopup': 'dialog' });
		dom.append(this.domNode, $(`span${ThemeIcon.asCSSSelector(Codicon.dashboard)}`));
		this._name = dom.append(this.domNode, $('span.chat-plan-usage-name'));
		const bar = dom.append(this.domNode, $('.chat-plan-usage-bar'));
		this._fill = dom.append(bar, $('.chat-plan-usage-bar-fill'));
		this._percent = dom.append(this.domNode, $('span.chat-plan-usage-percent'));
		dom.hide(this.domNode);

		this._register(_hoverService.setupManagedHover(getDefaultHoverDelegate('element'), this.domNode, () => this._getTitle()));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.CLICK, e => {
			e.stopPropagation();
			this._showDetails();
		}));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, e => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				this._showDetails();
			}
		}));

		this._register(this._agentHostService.rootState.onDidChange(state => this._update(readClaudePlanUsage(state, this._account))));
		this._register(this._agentHostService.onAgentHostStart(() => this._bindRootState()));
		// Picking another account in a chat not yet started changes its provisional configuration
		this._register(this._provisionalService.onDidChange(sessionResource => {
			if (this._visible && sessionResource.toString() === this._getSessionResource()?.toString()) {
				this._syncAccount();
			}
		}));
		// And in a started chat, its configuration on the host; read once the subscriptions have applied the change
		const accountSync = this._register(new RunOnceScheduler(() => this._syncAccount(), 0));
		this._register(this._agentHostService.onDidAction(envelope => {
			if (this._visible && (envelope.action.type === ActionType.ChatConfigChanged || envelope.action.type === ActionType.SessionConfigChanged)) {
				accountSync.schedule();
			}
		}));
		this._bindRootState();
	}

	/**
	 * Shows the meter in a Claude chat and hides it elsewhere; showing it reads the chat's account again, and asks
	 * again when the last answer is stale.
	 */
	setVisible(visible: boolean): void {
		this._visible = visible;
		if (visible) {
			this._syncAccount();
		}
		this._render();
	}

	private _bindRootState(): void {
		const state = this._agentHostService.rootState.value;
		this._update(readClaudePlanUsage(state instanceof Error ? undefined : state, this._account));
	}

	/** The account the chat runs on: the one its configuration names, else the user's own. */
	private _readAccount(): string {
		const sessionResource = this._getSessionResource();
		const account = sessionResource && getAgentHostSessionConfig(sessionResource, this._provisionalService, this._connectionsService)?.values[ClaudeSessionConfigKey.Account];
		return typeof account === 'string' && account.trim() !== '' ? account : CLAUDE_DEFAULT_ACCOUNT;
	}

	/** Shows the usage of the chat's account, asking for it when it is not known or stale. */
	private _syncAccount(): void {
		const account = this._readAccount();
		if (account !== this._account) {
			this._account = account;
			// An ask for the previous account answers for that account, not this one
			this._setRefreshing(false);
			this._bindRootState();
		}
		if (!this._usage || Date.now() - this._usage.observedAt > STALE_AFTER_MS) {
			this.refresh();
		}
	}

	/** Asks the CLI for the usage again, as after a turn ends. */
	refresh(): void {
		if (!this._visible || this._refreshing) {
			return;
		}
		this._setRefreshing(true);
		this._refreshGiveUp.value = disposableTimeout(() => this._setRefreshing(false), REFRESH_GIVE_UP_MS);
		this._agentHostService.dispatch(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: { [CLAUDE_PLAN_USAGE_REFRESH_REQUEST_KEY]: { id: generateUuid(), account: this._account } satisfies IClaudePlanUsageRequest },
		});
	}

	private _setRefreshing(refreshing: boolean): void {
		this._refreshing = refreshing;
		this.domNode.classList.toggle('refreshing', refreshing);
		if (!refreshing) {
			this._refreshGiveUp.clear();
		}
		this._renderDetails();
	}

	private _update(usage: IClaudePlanUsage | undefined): void {
		if (usage && usage.observedAt !== this._usage?.observedAt) {
			this._setRefreshing(false);
		}
		this._usage = usage;
		this._render();
	}

	private _render(): void {
		this._renderDetails();
		const usage = this._usage;
		if (!this._visible || !usage || (!usage.available && !usage.error)) {
			dom.hide(this.domNode);
			return;
		}
		dom.show(this.domNode);
		const headline = getClaudePlanUsageHeadline(usage.windows);
		this.domNode.classList.toggle('warn', !!headline && headline.utilization >= 80 && headline.utilization < 95);
		this.domNode.classList.toggle('high', !!headline && headline.utilization >= 95);
		this.domNode.classList.toggle('empty', !headline);
		if (!headline) {
			this._name.textContent = localize('claudePlanUsage.usage', "Usage");
			this._percent.textContent = '';
			this.domNode.setAttribute('aria-label', localize('claudePlanUsage.title', "Plan Usage"));
			return;
		}
		const percent = Math.round(headline.utilization);
		this._name.textContent = getShortWindowName(headline.id);
		this._fill.style.width = `${Math.min(100, Math.max(0, headline.utilization))}%`;
		this._percent.textContent = localize('claudePlanUsage.percent', "{0}%", percent);
		this.domNode.setAttribute('aria-label', localize('claudePlanUsage.ariaLabel', "{0} used: {1}%", getWindowName(headline.id), percent));
	}

	/** `5-hour limit: 42% · resets in 3h 8m` on hover, so a glance needs no click. */
	private _getTitle(): string {
		const headline = this._usage ? getClaudePlanUsageHeadline(this._usage.windows) : undefined;
		return headline ? getWindowLine(headline, Date.now()) : localize('claudePlanUsage.title', "Plan Usage");
	}

	private _showDetails(): void {
		const details: { readonly element: HTMLElement; hover?: IHoverWidget } = { element: $('.chat-plan-usage-details') };
		this._details = details;
		this._renderDetails();
		details.hover = this._hoverService.showInstantHover({
			content: details.element,
			target: this.domNode,
			appearance: { showPointer: true, compact: true },
			persistence: { hideOnHover: false, sticky: true },
			trapFocus: true,
		}, true);
		if (!details.hover) {
			this._details = undefined;
		}
	}

	private _renderDetails(): void {
		this._detailsDisposables.clear();
		if (this._details?.hover?.isDisposed) {
			this._details = undefined;
		}
		const details = this._details?.element;
		const usage = this._usage;
		if (!details) {
			return;
		}
		dom.clearNode(details);

		const header = dom.append(details, $('.chat-plan-usage-details-header'));
		const title = dom.append(header, $('span.chat-plan-usage-details-title'));
		title.textContent = localize('claudePlanUsage.title', "Plan Usage");
		const plan = usage?.subscription ? usage.subscription.charAt(0).toUpperCase() + usage.subscription.slice(1) : undefined;
		if (plan) {
			dom.append(title, $('span.chat-plan-usage-details-plan')).textContent = plan;
		}
		const refreshIcon = this._refreshing ? ThemeIcon.modify(Codicon.loading, 'spin') : Codicon.refresh;
		const refresh = dom.append(header, $(`a.chat-plan-usage-details-refresh${ThemeIcon.asCSSSelector(refreshIcon)}`, {
			role: 'button',
			tabIndex: 0,
			'aria-label': localize('claudePlanUsage.refresh', "Refresh"),
			title: localize('claudePlanUsage.refresh', "Refresh"),
		}));
		refresh.classList.toggle('disabled', this._refreshing);
		const onRefresh = (e: Event) => {
			e.preventDefault();
			e.stopPropagation();
			this.refresh();
		};
		this._detailsDisposables.add(dom.addDisposableListener(refresh, dom.EventType.CLICK, onRefresh));
		this._detailsDisposables.add(dom.addDisposableListener(refresh, dom.EventType.KEY_DOWN, e => {
			if (e.key === 'Enter' || e.key === ' ') {
				onRefresh(e);
			}
		}));

		const body = dom.append(details, $('.chat-plan-usage-details-body'));
		if (usage?.error) {
			dom.append(body, $('.chat-plan-usage-details-message.error')).textContent = usage.error;
			return;
		}
		if (!usage || usage.windows.length === 0) {
			dom.append(body, $('.chat-plan-usage-details-message')).textContent = localize('claudePlanUsage.noWindows', "Claude reported no usage limits for this account.");
			return;
		}
		const now = Date.now();
		for (const window of usage.windows) {
			const row = dom.append(body, $('.chat-plan-usage-window'));
			row.classList.toggle('warn', window.utilization >= 80 && window.utilization < 95);
			row.classList.toggle('high', window.utilization >= 95);
			const line = dom.append(row, $('.chat-plan-usage-window-line'));
			dom.append(line, $('span.chat-plan-usage-window-name')).textContent = getWindowName(window.id);
			dom.append(line, $('span.chat-plan-usage-window-percent')).textContent = localize('claudePlanUsage.percent', "{0}%", Math.round(window.utilization));
			const bar = dom.append(row, $('.chat-plan-usage-window-bar'));
			dom.append(bar, $('.chat-plan-usage-window-bar-fill')).style.width = `${Math.min(100, Math.max(0, window.utilization))}%`;
			const reset = getResetText(window.resetsAt, now);
			if (reset) {
				dom.append(row, $('.chat-plan-usage-window-reset')).textContent = reset;
			}
		}
	}
}

function getWindowName(id: string): string {
	switch (id) {
		case 'five_hour': return localize('claudePlanUsage.fiveHour', "5-hour limit");
		case 'seven_day': return localize('claudePlanUsage.sevenDay', "Weekly limit");
		case 'seven_day_opus': return localize('claudePlanUsage.sevenDayOpus', "Weekly Opus limit");
		case 'seven_day_sonnet': return localize('claudePlanUsage.sevenDaySonnet', "Weekly Sonnet limit");
		case 'seven_day_oauth_apps': return localize('claudePlanUsage.sevenDayApps', "Weekly apps limit");
		default: return id.replace(/_/g, ' ');
	}
}

function getShortWindowName(id: string): string {
	switch (id) {
		case 'five_hour': return localize('claudePlanUsage.fiveHourShort', "5h");
		case 'seven_day': return localize('claudePlanUsage.sevenDayShort', "7d");
		default: return getWindowName(id);
	}
}

/** `5-hour limit: 42% · resets in 3h 8m`, or `… · resets Thu 14:00` when the reset is a day or more away. */
function getWindowLine(window: IClaudePlanUsageWindow, now: number): string {
	const name = getWindowName(window.id);
	const percent = Math.round(window.utilization);
	const reset = getResetText(window.resetsAt, now);
	return reset
		? localize('claudePlanUsage.windowWithReset', "{0}: {1}% · {2}", name, percent, reset)
		: localize('claudePlanUsage.window', "{0}: {1}%", name, percent);
}

function getResetText(resetsAt: number | undefined, now: number): string | undefined {
	if (resetsAt === undefined) {
		return undefined;
	}
	const ms = resetsAt - now;
	if (ms <= 0) {
		return localize('claudePlanUsage.resetsNow', "resets now");
	}
	const minutes = Math.ceil(ms / 60_000);
	if (minutes < 60) {
		return localize('claudePlanUsage.resetsInMinutes', "resets in {0}m", minutes);
	}
	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		const rest = minutes % 60;
		return rest === 0
			? localize('claudePlanUsage.resetsInHours', "resets in {0}h", hours)
			: localize('claudePlanUsage.resetsInHoursMinutes', "resets in {0}h {1}m", hours, rest);
	}
	const at = new Date(resetsAt);
	const day = at.toLocaleDateString(undefined, { weekday: 'short' });
	const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
	return localize('claudePlanUsage.resetsAt', "resets {0} {1}", day, time);
}
