/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AccountInfo } from '@anthropic-ai/claude-agent-sdk';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { isAbsolute, join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import type { URI } from '../../../../base/common/uri.js';
import type { ILogService } from '../../../log/common/log.js';
import { platformRootSchema } from '../../common/agentHostSchema.js';
import type { IClaudeAccountStatus } from '../../common/meta/claudeAccountStatuses.js';
import { AgentHostClaudeAccountsConfigKey, CLAUDE_ACCOUNT_API_KEY_FILE, CLAUDE_DEFAULT_ACCOUNT, ClaudeSessionConfigKey, isValidClaudeApiBaseUrl, type IClaudeAccount, type IClaudeAccountApi } from '../../common/claudeSessionConfigKeys.js';
import type { IAgentConfigurationService } from '../agentConfigurationService.js';
import { resolveUserClaudeExecutable } from './claudeSdkOptions.js';
import { claudeConfigTarget } from './claudeSessionPermissionMode.js';

/** The accounts the client lists, as the root configuration holds them; malformed entries are left out. */
export function readClaudeAccounts(configurationService: IAgentConfigurationService): readonly IClaudeAccount[] {
	const accounts = configurationService.getRootValue(platformRootSchema, AgentHostClaudeAccountsConfigKey);
	return Array.isArray(accounts)
		? accounts.filter(account => typeof account?.name === 'string' && typeof account?.configDir === 'string' && account.configDir.trim() !== '')
		: [];
}

/** A configuration directory as the account lists it, absolute: `~` stands for the home directory. */
export function expandClaudeConfigDir(configDir: string): string {
	const trimmed = configDir.trim();
	if (trimmed === '~') {
		return homedir();
	}
	if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
		return join(homedir(), trimmed.slice(2));
	}
	return isAbsolute(trimmed) ? trimmed : join(homedir(), trimmed);
}

/** The configuration directory of the user's own `claude`: `CLAUDE_CONFIG_DIR` where set, else `~/.claude`. */
function defaultClaudeConfigDir(): string {
	return process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude');
}

/**
 * What an account's directory shares with the user's own: everything but the login. `projects` holds the transcripts,
 * which the SDK lists and reads from the user's own directory alone, so a chat on another account would otherwise
 * be missing from the list and could not be reopened. The rest are the user's settings, instructions and extensions,
 * which a chat should have whichever account it runs on.
 */
const SHARED_CONFIG_ENTRIES = ['projects', 'settings.json', 'CLAUDE.md', 'agents', 'commands', 'skills', 'plugins', 'output-styles'];

const preparedDirectories = new Map<string, Promise<void>>();

/**
 * Makes `configDir` an account directory: creates it, and links each of {@link SHARED_CONFIG_ENTRIES} to the user's
 * own directory where it has none of its own. An empty `projects` directory, such as one a login created, is replaced
 * by the link; one with transcripts in it is kept, and its chats then do not show. Done once per directory and process.
 */
export function prepareClaudeAccountDirectory(configDir: string, logService: ILogService): Promise<void> {
	let prepared = preparedDirectories.get(configDir);
	if (!prepared) {
		prepared = doPrepareClaudeAccountDirectory(configDir, logService).catch(err => {
			preparedDirectories.delete(configDir);
			logService.warn(`[Claude] Could not prepare the account directory ${configDir}`, err);
		});
		preparedDirectories.set(configDir, prepared);
	}
	return prepared;
}

