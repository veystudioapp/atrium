/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import { tmpdir } from 'os';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import type { IAgentHostCredentialSource } from '../common/agentHostCredentials.js';
import type { ModelSelection, URI as ProtocolURI } from '../common/state/sessionState.js';
import { resolveUserClaudeExecutable } from './claude/claudeSdkOptions.js';

/** The model utility requests run on: small and fast, as titles, branch names and pull request text need. */
const UTILITY_MODEL = 'haiku';

/** How long a utility request may run before it is abandoned. */
const UTILITY_TIMEOUT_MS = 60_000;

/** The session, and optionally the chat, a utility request serves. */
export interface IAgentHostUtilityModelContext {
	readonly session: ProtocolURI;
	readonly credentialSource?: IAgentHostCredentialSource;
	/** Defaults to the session's default chat. */
	readonly chat?: ProtocolURI;
	/** The model selected for the turn being served, when known. */
	readonly model?: ModelSelection;
}

/** One chat message of a {@link IUtilityChatCompletionRequest}. */
export interface IUtilityChatMessage {
	readonly role: 'system' | 'user';
	readonly content: string;
}

/** A utility request: system messages with the rules, then one user message. Callers own the prompt. */
export interface IUtilityChatCompletionRequest {
	readonly messages: readonly IUtilityChatMessage[];
	/** Accepted for callers that cap their output; the CLI chooses its own limit. */
	readonly maxTokens?: number;
}

export const enum AgentHostUtilityModelUnavailableReason {
	/** The Claude Code CLI, which runs utility requests, is not installed. */
	ClaudeCliNotFound = 'claudeCliNotFound',
}

/** Thrown when no utility model can serve a request; callers map {@link reason} to user-facing text. */
export class AgentHostUtilityModelUnavailableError extends Error {
	constructor(readonly reason: AgentHostUtilityModelUnavailableReason) {
		super(`No utility model is available: ${reason}`);
		this.name = 'AgentHostUtilityModelUnavailableError';
	}
}

export const IAgentHostUtilityModelService = createDecorator<IAgentHostUtilityModelService>('agentHostUtilityModelService');

export interface IAgentHostUtilityModelRequestOptions {
	readonly cancellationToken?: CancellationToken;
}

/**
 * Runs the host's small utility completions (titles, branch names, commit
 * messages, pull request text) on the user's own Claude Code CLI, with no
 * tools, MCP servers or session persistence.
 */
export interface IAgentHostUtilityModelService {
	readonly _serviceBrand: undefined;

	/**
	 * Returns the assistant text for `request`.
	 *
	 * @throws {@link AgentHostUtilityModelUnavailableError} when the Claude Code CLI is not installed.
	 * @throws {@link CancellationError} when `options.cancellationToken` is cancelled.
	 */
	chatCompletion(context: IAgentHostUtilityModelContext | undefined, request: IUtilityChatCompletionRequest, options?: IAgentHostUtilityModelRequestOptions): Promise<string>;
}

export class AgentHostUtilityModelService implements IAgentHostUtilityModelService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@ILogService private readonly _logService: ILogService,
	) { }

	async chatCompletion(context: IAgentHostUtilityModelContext | undefined, request: IUtilityChatCompletionRequest, options?: IAgentHostUtilityModelRequestOptions): Promise<string> {
		const token = options?.cancellationToken ?? CancellationToken.None;
		const prompts = request.messages.filter(message => message.role === 'user');
		if (prompts.length !== 1) {
			throw new Error('A utility request has system messages and one user message');
		}
		const claude = await resolveUserClaudeExecutable();
		if (!claude) {
			throw new AgentHostUtilityModelUnavailableError(AgentHostUtilityModelUnavailableReason.ClaudeCliNotFound);
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const system = request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n');
		const args = [
			'--print',
			'--output-format', 'text',
			'--model', UTILITY_MODEL,
			'--no-session-persistence',
			'--strict-mcp-config',
			'--tools', '',
			...(system ? ['--system-prompt', system] : []),
		];
		this._logService.trace(`[AgentHostUtilityModelService] Running a utility request${context ? ` for ${context.session}` : ''}`);
		return runClaude(claude, args, prompts[0].content, token);
	}
}

/** Runs the CLI with `prompt` on its standard input, in a neutral folder so no project instructions load, and resolves to what it printed. */
function runClaude(claude: string, args: readonly string[], prompt: string, token: CancellationToken): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		const env: NodeJS.ProcessEnv = { ...process.env };
		delete env['ELECTRON_RUN_AS_NODE'];
		for (const key of Object.keys(env)) {
			if (key.startsWith('VSCODE_')) {
				delete env[key];
			}
		}
		const child = spawn(claude, args, { cwd: tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'] });
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let settled = false;

		const finish = (error: Error | undefined, value?: string) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			cancellation.dispose();
			if (error) {
				reject(error);
			} else {
				resolve(value ?? '');
			}
		};
		const timer = setTimeout(() => {
			child.kill();
			finish(new Error(`Claude did not answer within ${Math.round(UTILITY_TIMEOUT_MS / 1000)} seconds`));
		}, UTILITY_TIMEOUT_MS);
		const cancellation = token.onCancellationRequested(() => {
			child.kill();
			finish(new CancellationError());
		});

		child.stdout.on('data', (data: Buffer) => stdout.push(data));
		child.stderr.on('data', (data: Buffer) => stderr.push(data));
		child.on('error', error => finish(error));
		child.on('close', code => {
			const output = Buffer.concat(stdout).toString('utf8').trim();
			if (code === 0 && output) {
				finish(undefined, output);
				return;
			}
			const detail = Buffer.concat(stderr).toString('utf8').trim() || output;
			finish(new Error(detail || `Claude exited with code ${code} without an answer`));
		});
		child.stdin.end(prompt);
	});
}
