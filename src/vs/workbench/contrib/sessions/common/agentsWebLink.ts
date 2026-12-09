/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * What an Agents web link opens: the agent host of the dev tunnel named {@link tunnel}, which can also be the tunnel's
 * ID, and optionally one of its sessions.
 *
 * `sessionId` is the session's ID on its agent host, the path of its resource there, such as `ahp-session:/<id>`.
 */
export type AgentsWebLinkTarget = { readonly kind: 'tunnel'; readonly tunnel: string; readonly sessionId?: string };

/** The path of the Agents web app on vscode.dev, which agents.vscode.dev serves at its root instead. */
const AGENTS_PATH_PREFIX = '/agents';

/** Tunnel names, which can have any letters, numbers, `_` and `-`, as the CLI allows, and tunnel IDs. */
const TUNNEL_SEGMENT = /^[\p{L}\p{M}\p{N}\p{Pc}-]+$/u;
/** Session IDs, which hosts mint opaquely: anything but `/`, control characters, `.` and `..`. */
const SESSION_SEGMENT = /^(?!\.{1,2}$)[^/\p{Cc}]+$/u;

/** The link that opens a target in the Agents web app on vscode.dev, on the host of the given product quality. */
export function getAgentsWebLink(target: AgentsWebLinkTarget, quality: string | undefined): string {
	const host = quality === 'stable' ? 'vscode.dev' : 'insiders.vscode.dev';
	const segments = [target.tunnel, target.sessionId];
	const path = [target.kind, ...segments.filter(segment => segment !== undefined)].map(encodeURIComponent).join('/');
	return `https://${host}${AGENTS_PATH_PREFIX}/${path}`;
}

/**
 * The target of an Agents web page opened with {@link getAgentsWebLink}, from its path: under `/agents` on vscode.dev,
 * or at the root of agents.vscode.dev.
 */
export function parseAgentsWebLink(pathname: string): AgentsWebLinkTarget | undefined {
	const path = pathname.startsWith(`${AGENTS_PATH_PREFIX}/`) ? pathname.slice(AGENTS_PATH_PREFIX.length) : pathname;
	const [empty, kind, ...encoded] = path.replace(/\/$/, '').split('/');
	if (empty !== '' || encoded.length > 2) {
		return undefined;
	}
	const segments: string[] = [];
	for (const [index, segment] of encoded.entries()) {
		let decoded: string;
		try {
			decoded = decodeURIComponent(segment);
		} catch {
			return undefined;
		}
		const pattern = index === 1 ? SESSION_SEGMENT : TUNNEL_SEGMENT;
		if (!pattern.test(decoded)) {
			return undefined;
		}
		segments.push(decoded);
	}
	const [first, second] = segments;
	const session = second !== undefined ? { sessionId: second } : {};
	return kind === 'tunnel' && first !== undefined ? { kind, tunnel: first, ...session } : undefined;
}
