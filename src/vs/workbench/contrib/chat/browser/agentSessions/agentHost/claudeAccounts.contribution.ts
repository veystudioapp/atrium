/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../../../base/common/async.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { CLAUDE_DEFAULT_ACCOUNT, ClaudeAccountsSettingId, isValidClaudeApiBaseUrl, type IClaudeAccount, type IClaudeAccountApi } from '../../../../../../platform/agentHost/common/claudeSessionConfigKeys.js';
import { CLAUDE_ACCOUNT_STATUSES_REFRESH_REQUEST_KEY, readClaudeAccountStatuses, type IClaudeAccountStatuses } from '../../../../../../platform/agentHost/common/meta/claudeAccountStatuses.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ROOT_STATE_URI } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import type { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { IQuickInputService, type IQuickInputButton, type IQuickPickItem, type IQuickPickSeparator } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { ITerminalService } from '../../../../terminal/browser/terminal.js';

const CLAUDE_CATEGORY = localize2('claude.category', "Claude");

/**
 * Where the configuration directories of the accounts added here go, one per account, under the app's own folder in
 * the home directory (`~/.atrium`). Named after the account when it is added, and kept on a rename: the directory
 * holds the account's sign-in, and the chats on the account name it.
 */
const ACCOUNTS_DIRECTORY = 'claude-accounts';

/** How long the account list waits for the agent host to answer before it stops showing that it is asking. */
const STATUSES_GIVE_UP_MS = 30_000;

/** The services the account commands work with, taken from the accessor before anything is awaited. */
interface IAccountServices {
	readonly quickInputService: IQuickInputService;
	readonly configurationService: IConfigurationService;
	readonly dialogService: IDialogService;
	readonly terminalService: ITerminalService;
	readonly pathService: IPathService;
	readonly productService: IProductService;
	readonly agentHostService: IAgentHostService;
}

function getAccountServices(accessor: ServicesAccessor): IAccountServices {
	return {
		quickInputService: accessor.get(IQuickInputService),
		configurationService: accessor.get(IConfigurationService),
		dialogService: accessor.get(IDialogService),
		terminalService: accessor.get(ITerminalService),
		pathService: accessor.get(IPathService),
		productService: accessor.get(IProductService),
		agentHostService: accessor.get(IAgentHostService),
	};
}

function getAccounts(configurationService: IConfigurationService): IClaudeAccount[] {
	const accounts = configurationService.getValue<unknown>(ClaudeAccountsSettingId);
	return Array.isArray(accounts)
		? accounts.filter((account): account is IClaudeAccount => typeof account?.name === 'string' && typeof account?.configDir === 'string')
		: [];
}

function setAccounts(configurationService: IConfigurationService, accounts: readonly IClaudeAccount[]): Promise<void> {
	return configurationService.updateValue(ClaudeAccountsSettingId, accounts, ConfigurationTarget.USER);
}

/** A configuration directory, under `~`, for an account called `name` in `parent`, which none of `accounts` has yet. */
function getAccountConfigDir(name: string, parent: string, accounts: readonly IClaudeAccount[]): string {
	const base = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'account';
	const taken = new Set(accounts.map(account => account.configDir));
	let configDir = `${parent}/${base}`;
	for (let i = 2; taken.has(configDir); i++) {
		configDir = `${parent}/${base}-${i}`;
	}
	return configDir;
}

/**
 * Opens a terminal that runs Claude Code's own login for `account`, or for the user's own `claude` where it is
 * `undefined`, so that the password never passes through the window.
 */
