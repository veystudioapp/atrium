/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import type { CancellationToken } from 'vscode';

/** How Claude Code runs a stage without a person. */
export interface ClaudeRunOptions {
	/** The path of the `claude` executable. */
	readonly claudePath: string;
	readonly cwd: string;
	readonly prompt: string;
	readonly sessionId: string;
	/** Whether to go on with the session `sessionId`, rather than start it. */
	readonly resume: boolean;
	readonly model?: string;
	/** `acceptEdits`, `bypassPermissions` or `default`. */
	readonly permissionMode: string;
	/** Tools that run without asking, such as `Bash(git:*)`. Other tools that need asking are denied. */
	readonly allowedTools: readonly string[];
	/** The most that the stage may cost, in US dollars; none when 0. */
	readonly maxBudgetUsd: number;
	/** The file that the stage's log is appended to. */
	readonly logFile: string;
	/** Reports what Claude does, such as a tool that it calls. */
	readonly onActivity: (activity: string) => void;
}

/** How a stage ended. */
export interface ClaudeRunResult {
	/** The last message of Claude, or the error. */
	readonly text: string;
	readonly isError: boolean;
	readonly cancelled: boolean;
	readonly costUsd: number;
	/** The tool calls that were denied, as `Tool: input`. */
	readonly permissionDenials: readonly string[];
}

/** The lines of `--output-format stream-json` that the runner reads. */
type StreamMessage =
	| { readonly type: 'system'; readonly subtype?: string; readonly model?: string }
	| { readonly type: 'assistant'; readonly message?: { readonly content?: readonly ContentBlock[] } }
	| { readonly type: 'user' }
	| {
		readonly type: 'result';
		readonly subtype?: string;
		readonly is_error?: boolean;
		readonly result?: string;
		readonly total_cost_usd?: number;
		readonly permission_denials?: readonly { readonly tool_name?: string; readonly tool_input?: ToolInput }[];
	};

/** The inputs of tool calls that describe them best. */
interface ToolInput {
	readonly command?: unknown;
	readonly file_path?: unknown;
	readonly path?: unknown;
	readonly pattern?: unknown;
	readonly url?: unknown;
	readonly description?: unknown;
	readonly prompt?: unknown;
}

type ContentBlock =
	| { readonly type: 'text'; readonly text: string }
	| { readonly type: 'tool_use'; readonly name: string; readonly input?: ToolInput }
	| { readonly type: 'thinking' };

/** Thrown when the `claude` executable cannot start. */
export class ClaudeMissingError extends Error { }

/**
 * Runs Claude Code headless (`claude -p`) on a prompt, appends a readable log of what it does to
 * `logFile`, and resolves when it ends. Cancelling `token` stops it.
 */
export function runClaude(options: ClaudeRunOptions, token: CancellationToken): Promise<ClaudeRunResult> {
	const args = [
		'-p',
		'--output-format', 'stream-json',
		'--verbose',
		'--permission-mode', options.permissionMode,
		...(options.resume ? ['--resume', options.sessionId] : ['--session-id', options.sessionId]),
		...(options.model ? ['--model', options.model] : []),
		...(options.maxBudgetUsd > 0 ? ['--max-budget-usd', String(options.maxBudgetUsd)] : []),
		// Last, as it takes all the arguments that follow
		...(options.allowedTools.length ? ['--allowedTools', ...options.allowedTools] : []),
	];
	const log = fs.createWriteStream(options.logFile, { flags: 'a' });
	log.write(`\n=== ${new Date().toLocaleString()} · ${options.resume ? 'resume' : 'start'} session ${options.sessionId} in ${options.cwd}\n\n${indent(options.prompt, '> ')}\n\n`);

	return new Promise<ClaudeRunResult>((resolve, reject) => {
		const child = cp.spawn(options.claudePath, args, { cwd: options.cwd, env: { ...process.env, NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
		let result: ClaudeRunResult | undefined;
		let buffer = '';
		let stderr = '';
		let lastText = '';
		const cancellation = token.onCancellationRequested(() => child.kill('SIGTERM'));

		const handleLine = (line: string) => {
			if (!line.trim()) {
				return;
			}
			let message: StreamMessage;
			try {
				message = JSON.parse(line) as StreamMessage;
			} catch {
				log.write(`${line}\n`);
				return;
			}
			switch (message.type) {
				case 'system':
					if (message.subtype === 'init' && message.model) {
						log.write(`· model ${message.model}\n`);
					}
					break;
				case 'assistant':
					for (const block of message.message?.content ?? []) {
						if (block.type === 'text' && block.text.trim()) {
							lastText = block.text;
							log.write(`\n${block.text.trim()}\n\n`);
							options.onActivity(firstLine(block.text));
						} else if (block.type === 'tool_use') {
							const activity = describeToolUse(block.name, block.input);
							log.write(`▶ ${activity}\n`);
							options.onActivity(activity);
						}
					}
					break;
				case 'result': {
					const denials = (message.permission_denials ?? []).map(denial => describeToolUse(denial.tool_name ?? '?', denial.tool_input));
					result = {
						text: message.result ?? lastText,
						isError: !!message.is_error || (message.subtype !== undefined && message.subtype !== 'success'),
						cancelled: false,
						costUsd: message.total_cost_usd ?? 0,
						permissionDenials: denials,
					};
					log.write(`\n=== ${message.subtype ?? 'result'}${message.total_cost_usd ? ` · $${message.total_cost_usd.toFixed(2)}` : ''}${denials.length ? `\n· denied: ${denials.join('; ')}` : ''}\n`);
					break;
				}
			}
		};

		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => {
			buffer += chunk;
			let newline: number;
			while ((newline = buffer.indexOf('\n')) >= 0) {
				handleLine(buffer.slice(0, newline));
				buffer = buffer.slice(newline + 1);
			}
		});
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', (chunk: string) => {
			stderr = (stderr + chunk).slice(-4000);
			log.write(chunk);
		});
		child.on('error', error => {
			cancellation.dispose();
			log.end();
			reject((error as NodeJS.ErrnoException).code === 'ENOENT' ? new ClaudeMissingError(error.message) : error);
		});
		child.on('close', code => {
			cancellation.dispose();
			handleLine(buffer);
			const cancelled = token.isCancellationRequested;
			if (cancelled) {
				log.write('\n=== stopped\n');
			}
			log.end();
			resolve(result && !cancelled ? result : {
				text: cancelled ? '' : stderr.trim() || lastText || `Claude Code exited with code ${code}.`,
				isError: true,
				cancelled,
				costUsd: result?.costUsd ?? 0,
				permissionDenials: result?.permissionDenials ?? [],
			});
		});
		child.stdin.end(options.prompt);
	});
}

/** Returns a short description of a tool call, such as `Bash: pnpm test` or `Edit: src/a.ts`. */
function describeToolUse(name: string, input: ToolInput | undefined): string {
	const value = input?.command ?? input?.file_path ?? input?.path ?? input?.pattern ?? input?.url ?? input?.description ?? input?.prompt;
	return typeof value === 'string' && value ? `${name}: ${firstLine(value)}` : name;
}

function firstLine(text: string): string {
	const line = text.trim().split('\n', 1)[0];
	return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

function indent(text: string, prefix: string): string {
	return text.split('\n').map(line => prefix + line).join('\n');
}
