/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import { constants, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CancellationToken, l10n, Uri, workspace } from 'vscode';
import { Repository } from './repository';
import { relativePath, subject } from './util';

/** How many recent commit subjects the draft is shown, for the style of the repository. */
const RECENT_SUBJECTS = 10;

/** Past this many characters the patch is left out, and the draft reads the files it touches instead. */
const PATCH_LIMIT = 60_000;

/** How long a draft is given before it is given up on. */
const TIMEOUT_MS = 120_000;

/**
 * What the drafting turn is told. Whatever comes back goes straight into the commit message box, so the answer must
 * be the message and nothing else: a preamble or a code fence is text the user has to delete before committing.
 */
const SYSTEM_PROMPT = [
	'You write the commit message for a change that is about to be committed. You are not reviewing it, not improving it and not commenting on it.',
	'Answer with the message itself and nothing else: no preamble, no code fence, no sign-off, no offer to revise. What you return goes straight into the commit message box.',
	'Write a subject line under 72 characters in the style of the recent subjects you are shown. Where the change needs it, add a blank line and a short body that says why; where it does not, write the subject alone.',
	'Describe what the change does, not which files moved. If the change is several unrelated things, name the largest one plainly rather than inventing a theme that covers them all.',
	'You may read the files around the change. You cannot edit anything, and there is nobody to ask.',
].join('\n');

/** The tools the draft may use: reading the repository and nothing else. */
const TOOLS = ['Read', 'Grep', 'Glob'];

/**
 * Drafts a commit message for the staged changes of `repository`, or for all of its changes when nothing is staged,
 * with the user's own `claude` CLI, and returns it. The draft runs read-only, saves no session, and follows the
 * repository's recent subjects and the rules in `git.commitMessageGeneration.rules`.
 */
export async function generateCommitMessage(repository: Repository, token: CancellationToken): Promise<string> {
	const staged = repository.indexChanges.length > 0;
	const changes = staged
		? repository.indexChanges
		: [...repository.workingTreeChanges, ...repository.untrackedChanges];
	if (changes.length === 0) {
		throw new Error(l10n.t('There are no changes to write a commit message for.'));
	}

	const [patch, commits] = await Promise.all([
		repository.diff(staged),
		repository.log({ maxEntries: RECENT_SUBJECTS, silent: true }).catch(() => []),
	]);
	if (token.isCancellationRequested) {
		return '';
	}

	const config = workspace.getConfiguration('git.commitMessageGeneration', Uri.file(repository.root));
	const rules = config.get<string>('rules', '').trim();
	const model = config.get<string>('model', '').trim();

	const files = changes.map(change => `- ${relativePath(repository.root, change.resourceUri.fsPath)}`);
	const prompt = [
		staged ? 'Write the commit message for this staged change.' : 'Write the commit message for these changes. Nothing is staged, so all of them will be committed.',
		'',
		'The files it touches:',
		...files,
		'',
		patch.length > PATCH_LIMIT
			? 'The patch is too large to include. Read the files above where you need to.'
			: ['```diff', patch.trim(), '```'].join('\n'),
		...(commits.length > 0
			? ['', 'The last few commits here, newest first. Follow their style:', ...commits.map(commit => `- ${subject(commit.message)}`)]
			: []),
		...(rules
			? ['', 'The rules for a commit message here. Follow them over the recent subjects wherever the two disagree:', rules]
			: []),
	].join('\n');

	const claude = await findClaude();
	if (!claude) {
		throw new Error(l10n.t('Could not find the Claude Code CLI. Install it, or set the CLAUDE_BIN environment variable to its path.'));
	}

	const args = [
		'--print',
		'--output-format', 'text',
		'--no-session-persistence',
		'--strict-mcp-config',
		'--tools', ...TOOLS,
		'--allowedTools', ...TOOLS,
		'--append-system-prompt', SYSTEM_PROMPT,
		...(model ? ['--model', model] : []),
	];
	const message = await runClaude(claude, args, prompt, repository.root, token);
	return stripCodeFence(message);
}

/** Runs the CLI with `prompt` on its standard input and resolves to what it printed. */
function runClaude(claude: string, args: string[], prompt: string, cwd: string, token: CancellationToken): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		const env = { ...process.env };
		delete env['ELECTRON_RUN_AS_NODE'];
		for (const key of Object.keys(env)) {
			if (key.startsWith('VSCODE_')) {
				delete env[key];
			}
		}
		const child = cp.spawn(claude, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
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
			finish(new Error(l10n.t('Claude did not answer within {0} seconds.', Math.round(TIMEOUT_MS / 1000))));
		}, TIMEOUT_MS);
		const cancellation = token.onCancellationRequested(() => {
			child.kill();
			finish(undefined, '');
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
			finish(new Error(detail || l10n.t('Claude stopped without writing a commit message.')));
		});
		child.stdin.end(prompt);
	});
}

/** Drops a code fence the model wrapped the message in despite being told not to. */
function stripCodeFence(message: string): string {
	const fenced = /^```[\w-]*\n(?<body>[\s\S]*?)\n```$/.exec(message.trim());
	return (fenced?.groups?.['body'] ?? message).trim();
}

/** The user's `claude`: `CLAUDE_BIN`, else on `PATH`, else in one of the places its installers put it. */
async function findClaude(): Promise<string | undefined> {
	const override = process.env['CLAUDE_BIN'];
	if (override) {
		return override;
	}
	const names = process.platform === 'win32' ? ['claude.exe'] : ['claude'];
	const home = os.homedir();
	const folders = [
		...(process.env['PATH'] ?? '').split(path.delimiter).filter(Boolean),
		path.join(home, '.local', 'bin'),
		...(process.platform === 'win32' ? [] : [path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin']),
	];
	for (const folder of folders) {
		for (const name of names) {
			const candidate = path.join(folder, name);
			try {
				await fs.access(candidate, constants.X_OK);
				return candidate;
			} catch {
				// Not here
			}
		}
	}
	return undefined;
}