async function signIn({ terminalService, pathService }: IAccountServices, account: IClaudeAccount | undefined): Promise<void> {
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

/** Asks for the name of a new account, which none of `accounts` has yet. */
async function askNewAccountName({ quickInputService }: IAccountServices, accounts: readonly IClaudeAccount[], title: string, prompt: string): Promise<string | undefined> {
	const name = await quickInputService.input({
		title,
		prompt,
		placeHolder: localize('claude.addAccount.placeholder', "Work, Personal, Team..."),
		validateInput: async value => {
			const trimmed = value.trim();
			if (!trimmed) {
				return localize('claude.addAccount.empty', "Enter a name for the account.");
			}
			return accounts.some(account => account.name === trimmed) ? localize('claude.addAccount.taken', "There is already an account called {0}.", trimmed) : undefined;
		},
	});
	return name?.trim() || undefined;
}

/** A new account called `name`, with a configuration directory of its own under the app's folder. */
function createAccount({ productService }: IAccountServices, name: string, accounts: readonly IClaudeAccount[], api?: IClaudeAccountApi): IClaudeAccount {
	const configDir = getAccountConfigDir(name, `~/${productService.dataFolderName}/${ACCOUNTS_DIRECTORY}`, accounts);
	return api ? { name, configDir, api } : { name, configDir };
}

/** Asks for the name of a new account, lists it and signs in to it. */
async function addAccount(services: IAccountServices): Promise<void> {
	const accounts = getAccounts(services.configurationService);
	const name = await askNewAccountName(services, accounts, localize('claude.addAccount.title', "Add Claude Account"), localize('claude.addAccount.prompt', "Name the account, then sign in to it in the terminal that opens."));
	if (!name) {
		return;
	}
	const account = createAccount(services, name, accounts);
	await setAccounts(services.configurationService, [...accounts, account]);
	await signIn(services, account);
}

/**
 * Asks for an API account's endpoint, key and models, then lists the account and has the agent host keep its key:
 * a new account where `account` is `undefined`, else a change to `account`, whose key is kept unless another is typed.
 * The key never reaches the settings: only the local agent host can keep it, readable by the user alone.
 */
async function editApiAccount(services: IAccountServices, account: IClaudeAccount | undefined): Promise<void> {
	const { quickInputService, configurationService, dialogService, agentHostService } = services;
	if (!agentHostService.setClaudeAccountApiKey) {
		await dialogService.error(localize('claude.apiAccount.unavailable', "API accounts are only available with the local agent host."));
		return;
	}
	const accounts = getAccounts(configurationService);
	const title = account
		? localize('claude.editApiAccount.title', "Edit API Account {0}", account.name)
		: localize('claude.addApiAccount.title', "Add Claude API Account");
	const name = account?.name ?? await askNewAccountName(services, accounts, title, localize('claude.addApiAccount.prompt', "Name the account, then give the endpoint it reaches and its key."));
	if (!name) {
		return;
	}
	const baseUrl = (await quickInputService.input({
		title,
		prompt: localize('claude.apiAccount.baseUrl.prompt', "The Anthropic-compatible endpoint, as its provider documents it for Claude Code."),
		placeHolder: 'https://api.z.ai/api/anthropic',
		value: account?.api?.baseUrl,
		validateInput: async value => isValidClaudeApiBaseUrl(value) ? undefined : localize('claude.apiAccount.baseUrl.invalid', "Enter an https URL, or an http URL to this machine."),
	}))?.trim();
	if (!baseUrl) {
		return;
	}
	const apiKey = await quickInputService.input({
		title,
		password: true,
		prompt: account
			? localize('claude.apiAccount.key.promptKeep', "The API key. Leave it empty to keep the current one.")
			: localize('claude.apiAccount.key.prompt', "The API key, sent to the endpoint as a Bearer token. It is kept on this machine, readable by you alone."),
		validateInput: async value => account || value.trim() ? undefined : localize('claude.apiAccount.key.empty', "Enter the API key."),
	});
	if (apiKey === undefined) {
		return;
	}
	const model = await quickInputService.input({
		title,
		prompt: localize('claude.apiAccount.model.prompt', "The model the endpoint serves in place of Claude's Opus and Sonnet. Leave it empty where the endpoint maps Claude's model names itself."),
		placeHolder: 'glm-4.6',
		value: account?.api?.model,
	});
	if (model === undefined) {
		return;
	}
	const fastModel = await quickInputService.input({
		title,
		prompt: localize('claude.apiAccount.fastModel.prompt', "The model for Claude's background calls in place of Haiku. Leave it empty to use the main model."),
		placeHolder: model.trim() || 'glm-4.5-air',
		value: account?.api?.fastModel,
	});
	if (fastModel === undefined) {
		return;
	}

	const api: IClaudeAccountApi = {
		baseUrl,
		...(model.trim() ? { model: model.trim() } : {}),
		...(fastModel.trim() ? { fastModel: fastModel.trim() } : {}),
	};
	const edited = account ? { ...account, api } : createAccount(services, name, accounts, api);
	if (apiKey.trim()) {
		await agentHostService.setClaudeAccountApiKey(edited.configDir, apiKey.trim());
	}
	await setAccounts(configurationService, account
		? accounts.map(other => other.configDir === account.configDir ? edited : other)
		: [...accounts, edited]);
}

/** Signs in to `account`, or for an API account, edits its endpoint and key. */
function signInOrEdit(services: IAccountServices, account: IClaudeAccount | undefined): Promise<void> {
	return account?.api ? editApiAccount(services, account) : signIn(services, account);
}

/** Asks for a new name for `account`. */
async function renameAccount({ quickInputService, configurationService }: IAccountServices, account: IClaudeAccount): Promise<void> {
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

/** Takes `account` off the list once the user confirms; an API account's key is deleted with it. */
async function removeAccount({ configurationService, dialogService, agentHostService }: IAccountServices, account: IClaudeAccount): Promise<void> {
	const { confirmed } = await dialogService.confirm({
		message: localize('claude.removeAccount.confirm', "Remove the Claude account {0}?", account.name),
		detail: account.api
			? localize('claude.removeAccount.detailApi', "New chats can no longer run on it, and its API key is deleted. Its chats are kept.")
			: localize('claude.removeAccount.detail', "New chats can no longer run on it. Its chats and its sign-in in {0} are kept.", account.configDir),
		primaryButton: localize({ key: 'claude.removeAccount.button', comment: ['&& denotes a mnemonic'] }, "&&Remove"),
	});
	if (confirmed) {
		await setAccounts(configurationService, getAccounts(configurationService).filter(other => other.configDir !== account.configDir));
		if (account.api) {
			await agentHostService.setClaudeAccountApiKey?.(account.configDir, undefined);
		}
	}
}

/** Lets the user pick one of the accounts, with `placeholder` above them. */
async function pickAccount({ quickInputService, configurationService, dialogService }: IAccountServices, placeholder: string, options?: { readonly includeDefault?: boolean }): Promise<{ readonly account: IClaudeAccount | undefined } | undefined> {
	const accounts = getAccounts(configurationService);
	const items: (IQuickPickItem & { readonly account: IClaudeAccount | undefined })[] = [
		...(options?.includeDefault ? [{ label: localize('claude.account.default', "This Account"), description: localize('claude.account.defaultDescription', "The account your own claude is signed in to"), account: undefined }] : []),
		...accounts.map(account => ({ label: account.name, description: account.api?.baseUrl ?? account.configDir, account })),
	];
	if (items.length === 0) {
		await dialogService.info(localize('claude.account.none', "There are no Claude accounts yet."), localize('claude.account.noneDetail', "Add one with the Claude: Add Account command."));
		return undefined;
	}
	const picked = await quickInputService.pick(items, { placeHolder: placeholder });
	return picked && { account: picked.account };
}

/** A row of the account list: an account, `undefined` standing for the user's own, or the row that adds one. */
interface IAccountListItem extends IQuickPickItem {
	readonly id: string;
	readonly account?: IClaudeAccount;
	readonly add?: 'signIn' | 'api';
}

const signInButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.signIn), tooltip: localize('claude.showAccounts.signIn', "Sign In") };
const editApiButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.key), tooltip: localize('claude.showAccounts.editApi', "Edit Endpoint and Key") };
const renameButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.edit), tooltip: localize('claude.showAccounts.rename', "Rename") };
const removeButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.trash), tooltip: localize('claude.showAccounts.remove', "Remove") };
const refreshButton: IQuickInputButton = { iconClass: ThemeIcon.asClassName(Codicon.refresh), tooltip: localize('claude.showAccounts.refresh', "Check Sign-In Status Again") };

