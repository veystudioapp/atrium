/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatContextUsageDetails.css';
import * as dom from '../../../../../../base/browser/dom.js';
import { toAction, type IAction } from '../../../../../../base/common/actions.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, type IObservable } from '../../../../../../base/common/observable.js';
import { localize } from '../../../../../../nls.js';
import { IMenuService, MenuId } from '../../../../../../platform/actions/common/actions.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchButtonBar } from '../../../../../../platform/actions/browser/buttonbar.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { getActionBarActions } from '../../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { formatCopilotCreditsLabel, type IChatContextUsageCategory } from '../../../common/chatService/chatService.js';
import type { IChatWidget } from '../../chat.js';

const $ = dom.$;

const COMPACT_AGENT_HOST_CONVERSATION_ACTION_ID = 'workbench.action.chat.compactAgentHostConversation';

export interface IChatContextUsagePromptTokenDetail {
	category: string;
	label: string;
	percentageOfPrompt: number;
}

export interface IChatContextUsageData {
	usedTokens: number;
	completionTokens: number;
	totalContextWindow: number;
	percentage: number;
	outputBufferPercentage?: number;
	promptTokenDetails?: readonly IChatContextUsagePromptTokenDetail[];
	sessionCost?: number;
	/** Whether `totalContextWindow` is where the conversation gets compacted, rather than the whole window. */
	autoCompact?: boolean;
	/** What fills the window, row by row, as the agent reports it. */
	categories?: readonly IChatContextUsageCategory[];
}

/**
 * Detailed widget that shows context usage breakdown.
 * Displayed when the user clicks on the ChatContextUsageIcon.
 */
export class ChatContextUsageDetails extends Disposable {

	readonly domNode: HTMLElement;

	private readonly sessionCostSection: HTMLElement;
	private readonly sessionCostValue: HTMLElement;
	private readonly quotaItem: HTMLElement;
	private readonly percentageLabel: HTMLElement;
	private readonly tokenCountLabel: HTMLElement;
	private readonly progressFill: HTMLElement;
	private readonly outputBufferFill: HTMLElement;
	private readonly outputBufferLegend: HTMLElement;
	private readonly tokenDetailsContainer: HTMLElement;
	private readonly warningMessage: HTMLElement;
	private readonly actionsSection: HTMLElement;
	/** The sections of the generic layout, hidden when the agent lists what fills its window. */
	private readonly standardSections: HTMLElement[];
	private readonly breakdownSection: HTMLElement;

