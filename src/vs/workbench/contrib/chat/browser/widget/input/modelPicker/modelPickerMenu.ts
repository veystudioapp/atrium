/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SubmenuAction, toAction } from '../../../../../../../base/common/actions.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../../../base/common/themables.js';
import { IStringDictionary } from '../../../../../../../base/common/collections.js';
import { onUnexpectedError } from '../../../../../../../base/common/errors.js';
import { localize } from '../../../../../../../nls.js';
import { ActionListItemKind, IActionListItem } from '../../../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../../../platform/actionWidget/browser/actionWidget.js';
import { ILanguageModelChatMetadataAndIdentifier, IModelConfigurationAccess } from '../../../../common/languageModels.js';
import { IModelPickerDelegate } from './modelPickerActionItem.js';
import { getModelConfigChoices, getModelConfigProperty, getModelConfigValueLabel, MODEL_CONFIG_GROUP_EFFORT, setModelConfigValues } from './modelPickerModelConfig.js';

interface IModelMenuItem {
	readonly checked: boolean;
	readonly run: () => void;
}

/** Rows placed below the models, after a separator. */
export interface IModelPickerMenuOptions {
	/** Models listed apart from the rest, such as one that follows another configuration. */
	readonly isTrailingModel?: (model: ILanguageModelChatMetadataAndIdentifier) => boolean;
	/** A short line under a trailing model's name. */
	readonly getTrailingModelDetail?: (model: ILanguageModelChatMetadataAndIdentifier) => string | undefined;
	/** Commands such as reloading the model list. */
	readonly footerActions?: readonly { readonly label: string; readonly icon: ThemeIcon; readonly run: () => void }[];
}

/**
 * Shows a compact model menu: one row per model with the selected model's
 * effort level on the right, and the effort levels in each row's submenu.
 * Activating a row selects its model; picking a level selects both.
 */
export function showModelPickerMenu(
	actionWidgetService: IActionWidgetService,
	anchor: HTMLElement,
	delegate: IModelPickerDelegate,
	configurationAccess: IModelConfigurationAccess,
	options: IModelPickerMenuOptions = {},
): void {
	if (actionWidgetService.isVisible) {
		actionWidgetService.hide();
		return;
	}

	const current = delegate.currentModel.get();
	const select = (model: ILanguageModelChatMetadataAndIdentifier, values?: IStringDictionary<unknown>) => {
		if (model.identifier !== current?.identifier) {
			delegate.setModel(model);
		}
		if (values) {
			setModelConfigValues(model, configurationAccess, values).catch(onUnexpectedError);
		}
	};

	const toItem = (model: ILanguageModelChatMetadataAndIdentifier, detail?: string): IActionListItem<IModelMenuItem> => {
		const checked = model.identifier === current?.identifier;
		const effort = getModelConfigProperty(model, configurationAccess, MODEL_CONFIG_GROUP_EFFORT);
		const levels = effort && !effort.schema.readOnly
			? getModelConfigChoices(effort).filter(choice => !choice.unavailable).map(choice => toAction({
				id: `chat.modelPickerMenu.effort.${String(choice.value)}`,
				label: choice.label,
				checked: checked && choice.checked,
				run: () => select(model, { [effort.key]: choice.value }),
			}))
			: [];
		return {
			kind: ActionListItemKind.Action,
			label: model.metadata.name,
			detail,
			description: checked && effort?.value !== undefined ? getModelConfigValueLabel(effort.schema, effort.value) : undefined,
			group: { title: '', icon: checked ? Codicon.check : Codicon.blank },
			submenuActions: levels.length
				? [new SubmenuAction('chat.modelPickerMenu.effort', effort?.schema.title ?? localize('chat.modelPickerMenu.effort', "Effort"), levels)]
				: undefined,
			item: { checked, run: () => select(model) },
		};
	};

	const models = delegate.getModels().filter(model => model.metadata.isUserSelectable !== false);
	const trailing = models.filter(model => options.isTrailingModel?.(model));
	const items = models.filter(model => !trailing.includes(model)).map(model => toItem(model));
	if (trailing.length) {
		items.push({ kind: ActionListItemKind.Separator, label: '' }, ...trailing.map(model => toItem(model, options.getTrailingModelDetail?.(model))));
	}
	if (options.footerActions?.length) {
		items.push({ kind: ActionListItemKind.Separator, label: '' }, ...options.footerActions.map(action => ({
			kind: ActionListItemKind.Action,
			label: action.label,
			group: { title: '', icon: action.icon },
			item: { checked: false, run: action.run },
		})));
	}

	anchor.setAttribute('aria-expanded', 'true');
	actionWidgetService.show('chatModelPickerMenu', false, items, {
		onSelect: item => {
			actionWidgetService.hide();
			item.run();
		},
		onHide: () => anchor.setAttribute('aria-expanded', 'false'),
	}, anchor, undefined, [], {
		getAriaLabel: item => item.description && typeof item.description === 'string'
			? localize('chat.modelPickerMenu.item', "{0}, {1}", item.label ?? '', item.description)
			: item.label ?? '',
		getWidgetAriaLabel: () => localize('chat.modelPickerMenu.title', "Model"),
	}, { minWidth: 240, hideDefaultKeybindingTooltip: true });
}
