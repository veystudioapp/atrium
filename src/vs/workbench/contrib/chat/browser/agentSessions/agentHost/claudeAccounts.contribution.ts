/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { joinPath } from '../../../../../../base/common/resources.js';
import { localize, localize2 } from '../../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { ClaudeAccountsSettingId, type IClaudeAccount } from '../../../../../../platform/agentHost/common/claudeSessionConfigKeys.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import type { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { ITerminalService } from '../../../../terminal/browser/terminal.js';

const CLAUDE_CATEGORY = localize2('claude.category', "Claude");

/** Where the configuration directories of the accounts added here go, one per account, under the home directory. */
const ACCOUNTS_DIRECTORY = '.claude-accounts';

function getAccounts(configurationService: IConfigurationService): IClaudeAccount[] {
	const accounts = configurationService.getValue<unknown>(ClaudeAccountsSettingId);
	return Array.isArray(accounts)
		? accounts.filter((account): account is IClaudeAccount => typeof account?.name === 'string' && typeof account?.configDir === 'string')
		: [];
}

function setAccounts(configurationService: IConfigurationService, accounts: readonly IClaudeAccount[]): Promise<void> {
	return configurationService.updateValue(ClaudeAccountsSettingId, accounts, ConfigurationTarget.USER);
}

/** A directory name for an account called `name`, which none of `accounts` has yet. */
function getAccountDirectoryName(name: string, accounts: readonly IClaudeAccount[]): string {
	const base = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'account';
	const taken = new Set(accounts.map(account => account.configDir));
	let directoryName = base;
	for (let i = 2; taken.has(`~/${ACCOUNTS_DIRECTORY}/${directoryName}`); i++) {
		directoryName = `${base}-${i}`;
	}
	return directoryName;
}

/**
 * Opens a terminal that runs Claude Code's own login for `account`, or for the user's own `claude` where it is
 * `undefined`, so that the password never passes through the window.
 */
async function signIn(terminalService: ITerminalService, pathService: IPathService, account: IClaudeAccount | undefined): Promise<void> {
	let configDir: string | undefined;
	if (account) {
		const home = await pathService.userHome();
		const listed = account.configDir.trim();
		configDir = listed === '~' ? home.fsPath
			: listed.startsWith('~/') ? joinPath(home, listed.slice(2)).fsPath
				: listed;
	}
	const terminal = await terminalService.createTerminal({
		config: {
			name: account
				? localize('claude.signIn.terminalName', "Claude Sign-In: {0}", account.name)
				: localize('claude.signIn.terminalNameDefault', "Claude Sign-In"),
			...(configDir ? { env: { CLAUDE_CONFIG_DIR: configDir } } : {}),
		},
	});
	terminalService.setActiveInstance(terminal);
	await terminalService.revealActiveTerminal();
	await terminal.processReady;
	// The account's directory is created by the login and completed by the agent host when a chat first runs on it
	await terminal.sendText('claude auth login', true);
}

/** Lets the user pick one of the accounts, with `placeholder` above them. */
async function pickAccount(quickInputService: IQuickInputService, configurationService: IConfigurationService, dialogService: IDialogService, placeholder: string, options?: { readonly includeDefault?: boolean }): Promise<{ readonly account: IClaudeAccount | undefined } | undefined> {
	const accounts = getAccounts(configurationService);
	const items: (IQuickPickItem & { readonly account: IClaudeAccount | undefined })[] = [
		...(options?.includeDefault ? [{ label: localize('claude.account.default', "This Account"), description: localize('claude.account.defaultDescription', "The account your own claude is signed in to"), account: undefined }] : []),
		...accounts.map(account => ({ label: account.name, description: account.configDir, account })),
	];
	if (items.length === 0) {
		await dialogService.info(localize('claude.account.none', "There are no Claude accounts yet."), localize('claude.account.noneDetail', "Add one with the Claude: Add Account command."));
		return undefined;
	}
	const picked = await quickInputService.pick(items, { placeHolder: placeholder });
	return picked && { account: picked.account };
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'claude.addAccount',
			title: localize2('claude.addAccount', "Add Account..."),
			category: CLAUDE_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const configurationService = accessor.get(IConfigurationService);
		const terminalService = accessor.get(ITerminalService);
		const pathService = accessor.get(IPathService);
		const accounts = getAccounts(configurationService);

		const name = (await quickInputService.input({
			title: localize('claude.addAccount.title', "Add Claude Account"),
			prompt: localize('claude.addAccount.prompt', "Name the account, then sign in to it in the terminal that opens."),
			placeHolder: localize('claude.addAccount.placeholder', "Work, Personal, Team..."),
			validateInput: async value => {
				const trimmed = value.trim();
				if (!trimmed) {
					return localize('claude.addAccount.empty', "Enter a name for the account.");
				}
				return accounts.some(account => account.name === trimmed) ? localize('claude.addAccount.taken', "There is already an account called {0}.", trimmed) : undefined;
			},
		}))?.trim();
		if (!name) {
			return;
		}

		const account: IClaudeAccount = { name, configDir: `~/${ACCOUNTS_DIRECTORY}/${getAccountDirectoryName(name, accounts)}` };
		await setAccounts(configurationService, [...accounts, account]);
		await signIn(terminalService, pathService, account);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'claude.signInToAccount',
			title: localize2('claude.signInToAccount', "Sign In to Account..."),
			category: CLAUDE_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const terminalService = accessor.get(ITerminalService);
		const pathService = accessor.get(IPathService);
		const picked = await pickAccount(accessor.get(IQuickInputService), accessor.get(IConfigurationService), accessor.get(IDialogService), localize('claude.signInToAccount.placeholder', "Pick the account to sign in to"), { includeDefault: true });
		if (picked) {
			await signIn(terminalService, pathService, picked.account);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'claude.renameAccount',
			title: localize2('claude.renameAccount', "Rename Account..."),
			category: CLAUDE_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const configurationService = accessor.get(IConfigurationService);
		const picked = await pickAccount(quickInputService, configurationService, accessor.get(IDialogService), localize('claude.renameAccount.placeholder', "Pick the account to rename"));
		const account = picked?.account;
		if (!account) {
			return;
		}
		const accounts = getAccounts(configurationService);
		const name = (await quickInputService.input({
			title: localize('claude.renameAccount.title', "Rename Claude Account"),
			value: account.name,
			validateInput: async value => {
				const trimmed = value.trim();
				if (!trimmed) {
					return localize('claude.addAccount.empty', "Enter a name for the account.");
				}
				return accounts.some(other => other.name === trimmed && other.configDir !== account.configDir) ? localize('claude.addAccount.taken', "There is already an account called {0}.", trimmed) : undefined;
			},
		}))?.trim();
		if (name && name !== account.name) {
			await setAccounts(configurationService, accounts.map(other => other.configDir === account.configDir ? { ...other, name } : other));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'claude.removeAccount',
			title: localize2('claude.removeAccount', "Remove Account..."),
			category: CLAUDE_CATEGORY,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		const dialogService = accessor.get(IDialogService);
		const picked = await pickAccount(accessor.get(IQuickInputService), configurationService, dialogService, localize('claude.removeAccount.placeholder', "Pick the account to remove"));
		const account = picked?.account;
		if (!account) {
			return;
		}
		const { confirmed } = await dialogService.confirm({
			message: localize('claude.removeAccount.confirm', "Remove the Claude account {0}?", account.name),
			detail: localize('claude.removeAccount.detail', "New chats can no longer run on it. Its chats and its sign-in in {0} are kept.", account.configDir),
			primaryButton: localize({ key: 'claude.removeAccount.button', comment: ['&& denotes a mnemonic'] }, "&&Remove"),
		});
		if (confirmed) {
			await setAccounts(configurationService, getAccounts(configurationService).filter(other => other.configDir !== account.configDir));
		}
	}
});