async function doPrepareClaudeAccountDirectory(configDir: string, logService: ILogService): Promise<void> {
	const sharedDir = defaultClaudeConfigDir();
	if (configDir === sharedDir) {
		return;
	}
	await fs.mkdir(configDir, { recursive: true });
	await fs.mkdir(join(sharedDir, 'projects'), { recursive: true });
	for (const entry of SHARED_CONFIG_ENTRIES) {
		const source = join(sharedDir, entry);
		const target = join(configDir, entry);
		const sourceStat = await fs.stat(source).catch(() => undefined);
		if (!sourceStat) {
			continue;
		}
		const targetStat = await fs.lstat(target).catch(() => undefined);
		if (targetStat?.isDirectory() && entry === 'projects' && (await fs.readdir(target)).length === 0) {
			await fs.rmdir(target);
		} else if (targetStat) {
			if (entry === 'projects' && !targetStat.isSymbolicLink()) {
				logService.warn(`[Claude] ${target} has transcripts of its own: chats on this account are not listed`);
			}
			continue;
		}
		await fs.symlink(source, target, sourceStat.isDirectory() ? (isWindows ? 'junction' : 'dir') : 'file');
	}
}

/**
 * The configuration directory of the account a chat runs on, as it is picked now: that of the account the chat picked,
 * or `undefined` for the user's own account.
 */
export function readClaudeAccountConfigDir(configurationService: IAgentConfigurationService, owner: URI, chat: URI): string | undefined {
	const account = configurationService.getChatConfigValues(claudeConfigTarget(owner, chat))?.[ClaudeSessionConfigKey.Account];
	if (typeof account !== 'string' || account === CLAUDE_DEFAULT_ACCOUNT || account.trim() === '') {
		return undefined;
	}
	return expandClaudeConfigDir(account);
}

/** What `claude` is launched with to run on an account. */
export interface IClaudeAccountLaunch {
	/** `CLAUDE_CONFIG_DIR`, prepared to run in; `undefined` for the user's own account. */
	readonly configDir: string | undefined;
	/** The environment an API account's endpoint is reached with; empty for an account that signs in. */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** The model an API account's endpoint serves, in place of the chat's Claude model. */
	readonly model: string | undefined;
}

/** How a chat launches `claude` on the account it picked. */
export async function resolveClaudeAccountLaunch(configurationService: IAgentConfigurationService, owner: URI, chat: URI, logService: ILogService): Promise<IClaudeAccountLaunch> {
	const configDir = readClaudeAccountConfigDir(configurationService, owner, chat);
	if (!configDir) {
		return { configDir: undefined, env: {}, model: undefined };
	}
	await prepareClaudeAccountDirectory(configDir, logService);
	const api = findClaudeAccountApi(configurationService, configDir);
	const env = api ? await getClaudeAccountApiEnv(configDir, api) : {};
	return { configDir, env, model: api?.model?.trim() || undefined };
}

/** The endpoint of the account whose directory is `configDir`, absolute or as listed, when it is an API account. */
export function findClaudeAccountApi(configurationService: IAgentConfigurationService, configDir: string): IClaudeAccountApi | undefined {
	const expanded = expandClaudeConfigDir(configDir);
	const api = readClaudeAccounts(configurationService).find(account => expandClaudeConfigDir(account.configDir) === expanded)?.api;
	return api && typeof api.baseUrl === 'string' && isValidClaudeApiBaseUrl(api.baseUrl) ? api : undefined;
}

/** The key of the API account whose directory is `configDir`, or `undefined` when it has none. */
async function readClaudeAccountApiKey(configDir: string): Promise<string | undefined> {
	const key = await fs.readFile(join(expandClaudeConfigDir(configDir), CLAUDE_ACCOUNT_API_KEY_FILE), 'utf8').catch(() => undefined);
	return key?.trim() || undefined;
}

/**
 * Keeps `apiKey` as the key of the API account whose directory is `configDir`, readable by the user alone, or forgets
 * it for `undefined`. The directory itself is made readable by the user alone too, before the key is written into it.
 */
export async function writeClaudeAccountApiKey(configDir: string, apiKey: string | undefined): Promise<void> {
	const directory = expandClaudeConfigDir(configDir);
	const file = join(directory, CLAUDE_ACCOUNT_API_KEY_FILE);
	if (apiKey === undefined) {
		await fs.rm(file, { force: true });
		return;
	}
	await fs.mkdir(directory, { recursive: true, mode: 0o700 });
	await fs.chmod(directory, 0o700);
	// Written aside and renamed over, so a key never sits in a file anybody else could read, even for a moment
	const temporary = `${file}.${process.pid}.tmp`;
	await fs.writeFile(temporary, apiKey.trim(), { mode: 0o600 });
	await fs.rename(temporary, file);
	clearClaudeAccountStatus(configDir);
}