/** What the account list says about whom an account is signed in to, from what the agent host last answered. */
function describeStatus(statuses: IClaudeAccountStatuses | undefined, key: string, asking: boolean): string {
	const status = statuses?.statuses[key];
	if (!status) {
		return asking
			? `$(${Codicon.loading.id}~spin) ${localize('claude.showAccounts.checking', "Checking sign-in...")}`
			: `$(${Codicon.question.id}) ${localize('claude.showAccounts.unknown', "Sign-in status not known")}`;
	}
	if (status.apiBaseUrl) {
		return status.loggedIn
			? `$(${Codicon.key.id}) ${localize('claude.showAccounts.apiKey', "API key")}`
			: `$(${Codicon.circleSlash.id}) ${localize('claude.showAccounts.apiNoKey', "No API key")}`;
	}
	if (!status.loggedIn) {
		return `$(${Codicon.circleSlash.id}) ${localize('claude.showAccounts.signedOut', "Not signed in")}`;
	}
	const who = status.email ?? localize('claude.showAccounts.signedInAnonymous', "Signed in");
	const text = status.subscriptionType ? localize('claude.showAccounts.signedInWithPlan', "{0} · {1}", who, status.subscriptionType) : who;
	return `$(${Codicon.passFilled.id}) ${text}`;
}

