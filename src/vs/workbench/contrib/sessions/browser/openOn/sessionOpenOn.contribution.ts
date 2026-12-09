/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize2 } from '../../../../../nls.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentSession } from '../../../../../platform/agentHost/common/agent.js';
import { getAgentHostSessionResource } from '../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { REMOTE_AGENT_HOST_SESSION_TYPE_PREFIX } from '../../../../../platform/agentHost/common/agentHostSessionType.js';
import { agentHostAuthorityPrefixPattern } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentHostOpenOnWebAndMobileSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { TUNNEL_ADDRESS_PREFIX } from '../../../../../platform/agentHost/common/tunnelAgentHost.js';
import { ICommandAction } from '../../../../../platform/action/common/action.js';
import { Action2, IMenuItem, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsWebContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ActiveEditorContext, ResourceContextKey } from '../../../../common/contextkeys.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { isMarshalledAgentSessionContext } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { registerPersistentChatResponseFooterCommand } from '../../../chat/browser/widget/chatResponseFooterActions.js';
import { ChatEditorInput } from '../../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { isResponseVM } from '../../../chat/common/model/chatViewModel.js';
import { REMOTE_AGENT_HOST_PROVIDER_PREFIX } from '../../common/agentHostSessionsProvider.js';
import { getAgentsWebLink, type AgentsWebLinkTarget } from '../../common/agentsWebLink.js';
import { SessionIsCreatedContext, SessionItemIsMultiSelectionContext, SessionProviderIdContext } from '../../common/contextkeys.js';
import { Menus, SessionHeaderMenus } from '../menus.js';
import { ISessionsService } from '../sessionsService.js';

export const OPEN_SESSION_ON_WEB_COMMAND_ID = 'sessions.openOnWeb';

const OpenOnEnabledContext = ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.has(`config.${AgentHostOpenOnWebAndMobileSettingId}`));

/** The provider IDs and session schemes of the sessions of other computers' agent hosts, connected through dev tunnels. */
const tunnelAuthority = agentHostAuthorityPrefixPattern(TUNNEL_ADDRESS_PREFIX);
const TunnelPatterns = {
	providerId: new RegExp(`^${REMOTE_AGENT_HOST_PROVIDER_PREFIX}${tunnelAuthority}`),
	scheme: new RegExp(`^${REMOTE_AGENT_HOST_SESSION_TYPE_PREFIX}${tunnelAuthority}`),
};

/** The session of another computer's agent host, shared through a dev tunnel, that a Continue on Web action targets. */
function fromResource(resource: URI): URI | undefined {
	return TunnelPatterns.scheme.test(resource.scheme) ? getAgentHostSessionResource(resource) : undefined;
}

function isSession(thing: unknown): thing is ISession {
	return typeof thing === 'object' && thing !== null && URI.isUri((thing as ISession).resource) && typeof (thing as ISession).sessionId === 'string';
}

/**
 * The session a Continue on Web action targets, from what its menu passes: the sessions of a sessions list row or a
 * session header, the item of the Agent Sessions list, the response whose toolbar shows it, the resource of a chat
 * editor, or the resource a chat link names.
 */
function resolveOpenOnTarget(arg: unknown): URI | undefined {
	if (Array.isArray(arg)) {
		return arg.length === 1 ? resolveOpenOnTarget(arg[0]) : undefined;
	}
	if (isMarshalledAgentSessionContext(arg)) {
		return arg.sessions.length <= 1 ? fromResource(arg.session.resource) : undefined;
	}
	if (isResponseVM(arg)) {
		return fromResource(arg.sessionResource);
	}
	if (isSession(arg)) {
		return TunnelPatterns.providerId.test(arg.providerId) ? getAgentHostSessionResource(arg.resource) : undefined;
	}
	if (URI.isUri(arg)) {
		return fromResource(arg);
	}
	if (typeof arg === 'string') {
		try {
			return fromResource(URI.parse(arg, true));
		} catch {
			return undefined;
		}
	}
	return undefined;
}

/** The Agents web link to a session of another computer's agent host, through the dev tunnel this computer reaches it through. */
function getAgentHostSessionWebLink(accessor: ServicesAccessor, sessionResource: URI): AgentsWebLinkTarget | undefined {
	const identity = accessor.get(IAgentHostConnectionsService).resolveSessionResourceIdentity(sessionResource);
	const address = identity?.connectionAddress;
	if (!identity || identity.connectionAuthority === AMBIENT_AGENT_HOST_AUTHORITY || !address?.startsWith(TUNNEL_ADDRESS_PREFIX)) {
		return undefined;
	}
	return { kind: 'tunnel', tunnel: address.slice(TUNNEL_ADDRESS_PREFIX.length), sessionId: AgentSession.id(identity.backendSession) };
}