	constructor(
		private _chatWidget: IChatWidget | undefined,
		private readonly _dataObservable: IObservable<IChatContextUsageData | undefined>,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IMenuService private readonly menuService: IMenuService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
	) {
		super();

		this.domNode = $('.chat-context-usage-details');

		// What fills the window, row by row, when the agent reports it (see `_renderBreakdown`)
		this.breakdownSection = this.domNode.appendChild($('.context-breakdown'));
		this.breakdownSection.style.display = 'none';

		// Top-level header
		const topHeader = this.domNode.appendChild($('div.header'));
		topHeader.textContent = localize('sessionInfo', "Session Info");

		// Session cost section (hidden until cost data is available)
		this.sessionCostSection = this.domNode.appendChild($('.session-cost-section'));
		this.sessionCostSection.style.display = 'none';
		const sessionCostRow = this.sessionCostSection.appendChild($('.session-cost-row'));
		const sessionCostLabel = sessionCostRow.appendChild($('span.session-cost-label'));
		sessionCostLabel.textContent = localize('sessionCost', "Session Cost");
		this.sessionCostValue = sessionCostRow.appendChild($('span.session-cost-value'));

		// Quota indicator — using same structure as ChatStatusDashboard
		this.quotaItem = this.domNode.appendChild($('.quota-indicator'));

		// Context Window header
		const header = this.domNode.insertBefore($('div.header'), this.quotaItem);
		header.textContent = localize('contextWindow', "Context Window");

		// Quota label row with token count + percentage
		const quotaLabel = this.quotaItem.appendChild($('.quota-label'));
		this.tokenCountLabel = quotaLabel.appendChild($('span'));
		this.percentageLabel = quotaLabel.appendChild($('span.quota-value'));

		// Progress bar
		const progressBar = this.quotaItem.appendChild($('.quota-bar'));
		this.progressFill = progressBar.appendChild($('.quota-bit'));
		this.outputBufferFill = progressBar.appendChild($('.quota-bit.output-buffer'));

		// Output buffer legend (shown only when outputBuffer is provided)
		this.outputBufferLegend = this.quotaItem.appendChild($('.output-buffer-legend'));
		this.outputBufferLegend.appendChild($('.output-buffer-swatch'));
		const legendLabel = this.outputBufferLegend.appendChild($('span'));
		legendLabel.textContent = localize('outputReserved', "Reserved for response");
		this.outputBufferLegend.style.display = 'none';

		// Token details container (for category breakdown)
		this.tokenDetailsContainer = this.domNode.appendChild($('.token-details-container'));

		// Warning message (shown when usage is high)
		this.warningMessage = this.domNode.appendChild($('div.description'));
		this.warningMessage.textContent = localize('qualityWarning', "Quality may decline as limit nears.");
		this.warningMessage.style.display = 'none';

		this.standardSections = [topHeader, this.sessionCostSection, header, this.quotaItem, this.tokenDetailsContainer, this.warningMessage];

		// Actions section with button bar
		this.actionsSection = this.domNode.appendChild($('.actions-section'));
		const buttonBarContainer = this.actionsSection.appendChild($('.button-bar-container'));
		const buttonBar = this._register(this.instantiationService.createInstance(WorkbenchButtonBar, buttonBarContainer, {
			buttonConfigProvider: () => ({ isSecondary: true })
		}));

		// Listen to menu changes to show/hide actions section
		const menu = this._register(this.menuService.createMenu(MenuId.ChatContextUsageActions, this.contextKeyService));
		const updateActions = () => {
			const actions = getActionBarActions(menu.getActions({ shouldForwardArgs: true }), () => true);
			const primaryActions = actions.primary.map(action => this.withActionContext(action));
			const secondaryActions = actions.secondary.map(action => this.withActionContext(action));
			buttonBar.update(primaryActions, secondaryActions);
			this.actionsSection.style.display = primaryActions.length > 0 || secondaryActions.length > 0 ? '' : 'none';
		};
		this._register(menu.onDidChange(updateActions));
		updateActions();

		this._register(autorun(reader => {
			const data = this._dataObservable.read(reader);
			// Re-render when the usage data changes; keep the last-rendered DOM when data becomes undefined.
			if (data) {
				this._render(data);
			}
		}));
	}

	setChatWidget(widget: IChatWidget): void {
		this._chatWidget = widget;
	}

	private withActionContext(action: IAction): IAction {
		// Only the workbench-owned compact action can receive the in-memory widget.
		// Extension-contributed commands must stay argument-free because widgets are not serializable across the extension host boundary.
		if (action.id !== COMPACT_AGENT_HOST_CONVERSATION_ACTION_ID) {
			return action;
		}

		return toAction({
			id: action.id,
			label: action.label,
			tooltip: action.tooltip,
			class: action.class,
			enabled: action.enabled,
			checked: action.checked,
			run: () => action.run(this._chatWidget),
		});
	}