/**
 * Lists the user's own account and every other one with whom each is signed in to, asking the agent host again on
 * opening. Each row signs in on accept and renames or removes from its buttons, after which the list shows again.
 */
async function showAccounts(services: IAccountServices): Promise<void> {
	const { quickInputService, configurationService, agentHostService } = services;
	const store = new DisposableStore();
	const picker = store.add(quickInputService.createQuickPick<IAccountListItem>({ useSeparators: true }));
	picker.title = localize('claude.showAccounts.title', "Claude Accounts");
	picker.placeholder = localize('claude.showAccounts.placeholder', "Pick an account to sign in to it, or to edit its endpoint and key");
	picker.matchOnDescription = true;
	picker.matchOnDetail = true;
	picker.buttons = [refreshButton];

	const rootState = agentHostService.rootState.value;
	let statuses = readClaudeAccountStatuses(rootState instanceof Error ? undefined : rootState);
	let asking = false;

	const render = () => {
		const activeId = picker.activeItems[0]?.id;
		const accounts = getAccounts(configurationService);
		const items: (IAccountListItem | IQuickPickSeparator)[] = [
			{
				id: CLAUDE_DEFAULT_ACCOUNT,
				label: localize('claude.account.default', "This Account"),
				description: describeStatus(statuses, CLAUDE_DEFAULT_ACCOUNT, asking),
				detail: localize('claude.account.defaultDescription', "The account your own claude is signed in to"),
				buttons: [signInButton],
			},
			...accounts.map((account): IAccountListItem => ({
				id: account.configDir,
				label: account.name,
				description: describeStatus(statuses, account.configDir, asking),
				detail: account.api ? `${account.api.baseUrl}${account.api.model ? ` · ${account.api.model}` : ''}` : account.configDir,
				account,
				buttons: [account.api ? editApiButton : signInButton, renameButton, removeButton],
			})),
			{ type: 'separator' },
			{ id: 'add', label: `$(${Codicon.add.id}) ${localize('claude.showAccounts.add', "Add Account...")}`, add: 'signIn' },
			{ id: 'addApi', label: `$(${Codicon.key.id}) ${localize('claude.showAccounts.addApi', "Add API Account...")}`, add: 'api' },
		];
		picker.items = items;
		const active = picker.items.find((item): item is IAccountListItem => item.type !== 'separator' && item.id === activeId);
		if (active) {
			picker.activeItems = [active];
		}
	};

	const giveUp = store.add(new MutableDisposable());
	const setAsking = (value: boolean) => {
		asking = value;
		picker.busy = value;
		giveUp.value = value ? disposableTimeout(() => setAsking(false), STATUSES_GIVE_UP_MS) : undefined;
		render();
	};
	const ask = () => {
		setAsking(true);
		agentHostService.dispatch(ROOT_STATE_URI, {
			type: ActionType.RootConfigChanged,
			config: { [CLAUDE_ACCOUNT_STATUSES_REFRESH_REQUEST_KEY]: generateUuid() },
		});
	};

	store.add(agentHostService.rootState.onDidChange(state => {
		const next = readClaudeAccountStatuses(state);
		if (next && next.observedAt !== statuses?.observedAt) {
			statuses = next;
			setAsking(false);
		}
	}));
	store.add(configurationService.onDidChangeConfiguration(e => {
		if (e.affectsConfiguration(ClaudeAccountsSettingId)) {
			render();
		}
	}));

	// What runs once the list has closed, such as an account's rename, after which the list shows again
	let next: (() => Promise<void>) | undefined;
	const runAfterHiding = (action: () => Promise<void>) => {
		next = action;
		picker.hide();
	};
	store.add(picker.onDidTriggerButton(button => {
		if (button === refreshButton) {
			ask();
		}
	}));
	store.add(picker.onDidTriggerItemButton(({ item, button }) => {
		const account = item.account;
		if (button === signInButton) {
			runAfterHiding(() => signIn(services, account));
		} else if (account && button === editApiButton) {
			runAfterHiding(async () => {
				await editApiAccount(services, account);
				await showAccounts(services);
			});
		} else if (account && button === renameButton) {
			runAfterHiding(async () => {
				await renameAccount(services, account);
				await showAccounts(services);
			});
		} else if (account && button === removeButton) {
			runAfterHiding(async () => {
				await removeAccount(services, account);
				await showAccounts(services);
			});
		}
	}));
	store.add(picker.onDidAccept(() => {
		const item = picker.selectedItems[0];
		const account = item?.account;
		if (item?.add === 'signIn') {
			runAfterHiding(() => addAccount(services));
		} else if (item?.add === 'api' || account?.api) {
			runAfterHiding(async () => {
				await editApiAccount(services, account);
				await showAccounts(services);
			});
		} else if (item) {
			runAfterHiding(() => signIn(services, account));
		}
	}));

	const hidden = new Promise<void>(resolve => store.add(picker.onDidHide(() => resolve())));
	ask();
	picker.show();
	await hidden;
	store.dispose();
	await next?.();
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'claude.showAccounts',
			title: localize2('claude.showAccounts', "Show Accounts"),
			category: CLAUDE_CATEGORY,
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return showAccounts(getAccountServices(accessor));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'claude.addAccount',
			title: localize2('claude.addAccount', "Add Account..."),
			category: CLAUDE_CATEGORY,
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return addAccount(getAccountServices(accessor));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'claude.addApiAccount',
			title: localize2('claude.addApiAccount', "Add API Account..."),
			category: CLAUDE_CATEGORY,
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): Promise<void> {
		return editApiAccount(getAccountServices(accessor), undefined);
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
		const services = getAccountServices(accessor);
		const picked = await pickAccount(services, localize('claude.signInToAccount.placeholder', "Pick the account to sign in to"), { includeDefault: true });
		if (picked) {
			await signInOrEdit(services, picked.account);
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
		const services = getAccountServices(accessor);
		const picked = await pickAccount(services, localize('claude.renameAccount.placeholder', "Pick the account to rename"));
		if (picked?.account) {
			await renameAccount(services, picked.account);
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
		const services = getAccountServices(accessor);
		const picked = await pickAccount(services, localize('claude.removeAccount.placeholder', "Pick the account to remove"));
		if (picked?.account) {
			await removeAccount(services, picked.account);
		}
	}
});
