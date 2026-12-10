/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';

/**
 * On the first launch (macOS only), puts the `<applicationName>` shell command
 * in PATH so files can be opened from a terminal, e.g. `atrium index.ts`.
 * Installs silently when `/usr/local/bin` is writable, otherwise asks the user
 * once before prompting for administrator privileges.
 */
class ShellCommandAutoInstallContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.shellCommandAutoInstall';

	private static readonly ATTEMPTED_STORAGE_KEY = 'shellCommand.autoInstallAttempted';

	constructor(
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@INotificationService private readonly notificationService: INotificationService,
		@ICommandService private readonly commandService: ICommandService,
		@IProductService private readonly productService: IProductService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		if (
			!isMacintosh ||
			!this.environmentService.isBuilt || // `bin/code` only exists in packaged builds
			this.environmentService.isExtensionDevelopment ||
			this.environmentService.enableSmokeTestDriver ||
			this.storageService.getBoolean(ShellCommandAutoInstallContribution.ATTEMPTED_STORAGE_KEY, StorageScope.APPLICATION, false)
		) {
			return;
		}

		// Mark first so we never nag again, whatever the outcome
		this.storageService.store(ShellCommandAutoInstallContribution.ATTEMPTED_STORAGE_KEY, true, StorageScope.APPLICATION, StorageTarget.MACHINE);

		this.install().catch(error => this.logService.error('[shellCommand] auto install failed', error));
	}

	private async install(): Promise<void> {
		const command = this.productService.applicationName;
		const result = await this.nativeHostService.tryInstallShellCommandWithoutPrivileges();
		this.logService.info(`[shellCommand] auto install of '${command}': ${result}`);

		switch (result) {
			case 'installed':
				this.notificationService.info(localize('shellCommandInstalled', "Shell command '{0}' installed in PATH. Open files from a terminal with `{0} <file>`.", command));
				break;
			case 'requiresPrivileges':
				this.notificationService.prompt(
					Severity.Info,
					localize('shellCommandInstallPrompt', "Install the '{0}' shell command in PATH to open files from a terminal (`{0} <file>`)? This needs administrator privileges.", command),
					[{
						label: localize('install', "Install"),
						run: () => this.commandService.executeCommand('workbench.action.installCommandLine')
					}]
				);
				break;
			case 'alreadyInstalled':
				break;
		}
	}
}

registerWorkbenchContribution2(ShellCommandAutoInstallContribution.ID, ShellCommandAutoInstallContribution, WorkbenchPhase.Eventually);