	private _render(data: IChatContextUsageData): void {
		const breakdown = data.categories?.length ? data.categories : undefined;
		this.breakdownSection.style.display = breakdown ? '' : 'none';
		for (const section of this.standardSections) {
			section.style.display = breakdown ? 'none' : '';
		}
		if (breakdown) {
			this._renderBreakdown(data, breakdown);
			return;
		}

		const { percentage, usedTokens, totalContextWindow, outputBufferPercentage, promptTokenDetails, sessionCost } = data;

		// Update session cost — hide section when no cost data is available
		if (typeof sessionCost === 'number' && sessionCost > 0) {
			this.sessionCostValue.textContent = formatCopilotCreditsLabel(sessionCost);
			this.sessionCostSection.style.display = '';
		} else {
			this.sessionCostSection.style.display = 'none';
		}

		// Update token count and percentage — reflects actual usage only
		this.tokenCountLabel.textContent = localize(
			'tokenCount',
			"{0} / {1} tokens",
			this.formatTokenCount(usedTokens, 1),
			this.formatTokenCount(totalContextWindow, 0)
		);
		this.percentageLabel.textContent = localize('quotaDisplay', "{0}%", Math.min(100, percentage).toFixed(0));

		// Progress bar: actual usage fill + remaining reserved output fill
		const usageBarWidth = Math.max(0, Math.min(100, percentage));
		this.progressFill.style.width = `${usageBarWidth}%`;

		if (outputBufferPercentage !== undefined && outputBufferPercentage > 0) {
			// Clamp so the reserve never overflows the bar
			this.outputBufferFill.style.width = `${Math.max(0, Math.min(100 - usageBarWidth, outputBufferPercentage))}%`;
			this.outputBufferFill.style.display = '';
			this.outputBufferLegend.style.display = '';
		} else {
			this.outputBufferFill.style.width = '0';
			this.outputBufferFill.style.display = 'none';
			this.outputBufferLegend.style.display = 'none';
		}

		// Color classes based on actual usage percentage
		this.quotaItem.classList.remove('warning', 'error');
		if (percentage >= 90) {
			this.quotaItem.classList.add('error');
		} else if (percentage >= 75) {
			this.quotaItem.classList.add('warning');
		}

		// Render token details breakdown if available
		this.renderTokenDetails(promptTokenDetails, percentage);

		// Show/hide warning message
		this.warningMessage.style.display = percentage >= 75 ? '' : 'none';
	}

	/**
	 * How much room is left and what fills the window, in the rows `/context` prints: largest first, with the tool
	 * schemas that are listed but not loaded after the rest, since they are not what fills the window.
	 */
	private _renderBreakdown(data: IChatContextUsageData, categories: readonly IChatContextUsageCategory[]): void {
		dom.clearNode(this.breakdownSection);

		const { usedTokens, totalContextWindow, percentage } = data;
		const summary = this.breakdownSection.appendChild($('.context-breakdown-summary'));
		summary.textContent = data.autoCompact
			? localize('contextBreakdown.leftBeforeCompact', "{0} left before auto-compacting · {1} of {2} used", formatCompactTokens(Math.max(0, totalContextWindow - usedTokens)), formatCompactTokens(usedTokens), formatCompactTokens(totalContextWindow))
			: localize('contextBreakdown.usedOf', "{0} used of {1} · auto-compact is off", formatCompactTokens(usedTokens), formatCompactTokens(totalContextWindow));

		const rows = this.breakdownSection.appendChild($('.context-breakdown-rows'));
		const sorted = [...categories].sort((a, b) => Number(isDeferred(a)) - Number(isDeferred(b)) || b.tokens - a.tokens);
		for (const category of sorted) {
			const row = rows.appendChild($('.context-breakdown-row'));
			row.classList.toggle('deferred', isDeferred(category));
			const swatch = row.appendChild($('span.context-breakdown-swatch'));
			swatch.style.backgroundColor = categoryColor(category);
			row.appendChild($('span.context-breakdown-name')).textContent = category.name;
			row.appendChild($('span.context-breakdown-tokens')).textContent = formatCompactTokens(category.tokens);
		}

		// Once compaction is close, say what is cheaper than letting it happen
		if (data.autoCompact && percentage >= 80) {
			this.breakdownSection.appendChild($('.context-breakdown-hint')).textContent = localize('contextBreakdown.hint', "Compacting summarizes the whole conversation, which is a chat's most expensive single call. If the next thing is a new task, a new chat is cheaper.");
		}
	}

	private formatTokenCount(count: number, decimals: number): string {
		// Use M when count is >= 1M, or when K representation would round to 1000K
		const mThreshold = 1000000 - 500 * Math.pow(10, -decimals);

		if (count >= mThreshold) {
			return `${(count / 1000000).toFixed(decimals)}M`;
		} else if (count >= 1000) {
			return `${(count / 1000).toFixed(decimals)}K`;
		}
		return count.toString();
	}

