/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { getDefaultHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { disposableTimeout } from '../../../../../../base/common/async.js';
import { Disposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { CLAUDE_PLAN_USAGE_REFRESH_REQUEST_KEY, getClaudePlanUsageHeadline, readClaudePlanUsage, type IClaudePlanUsage, type IClaudePlanUsageWindow } from '../../../../../../platform/agentHost/common/claudePlanUsage.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ROOT_STATE_URI } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';

/** A usage this old is asked again when the meter is shown; a turn ending asks regardless. */
const STALE_AFTER_MS = 60_000;

/** An ask that gets no answer stops counting as in flight after this, so a click can ask again. */
const REFRESH_GIVE_UP_MS = 30_000;

/**
 * The composer's meter of the claude.ai plan's rate limits: the five-hour window (or the fullest one) as a percent and
 * a bar, every window with its reset in the hover. Shown in Claude chats only. Clicking asks the CLI again.
 */
export class ClaudePlanUsageWidget extends Disposable {

	readonly domNode: HTMLElement;
	private readonly _label: HTMLElement;
	private readonly _fill: HTMLElement;

	private _usage: IClaudePlanUsage | undefined;
	private _visible = false;
	private _refreshing = false;
	private readonly _refreshGiveUp = this._register(new MutableDisposable());

	constructor(
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@IHoverService hoverService: IHoverService,
	) {
		super();
		this.domNode = dom.$('.chat-plan-usage-widget', { role: 'button', tabIndex: 0 });
		const bar = dom.append(this.domNode, dom.$('.chat-plan-usage-bar'));
		this._fill = dom.append(bar, dom.$('.chat-plan-usage-bar-fill'));
		this._label = dom.append(this.domNode, dom.$('span.chat-plan-usage-label'));
		dom.hide(this.domNode);

		this._register(hoverService.setupManagedHover(getDefaultHoverDelegate('element'), this.domNode, () => this._getHoverText()));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.CLICK, e => {
			e.stopPropagation();
			this.refresh();
		}));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, e => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				this.refresh();
			}
		}));

		const bindRootState = () => {
			const state = this._agentHostService.rootState.value;
			this._update(readClaudePlanUsage(state instanceof Error ? undefined : state));
		};
		this._register(this._agentHostService.rootState.onDidChange(state => this._update(readClaudePlanUsage(state))));
		this._register(this._agentHostService.onAgentHostStart(bindRootState));
		bindRootState();
	}

	/** Shows the meter in a Claude chat and hides it elsewhere; showing it asks again when the last answer is stale. */
	setVisible(visible: boolean): void {
		this._visible = visible;
		if (visible && (!this._usage || Date.now() - this._usage.observedAt > STALE_AFTER_MS)) {
			this.refresh();
		}
		this._render();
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
			config: { [CLAUDE_PLAN_USAGE_REFRESH_REQUEST_KEY]: generateUuid() },
		});
	}

	private _setRefreshing(refreshing: boolean): void {
		this._refreshing = refreshing;
		this.domNode.classList.toggle('refreshing', refreshing);
		if (!refreshing) {
			this._refreshGiveUp.clear();
		}
	}

	private _update(usage: IClaudePlanUsage | undefined): void {
		if (usage && usage.observedAt !== this._usage?.observedAt) {
			this._setRefreshing(false);
		}
		this._usage = usage;
		this._render();
	}

	private _render(): void {
		const headline = this._usage?.available ? getClaudePlanUsageHeadline(this._usage.windows) : undefined;
		if (!this._visible || !headline) {
			dom.hide(this.domNode);
			return;
		}
		dom.show(this.domNode);
		const percent = Math.round(headline.utilization);
		this._label.textContent = localize('claudePlanUsage.label', "{0} {1}%", getShortWindowName(headline.id), percent);
		this._fill.style.width = `${percent}%`;
		this.domNode.classList.toggle('warn', headline.utilization >= 80 && headline.utilization < 95);
		this.domNode.classList.toggle('high', headline.utilization >= 95);
		this.domNode.setAttribute('aria-label', localize('claudePlanUsage.ariaLabel', "{0} used: {1}%", getWindowName(headline.id), percent));
	}

	private _getHoverText(): string {
		const usage = this._usage;
		if (!usage) {
			return '';
		}
		const now = Date.now();
		const lines: string[] = [];
		const plan = usage.subscription ? usage.subscription.charAt(0).toUpperCase() + usage.subscription.slice(1) : undefined;
		lines.push(plan ? localize('claudePlanUsage.titleWithPlan', "Claude {0} Plan Usage", plan) : localize('claudePlanUsage.title', "Claude Plan Usage"));
		for (const window of usage.windows) {
			lines.push(getWindowLine(window, now));
		}
		if (usage.error) {
			lines.push(usage.error);
		}
		lines.push(localize('claudePlanUsage.clickToRefresh', "Click to refresh"));
		return lines.join('\n');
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