/**
 * The environment `claude` reaches an API account's endpoint with: the base URL, the key as `ANTHROPIC_AUTH_TOKEN` (a
 * `Bearer` header, which is what these endpoints document), and the models Claude's names resolve to, since `sonnet`
 * means nothing to a server that serves `glm-4.6`. A key or token the user's own environment carries is taken out, so
 * that it is never sent to a server that is not Anthropic's.
 */
async function getClaudeAccountApiEnv(configDir: string, api: IClaudeAccountApi): Promise<Record<string, string | undefined>> {
	const env: Record<string, string | undefined> = {
		ANTHROPIC_BASE_URL: api.baseUrl.trim().replace(/\/+$/, ''),
		ANTHROPIC_AUTH_TOKEN: await readClaudeAccountApiKey(configDir),
		ANTHROPIC_API_KEY: undefined,
		CLAUDE_CODE_OAUTH_TOKEN: undefined,
	};
	const model = api.model?.trim();
	const fastModel = api.fastModel?.trim() || model;
	if (model) {
		env.ANTHROPIC_MODEL = model;
		env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
		env.ANTHROPIC_DEFAULT_SONNET_MODEL = model;
	}
	if (fastModel) {
		env.ANTHROPIC_DEFAULT_HAIKU_MODEL = fastModel;
		env.ANTHROPIC_SMALL_FAST_MODEL = fastModel;
	}
	return env;
}

/** How long a status stays fresh: a login rarely changes while someone picks an account. */
const ACCOUNT_STATUS_TTL = 60_000;
/** How long a chat's configuration waits for an account's first status, after which it shows without it. */
const ACCOUNT_STATUS_WAIT = 3_000;

const accountStatuses = new Map<string, { readonly time: number; readonly status: Promise<IClaudeAccountStatus | undefined> }>();

/** An account whose status is asked: its directory as listed, or {@link CLAUDE_DEFAULT_ACCOUNT}, and its endpoint. */
export type ClaudeAccountStatusTarget = Pick<IClaudeAccount, 'configDir' | 'api'>;

/** Forgets the status of the account whose directory is `configDir`, such as once its key changed. */
function clearClaudeAccountStatus(configDir: string): void {
	const expanded = expandClaudeConfigDir(configDir);
	for (const key of accountStatuses.keys()) {
		if (key !== CLAUDE_DEFAULT_ACCOUNT && expandClaudeConfigDir(key) === expanded) {
			accountStatuses.delete(key);
		}
	}
}

/**
 * Whom each account is signed in as, by its configuration directory: what was last known, asked again in the
 * background once stale. An account never asked about is waited for, but only briefly; `undefined` stands for an
 * account whose status is not known (yet).
 */
export async function getClaudeAccountStatuses(targets: readonly ClaudeAccountStatusTarget[]): Promise<ReadonlyMap<string, IClaudeAccountStatus | undefined>> {
	const now = Date.now();
	const result = new Map<string, IClaudeAccountStatus | undefined>();
	await Promise.all(targets.map(async target => {
		const configDir = target.configDir;
		const cached = accountStatuses.get(configDir);
		const fresh = cached && now - cached.time < ACCOUNT_STATUS_TTL;
		const asked = fresh ? cached.status : askClaudeAccountStatus(target);
		if (!fresh) {
			accountStatuses.set(configDir, { time: now, status: asked });
		}
		// A stale answer serves while the new one is asked for
		const previous = cached && !fresh ? cached.status : undefined;
		const timeout = new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), ACCOUNT_STATUS_WAIT));
		result.set(configDir, await Promise.race([asked, previous ?? timeout]));
	}));
	return result;
}

