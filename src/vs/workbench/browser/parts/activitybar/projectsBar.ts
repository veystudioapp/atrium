/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/projectsBar.css';
import { $, addDisposableListener, append, clearNode, EventHelper, EventType, getWindow } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { HoverStyle } from '../../../../base/browser/ui/hover/hover.js';
import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import { toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { IProjectsService } from '../../../services/projects/common/projects.js';
import { IWorkspaceEditingService } from '../../../services/workspaces/common/workspaceEditing.js';
import { ADD_ROOT_FOLDER_COMMAND_ID } from '../../actions/workspaceCommands.js';

/** The number of avatar colors, `--project-avatar-color-0` and on in `media/projectsBar.css`. */
const AVATAR_COLOR_COUNT = 6;

/** The letter that stands for a project in its avatar: the first letter or digit of its name. */
function getAvatarLetter(name: string): string {
	const match = /[\p{L}\p{N}]/u.exec(name);
	return match ? match[0].toLocaleUpperCase() : '?';
}

/** The color of the avatar of a project, the same for its folder every time. */
function getAvatarColorIndex(project: IWorkspaceFolder): number {
	const key = project.uri.toString();
	let hash = 0;
	for (let i = 0; i < key.length; i++) {
		hash = (hash * 31 + key.charCodeAt(i)) | 0;
	}
	return Math.abs(hash) % AVATAR_COLOR_COUNT;
}

/**
 * The projects of the window, as a column of avatars in the activity bar, with the active one marked and a button to
 * add a project after them. Selecting an avatar makes its project the active one.
 */
export class ProjectsBar extends Disposable {

	readonly element: HTMLElement;

	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	/** Fires when the height the bar wants changes, as projects come and go. */
	readonly onDidChangeHeight = this._onDidChangeHeight.event;

	private readonly renderDisposables = this._register(new DisposableStore());
	private projectCount = 0;

	constructor(
		/** The height of an avatar's row, the same as an entry of the activity bar. */
		private readonly itemSize: number,
		/** The gap between two rows. */
		private readonly itemGap: number,
		@IProjectsService private readonly projectsService: IProjectsService,
		@IHoverService private readonly hoverService: IHoverService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IWorkspaceEditingService private readonly workspaceEditingService: IWorkspaceEditingService,
		@ILabelService private readonly labelService: ILabelService,
	) {
		super();

		this.element = $('.projects-bar', { role: 'tablist', 'aria-label': localize('projects', "Projects"), 'aria-orientation': 'vertical' });
		this.element.style.setProperty('--projects-bar-item-size', `${itemSize}px`);
		this.element.style.setProperty('--projects-bar-item-gap', `${itemGap}px`);

		this._register(autorun(reader => {
			const projects = this.projectsService.projects.read(reader);
			const activeProject = this.projectsService.activeProject.read(reader);
			this.render(projects, activeProject);
		}));
	}

	/** The height that shows every project and the add button without scrolling. */
	getPreferredHeight(): number {
		const rows = this.projectCount + 1;
		return rows * this.itemSize + (rows - 1) * this.itemGap;
	}

	/** Limits the bar to the given height; it scrolls past it. */
	layout(maxHeight: number): void {
		this.element.style.maxHeight = `${Math.max(0, maxHeight)}px`;
	}

	private render(projects: readonly IWorkspaceFolder[], activeProject: IWorkspaceFolder | undefined): void {
		this.renderDisposables.clear();
		clearNode(this.element);

		for (const project of projects) {
			this.renderProject(project, project === activeProject, projects.length);
		}
		this.renderAddButton();

		if (this.projectCount !== projects.length) {
			this.projectCount = projects.length;
			this._onDidChangeHeight.fire();
		}
	}

	private renderProject(project: IWorkspaceFolder, active: boolean, projectCount: number): void {
		const item = append(this.element, $('.project-item', {
			role: 'tab',
			tabIndex: active ? 0 : -1,
			'aria-selected': String(active),
			'aria-label': project.name,
		}));
		item.classList.toggle('active', active);
		const avatar = append(item, $('.project-avatar'));
		avatar.textContent = getAvatarLetter(project.name);
		avatar.style.backgroundColor = `var(--project-avatar-color-${getAvatarColorIndex(project)})`;

		const select = () => this.projectsService.setActiveProject(project.uri);
		this.renderDisposables.add(addDisposableListener(item, EventType.CLICK, select));
		this.renderDisposables.add(addDisposableListener(item, EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
				EventHelper.stop(e, true);
				select();
			} else if (event.equals(KeyCode.DownArrow) || event.equals(KeyCode.UpArrow)) {
				EventHelper.stop(e, true);
				const sibling = event.equals(KeyCode.DownArrow) ? item.nextElementSibling : item.previousElementSibling;
				(sibling as HTMLElement | null)?.focus();
			}
		}));
		this.renderDisposables.add(addDisposableListener(item, EventType.CONTEXT_MENU, e => {
			EventHelper.stop(e, true);
			this.contextMenuService.showContextMenu({
				getAnchor: () => new StandardMouseEvent(getWindow(item), e),
				getActions: () => [
					toAction({
						id: 'workbench.action.projects.remove',
						label: localize('removeProject', "Remove Project from Window"),
						enabled: projectCount > 1,
						run: () => this.workspaceEditingService.removeFolders([project.uri]),
					}),
				],
			});
		}));
		this.renderDisposables.add(this.hoverService.setupDelayedHover(item, () => ({
			content: `${project.name}\n${this.labelService.getUriLabel(project.uri, { noPrefix: true })}`,
			style: HoverStyle.Pointer,
			position: { hoverPosition: HoverPosition.RIGHT },
			persistence: { hideOnKeyDown: true },
		}), { groupId: 'projects-bar' }));
	}

	private renderAddButton(): void {
		const label = localize('addProject', "Add Project...");
		const item = append(this.element, $('.project-item.add-project', { role: 'button', tabIndex: 0, 'aria-label': label }));
		append(item, $('.project-avatar' + ThemeIcon.asCSSSelector(Codicon.add)));

		const add = () => this.commandService.executeCommand(ADD_ROOT_FOLDER_COMMAND_ID);
		this.renderDisposables.add(addDisposableListener(item, EventType.CLICK, add));
		this.renderDisposables.add(addDisposableListener(item, EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
				EventHelper.stop(e, true);
				add();
			} else if (event.equals(KeyCode.UpArrow)) {
				EventHelper.stop(e, true);
				(item.previousElementSibling as HTMLElement | null)?.focus();
			}
		}));
		this.renderDisposables.add(this.hoverService.setupDelayedHover(item, {
			content: label,
			style: HoverStyle.Pointer,
			position: { hoverPosition: HoverPosition.RIGHT },
		}, { groupId: 'projects-bar' }));
	}
}