	private renderTokenDetails(details: readonly IChatContextUsagePromptTokenDetail[] | undefined, contextWindowPercentage: number): void {
		// Clear previous content
		dom.clearNode(this.tokenDetailsContainer);

		if (!details || details.length === 0) {
			this.tokenDetailsContainer.style.display = 'none';
			return;
		}

		this.tokenDetailsContainer.style.display = '';

		// Group details by category
		const categoryMap = new Map<string, { label: string; percentageOfPrompt: number }[]>();
		let totalPercentage = 0;

		for (const detail of details) {
			const existing = categoryMap.get(detail.category) || [];
			existing.push({ label: detail.label, percentageOfPrompt: detail.percentageOfPrompt });
			categoryMap.set(detail.category, existing);
			totalPercentage += detail.percentageOfPrompt;
		}

		// Add uncategorized if percentages don't sum to 100%
		if (totalPercentage < 100) {
			const uncategorizedPercentage = 100 - totalPercentage;
			categoryMap.set(localize('uncategorized', "Uncategorized"), [
				{ label: localize('other', "Other"), percentageOfPrompt: uncategorizedPercentage }
			]);
		}

		// Render each category
		for (const [category, items] of categoryMap) {
			// Filter out items with 0% usage
			const visibleItems = items.filter(item => {
				const contextRelativePercentage = (item.percentageOfPrompt / 100) * contextWindowPercentage;
				return contextRelativePercentage >= 0.05; // Show if at least 0.1% when rounded
			});

			if (visibleItems.length === 0) {
				continue;
			}

			const categorySection = this.tokenDetailsContainer.appendChild($('.token-category'));

			// Category header
			const categoryHeader = categorySection.appendChild($('.token-category-header'));
			categoryHeader.textContent = category;

			// Category items
			for (const item of visibleItems) {
				const itemRow = categorySection.appendChild($('.token-detail-item'));

				const itemLabel = itemRow.appendChild($('.token-detail-label'));
				itemLabel.textContent = item.label;

				// Calculate percentage relative to context window
				// E.g., if context window is at 10% and item uses 10% of prompt, show 1%
				const contextRelativePercentage = (item.percentageOfPrompt / 100) * contextWindowPercentage;

				const itemValue = itemRow.appendChild($('.token-detail-value'));
				itemValue.textContent = `${contextRelativePercentage.toFixed(1)}%`;
			}
		}
	}

	focus(): void {
		this.domNode.focus();
	}
}

/** A token count as `/context` prints it: one decimal below a hundred (`7.3k`), none above (`100k`). */
function formatCompactTokens(tokens: number): string {
	const scaled = (value: number) => value >= 100 ? String(Math.round(value)) : value.toFixed(1);
	if (tokens >= 1_000_000) {
		return `${scaled(tokens / 1_000_000)}M`;
	}
	if (tokens >= 1_000) {
		return `${scaled(tokens / 1_000)}k`;
	}
	return String(Math.round(tokens));
}

/** Whether a row is tool schemas that are listed but not loaded, so it does not count against the window. */
function isDeferred(category: IChatContextUsageCategory): boolean {
	return category.kind === 'deferred';
}

/**
 * The color a row's swatch draws in. The agent's own colors are its terminal theme's names, so rows are matched on
 * their identifier, or their name when there is none, and anything unknown draws in a neutral tone.
 */
function categoryColor(category: IChatContextUsageCategory): string {
	const key = (category.id ?? category.name).toLowerCase();
	if (key.includes('message')) {
		return 'var(--vscode-charts-orange)';
	}
	if (key.includes('tool')) {
		return 'var(--vscode-charts-purple)';
	}
	if (key.includes('skill')) {
		return 'var(--vscode-charts-green)';
	}
	if (key.includes('memory')) {
		return 'var(--vscode-charts-blue)';
	}
	if (key.includes('agent')) {
		return 'var(--vscode-charts-yellow)';
	}
	if (key.includes('system') || key.includes('prompt')) {
		return 'var(--vscode-terminal-ansiCyan)';
	}
	return 'var(--vscode-descriptionForeground)';
}