/**
 * Whom each account is signed in as, by its configuration directory or {@link CLAUDE_DEFAULT_ACCOUNT} for the user's
 * own, asked again now rather than served from what was last known, such as after one signs in. Waits for every answer.
 */
export async function refreshClaudeAccountStatuses(targets: readonly ClaudeAccountStatusTarget[]): Promise<ReadonlyMap<string, IClaudeAccountStatus | undefined>> {
	const now = Date.now();
	const result = new Map<string, IClaudeAccountStatus | undefined>();
	await Promise.all(targets.map(async target => {
		const asked = askClaudeAccountStatus(target);
		accountStatuses.set(target.configDir, { time: now, status: asked });
		result.set(target.configDir, await asked);
	}));
	return result;
}

/**
 * Asks `claude auth status` in the account's directory, or in the user's own configuration for
 * {@link CLAUDE_DEFAULT_ACCOUNT}. An API account signs nobody in: it is ready once it has a key.
 */
async function askClaudeAccountStatus({ configDir, api }: ClaudeAccountStatusTarget): Promise<IClaudeAccountStatus | undefined> {
	if (api && configDir !== CLAUDE_DEFAULT_ACCOUNT) {
		return { loggedIn: !!await readClaudeAccountApiKey(configDir), apiBaseUrl: api.baseUrl };
	}
	const executable = await resolveUserClaudeExecutable();
	if (!executable) {
		return undefined;
	}
	return new Promise(resolve => {
		const env = configDir === CLAUDE_DEFAULT_ACCOUNT ? process.env : { ...process.env, CLAUDE_CONFIG_DIR: expandClaudeConfigDir(configDir) };
		execFile(executable, ['auth', 'status'], { env, timeout: 15_000 }, (_error, stdout) => {
			// `auth status` exits non-zero while signed out, and still prints its answer
			try {
				const parsed = JSON.parse(stdout) as { loggedIn?: unknown; email?: unknown; subscriptionType?: unknown };
				resolve({
					loggedIn: parsed.loggedIn === true,
					email: typeof parsed.email === 'string' ? parsed.email : undefined,
					subscriptionType: typeof parsed.subscriptionType === 'string' ? parsed.subscriptionType : undefined,
				});
			} catch {
				resolve(undefined);
			}
		});
	});
}

/**
 * Whether the SDK's own account report describes a Claude setup that can serve
 * requests on the user's own credentials — the rule that gates the model
 * catalog. Only the SDK can answer
 * honestly: a `claude login` credential lives in the macOS keychain, invisible
 * to `process.env` and `~/.claude/settings.json` alike.
 *
 * The two branches must NOT be collapsed. `apiProvider` reports `'firstParty'`
 * even for an empty home directory, so it is a presence signal for nobody — it
 * is consulted only to spot a *third-party* backend (Bedrock, Vertex, a
 * gateway), whose credential fields the SDK documents as absent because auth is
 * external. Requiring a credential field there would lock every one of them out.
 *
 * Says *configured*, not *working*: verifying would cost a billable request per
 * check, and the failure being fixed here is genuinely set-up users locked out.
 */
export function isClaudeAccountSetUp(account: AccountInfo | undefined): boolean {
	if (!account) {
		return false;
	}
	if (account.apiProvider !== undefined && account.apiProvider !== 'firstParty') {
		return true;
	}
	// A claude.ai login (`claude auth login --claudeai`) reports the account it
	// signed in to — its email, organization and subscription — and neither
	// `tokenSource` nor `apiKeySource`, so the account itself is the signal.
	if (account.email !== undefined || account.subscriptionType !== undefined) {
		return true;
	}
	// `tokenSource` spells "no credential" as `'none'` rather than absence;
	// `apiKeySource` has only ever been observed absent in that case.
	return (account.tokenSource !== undefined && account.tokenSource !== 'none')
		|| account.apiKeySource !== undefined;
}