// The sessions list disables single-session actions for a multi-selection; its key is set only for its rows.
const singleSessionPrecondition = SessionItemIsMultiSelectionContext.negate();

/** A session of another computer shared through a dev tunnel: the Agent Sessions list's item, or a chat's session. */
const TunnelChatSessionTypeContext = ContextKeyExpr.regex(ChatContextKeys.agentSessionType.key, TunnelPatterns.scheme);
/** The last complete response with a toolbar, also when scheduled or pending messages follow it. */
const LastResponseContext = ContextKeyExpr.and(OpenOnEnabledContext, ChatContextKeys.isResponse, ContextKeyExpr.in(ChatContextKeys.itemId.key, ChatContextKeys.lastCompleteResponseId.key));

registerAction2(class OpenSessionOnWebAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_ON_WEB_COMMAND_ID,
			title: localize2('openSessionOnWeb', "Web"),
			// A response's toolbar shows the icon, with the tooltip as its hover and ARIA label.
			icon: Codicon.globe,
			tooltip: localize2('openSessionOnWeb.tooltip', "Continue on Web"),
			precondition: singleSessionPrecondition,
			menu: [{
				// After the thumbs.
				id: MenuId.ChatMessageFooter,
				group: 'navigation',
				order: 5,
				// The web app already shows the session.
				when: ContextKeyExpr.and(IsWebContext.negate(), LastResponseContext, TunnelChatSessionTypeContext),
			}],
		});
	}

	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		// A session header's toolbar passes its session; without one, the active pane's session is the target.
		const sessionResource = resolveOpenOnTarget(arg ?? accessor.get(ISessionsService).activePane.get()?.session.get());
		const link = sessionResource && getAgentHostSessionWebLink(accessor, sessionResource);
		if (link) {
			await accessor.get(IOpenerService).open(getAgentsWebLink(link, accessor.get(IProductService).quality), { openExternal: true });
		}
	}
});

// Keep the toolbar of the last response visible while it offers Web.
registerPersistentChatResponseFooterCommand(OPEN_SESSION_ON_WEB_COMMAND_ID);

/** Sessions of dev tunnels continue only on the web, so their menus offer that directly. */
const continueOnWebCommand: ICommandAction = { id: OPEN_SESSION_ON_WEB_COMMAND_ID, title: localize2('continueOnWeb', "Continue on Web"), precondition: singleSessionPrecondition };

/** Continue on Web in the menu `id`, where `when` holds, for the sessions of dev tunnels that `tunnelSessions` matches. */
function continueOnWebMenuItem(id: MenuId, group: string, order: number, when: ContextKeyExpression | undefined, tunnelSessions: ContextKeyExpression): { id: MenuId; item: IMenuItem } {
	// The web app already shows the session.
	return { id, item: { command: continueOnWebCommand, group, order, when: ContextKeyExpr.and(OpenOnEnabledContext, when, IsWebContext.negate(), tunnelSessions) } };
}

const TunnelSessionItemContext = ContextKeyExpr.regex(SessionProviderIdContext.key, TunnelPatterns.providerId);
MenuRegistry.appendMenuItems([
	continueOnWebMenuItem(Menus.SessionItemContextMenu, 'navigation', 2, undefined, TunnelSessionItemContext),
	// Next to Open in Window.
	...SessionHeaderMenus.map(id => continueOnWebMenuItem(id, 'secondary/4_pin', 15, SessionIsCreatedContext, TunnelSessionItemContext)),
	// Like Rename, hidden for a multi-selection of the Agent Sessions list.
	continueOnWebMenuItem(MenuId.AgentSessionsContext, 'navigation', 4, ChatContextKeys.hasMultipleAgentSessionsSelected.negate(), TunnelChatSessionTypeContext),
	continueOnWebMenuItem(MenuId.EditorTitle, '3_open', 5, ActiveEditorContext.isEqualTo(ChatEditorInput.EditorID), ContextKeyExpr.regex(ResourceContextKey.Scheme.key, TunnelPatterns.scheme)),
]);
