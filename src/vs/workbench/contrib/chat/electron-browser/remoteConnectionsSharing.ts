/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, IObservable, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { getConnectionDiagnosticError } from '../../../../platform/agentHost/common/connectionDiagnostics.js';
import { ConnectionTelemetryErrorClassification, getConnectionTelemetryError, IConnectionTelemetryError, toConnectionTelemetryError } from '../../../../platform/agentHost/common/connectionTelemetry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INotificationService, NotificationMessage } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { CONFIGURATION_KEY_HOST_NAME, INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelMode, TunnelStatus } from '../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { promptToRenameRemoteTunnel } from '../../remoteTunnel/electron-browser/remoteTunnel.contribution.js';

export const TUNNEL_ACCESS_DOCS_URL = 'https://aka.ms/vscode-agent-tunnel-access';

export interface IRemoteTunnelAccessState {
	readonly isSharing: boolean;
	readonly isConnecting: boolean;
	readonly tunnelName: string | undefined;
}

export function getRemoteTunnelAccessState(mode: TunnelMode, status: TunnelStatus): IRemoteTunnelAccessState {
	return {
		isSharing: status.type === 'connected',
		isConnecting: status.type === 'connecting' || (mode.active && status.type === 'uninitialized'),
		tunnelName: status.type === 'connected' ? status.info.tunnelName : undefined,
	};
}

/** How this computer is shared for remote connections. */
export type RemoteConnectionsMethod = 'off' | 'devTunnel';

/** Shows the Remote Connections menu's methods as single lines, with their explanations on hover. */
export const RemoteConnectionsCompactMenuSettingId = 'chat.remoteConnections.compactMenu';

/** Shows how many other devices are connected on the Remote Connections button while this computer is shared. */
export const RemoteConnectionsShowConnectedDevicesSettingId = 'chat.remoteConnections.showConnectedDevices';

/** Where the connection method is chosen: the Agents window title bar, the chat input, or the Remote Environments editor. */
export type RemoteConnectionsSource = 'titleBar' | 'chatInput' | 'remotesEditor';

/** Why a choice did not change sharing as requested: `canceled` when sign-in was canceled, the failed `devTunnel` step, or `unknown`. */
export type RemoteConnectionsFailureReason = 'canceled' | 'devTunnel' | 'unknown';

/** Describes a reported failure with structured error metadata only, never with error messages. */
export interface IRemoteConnectionsToggleFailure extends IConnectionTelemetryError {
	readonly failureReason: RemoteConnectionsFailureReason;
}

/** The outcome of toggling sharing: `canceled` when sign-in was canceled, a failure when an error was reported, otherwise `completed`. */
export type RemoteConnectionsToggleResult = 'completed' | 'canceled' | IRemoteConnectionsToggleFailure;

export function getRemoteConnectionsToggleFailure(error: unknown, fallbackReason: RemoteConnectionsFailureReason): IRemoteConnectionsToggleFailure {
	return { failureReason: fallbackReason, ...getConnectionTelemetryError(getConnectionDiagnosticError(error)) };
}

const remoteConnectionsFailureReasons: Record<RemoteConnectionsFailureReason, true> = {
	canceled: true, devTunnel: true, unknown: true,
};

function isRemoteConnectionsFailureReason(value: unknown): value is RemoteConnectionsFailureReason {
	return typeof value === 'string' && Object.hasOwn(remoteConnectionsFailureReasons, value);
}

/** Copies only allowlisted values from a failed toggle result, so telemetry never receives anything else the command returned. */
function toRemoteConnectionsToggleFailure(result: unknown): IRemoteConnectionsToggleFailure | undefined {
	if (typeof result !== 'object' || result === null) {
		return undefined;
	}
	const failure: { readonly failureReason?: unknown; readonly errorCategory?: unknown; readonly errorCode?: unknown; readonly statusCode?: unknown } = result;
	if (failure.failureReason === undefined) {
		return undefined;
	}
	return {
		failureReason: isRemoteConnectionsFailureReason(failure.failureReason) ? failure.failureReason : 'unknown',
		...toConnectionTelemetryError(failure),
	};
}

type RemoteConnectionsSelectionResult = 'applied' | 'unchanged' | 'failed';

interface IRemoteConnectionsSelectionOutcome {
	readonly result: RemoteConnectionsSelectionResult;
	readonly failure?: IRemoteConnectionsToggleFailure;
	/** Local feedback only; telemetry uses the allowlisted failure metadata. */
	readonly errorMessage?: string;
	/** The connection method whose step produced the outcome, so its log explains a failure. */
	readonly backend?: Exclude<RemoteConnectionsMethod, 'off'>;
}

export interface IRemoteConnectionsSelectionFeedback {
	readonly error?: string;
	readonly canceled?: boolean;
}

/**
 * A choice that didn't change sharing as requested. A window keeps it, also while its Remote Environments editor
 * is closed, until the next choice is applied or this choice takes effect later.
 */
export interface IRemoteConnectionsFailure {
	/** The method that was chosen. */
	readonly method: RemoteConnectionsMethod;
	/** The connection method whose step failed, so its log explains the failure. */
	readonly backend: Exclude<RemoteConnectionsMethod, 'off'>;
	readonly message: string;
	/** The method that was active when the failure was reported. */
	readonly activeMethod: RemoteConnectionsMethod;
	/** Whether the sharing service reported the failure in a notification. */
	readonly notified: boolean;
}

type RemoteConnectionsSelectMethodEvent = IConnectionTelemetryError & {
	source: RemoteConnectionsSource;
	method: RemoteConnectionsMethod;
	previousMethod: RemoteConnectionsMethod;
	activeMethod: RemoteConnectionsMethod;
	result: RemoteConnectionsSelectionResult;
	failureReason?: RemoteConnectionsFailureReason;
};

type RemoteConnectionsSelectMethodClassification = ConnectionTelemetryErrorClassification & {
	source: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where the method was chosen: titleBar (Agents window), chatInput, or remotesEditor (This Computer section).' };
	method: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The chosen connection method: off or devTunnel.' };
	previousMethod: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The connection method sharing or starting to share this computer before the choice, or off.' };
	activeMethod: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The connection method sharing or starting to share this computer after the choice was applied, or off, e.g. when sign-in was canceled or failed.' };
	result: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the choice was applied, already in effect, or failed, including a start that completed without sharing.' };
	failureReason?: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Allowlisted reason when the choice failed: devTunnel or unknown; canceled when sign-in was canceled. Never error text.' };
	owner: 'chrmarti';
	comment: 'Tracks how users choose how this computer is shared for remote connections, whether sharing is on afterwards, and why choices failed, to compare the entry points.';
};

export function getOffDetail(): string {
	return localize('remoteConnections.off.detail', "Sharing through this app is off. Agent tasks keep running on this computer.");
}

export function getDevTunnelsDetail(): string {
	return localize('remoteConnections.devTunnel.detail', "Connect from VS Code or the browser-based Agents window.");
}

export interface IRemoteConnectionsStateSource {
	readonly onDidChangeState: Event<void>;
	getState(): IRemoteTunnelAccessState;
}

/**
 * Tracks whether this application shares this computer through a Dev Tunnel.
 */
export class RemoteConnectionsState extends Disposable implements IRemoteConnectionsStateSource {

	private readonly _onDidChangeState = this._register(new Emitter<void>());
	readonly onDidChangeState = this._onDidChangeState.event;
	private _mode: TunnelMode = INACTIVE_TUNNEL_MODE;
	private _status: TunnelStatus = { type: 'uninitialized' };
	private _hasReceivedMode = false;
	private _hasReceivedStatus = false;

	constructor(
		@IRemoteTunnelService private readonly _remoteTunnelService: IRemoteTunnelService,
	) {
		super();

		this._register(this._remoteTunnelService.onDidChangeTunnelStatus(status => {
			this._hasReceivedStatus = true;
			this._status = status;
			this._onDidChangeState.fire();
		}));
		this._register(this._remoteTunnelService.onDidChangeMode(mode => {
			this._hasReceivedMode = true;
			this._mode = mode;
			this._onDidChangeState.fire();
		}));
		void this._loadState();
	}

	getState(): IRemoteTunnelAccessState {
		return getRemoteTunnelAccessState(this._mode, this._status);
	}

	private async _loadState(): Promise<void> {
		const [mode, status] = await Promise.all([
			this._remoteTunnelService.getMode(),
			this._remoteTunnelService.getTunnelStatus(),
		]);
		if (this._store.isDisposed) {
			return;
		}
		if (!this._hasReceivedMode) {
			this._mode = mode;
		}
		if (!this._hasReceivedStatus) {
			this._status = status;
		}
		this._onDidChangeState.fire();
	}
}

/**
 * Applies the connection methods chosen in a window one at a time, so each choice acts on the state the
 * previous one left rather than a transitional one, and skips choices superseded while they waited, so
 * the last choice wins.
 */
class RemoteConnectionsSelections {

	private readonly _sequencer = new Sequencer();
	private _latest = 0;
	private _unresolved = 0;
	private readonly _pendingMethod = observableValue<RemoteConnectionsMethod | undefined>(this, undefined);
	/** The method chosen last while choices are being applied, otherwise `undefined`. */
	readonly pendingMethod: IObservable<RemoteConnectionsMethod | undefined> = this._pendingMethod;
	private readonly _failure = observableValue<IRemoteConnectionsFailure | undefined>(this, undefined);
	/** How the last applied choice failed, otherwise `undefined`. */
	readonly failure: IObservable<IRemoteConnectionsFailure | undefined> = this._failure;

	/** @param apply Applies the choice and resolves to its failure, or to `canceled` when sign-in was canceled. */
	async select(method: RemoteConnectionsMethod, apply: () => Promise<IRemoteConnectionsFailure | 'canceled' | undefined>): Promise<IRemoteConnectionsSelectionFeedback | undefined> {
		const selection = ++this._latest;
		this._unresolved++;
		this._pendingMethod.set(method, undefined);
		try {
			return await this._sequencer.queue(async () => {
				if (selection !== this._latest) {
					return undefined;
				}
				this._failure.set(undefined, undefined);
				const result = await apply();
				// A later choice reports its own outcome.
				if (selection === this._latest) {
					this._failure.set(typeof result === 'object' ? result : undefined, undefined);
				}
				return result === 'canceled' ? { canceled: true } : result ? { error: result.message } : undefined;
			});
		} finally {
			if (--this._unresolved === 0) {
				this._pendingMethod.set(undefined, undefined);
			}
		}
	}

	/**
	 * Forgets the failure once its choice takes effect later, for example after choosing it in another window.
	 * A failed stop can already read as off when it is reported, so only a later change clears it.
	 */
	resolveFailure(activeMethod: RemoteConnectionsMethod): void {
		const failure = this._failure.get();
		if (failure && activeMethod === failure.method && activeMethod !== failure.activeMethod) {
			this._failure.set(undefined, undefined);
		}
	}
}

// Keyed by a window-scoped service, so the Remote Connections menus and the Remote Environments editor of a window share one.
const selectionsByWindow = new WeakMap<IRemoteTunnelService, RemoteConnectionsSelections>();

function getSelections(remoteTunnelService: IRemoteTunnelService): RemoteConnectionsSelections {
	let selections = selectionsByWindow.get(remoteTunnelService);
	if (!selections) {
		selections = new RemoteConnectionsSelections();
		selectionsByWindow.set(remoteTunnelService, selections);
	}
	return selections;
}

/**
 * Chooses how this computer is shared and names it for other clients. Shared by the
 * Remote Connections menu and the Remote Environments editor.
 */
export class RemoteConnectionsSharing extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	/** Fires when the sharing state, the connection method, its availability, or this computer's sharing names change. */
	readonly onDidChange = this._onDidChange.event;
	private _tunnelName: string | undefined;
	private _nameLoaded = false;
	private _nameRequest = 0;
	private readonly _selections: RemoteConnectionsSelections;

	/**
	 * @param _toggle Toggles Dev Tunnel sharing and resolves to its {@link RemoteConnectionsToggleResult}.
	 */
	constructor(
		private readonly _state: IRemoteConnectionsStateSource,
		private readonly _toggle: () => Promise<unknown>,
		private readonly _source: RemoteConnectionsSource,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IRemoteTunnelService private readonly _remoteTunnelService: IRemoteTunnelService,
		@IQuickInputService private readonly _quickInputService: IQuickInputService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
	) {
		super();

		this._selections = getSelections(this._remoteTunnelService);
		this._register(autorun(reader => {
			this._selections.pendingMethod.read(reader);
			this._selections.failure.read(reader);
			this._onDidChange.fire();
		}));
		this._register(this._state.onDidChangeState(() => {
			this._selections.resolveFailure(this.activeMethod);
			this._onDidChange.fire();
		}));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(CONFIGURATION_KEY_HOST_NAME)) {
				void this._loadName();
			}
		}));
		void this._loadName();
	}

	getState(): IRemoteTunnelAccessState {
		return this._state.getState();
	}

	/** The method that is sharing or starting to share this computer, or `off`. */
	get activeMethod(): RemoteConnectionsMethod {
		const state = this.getState();
		return !state.isSharing && !state.isConnecting ? 'off' : 'devTunnel';
	}

	/** The method chosen last in this window while choices are being applied, so it can be shown instead of the transitional {@link activeMethod}. */
	get pendingMethod(): RemoteConnectionsMethod | undefined {
		return this._selections.pendingMethod.get();
	}

	/** How the last choice applied in this window failed, otherwise `undefined`. */
	get failure(): IRemoteConnectionsFailure | undefined {
		return this._selections.failure.get();
	}

	/** The name other clients see for this computer. */
	get name(): string | undefined {
		return this.getState().tunnelName ?? this._tunnelName;
	}

	get namesLoaded(): boolean {
		return this._nameLoaded;
	}

	/**
	 * Applies choices in order, skipping superseded choices that haven't started. Choosing Off again retries a
	 * failed stop, even when sharing already reads as off.
	 */
	selectMethod(method: RemoteConnectionsMethod): Promise<IRemoteConnectionsSelectionFeedback | undefined> {
		return this._selections.select(method, () => this._applySelection(method));
	}

	private async _applySelection(method: RemoteConnectionsMethod): Promise<IRemoteConnectionsFailure | 'canceled' | undefined> {
		const previousMethod = await this._readActiveMethod();
		const backend = 'devTunnel';
		let outcome: IRemoteConnectionsSelectionOutcome;
		let errorMessage: string | undefined;
		try {
			outcome = await this._applyMethod(method, previousMethod !== 'off');
		} catch (error) {
			outcome = { result: 'failed', failure: getRemoteConnectionsToggleFailure(error, 'unknown') };
			this._notificationService.error(error);
			errorMessage = toErrorMessage(error);
		}
		const activeMethod = await this._readActiveMethod();
		// Starting can complete without sharing, e.g. when Dev Tunnel startup fails after reporting its own error.
		const notStarted = outcome.result === 'applied' && !outcome.failure && method !== 'off' && activeMethod !== method;
		if (notStarted) {
			outcome = {
				result: 'failed',
				failure: { failureReason: method === 'devTunnel' ? 'devTunnel' : 'unknown' },
				errorMessage: localize('remoteConnections.notStarted', "See the sharing log for details."),
				backend: outcome.backend,
			};
		}
		// Logged in every arm of the This Computer experiment, so sharing changes can be compared across them.
		this._telemetryService.publicLog2<RemoteConnectionsSelectMethodEvent, RemoteConnectionsSelectMethodClassification>('remoteConnections.selectMethod', {
			source: this._source,
			method,
			previousMethod,
			activeMethod,
			result: outcome.result,
			...outcome.failure,
		});
		if (outcome.failure?.failureReason === 'canceled') {
			return 'canceled';
		}
		const error = errorMessage ?? outcome.errorMessage ?? (outcome.result === 'failed'
			? localize('remoteConnections.setupFailed', "Couldn't change sharing. Check your settings and try again.") : undefined);
		return error ? { method, backend: outcome.backend ?? backend, message: error, activeMethod, notified: !notStarted } : undefined;
	}

	/** Reads sharing services directly because the state source can lag or be replaced while a choice waits. */
	private async _readActiveMethod(): Promise<RemoteConnectionsMethod> {
		try {
			const [mode, status] = await Promise.all([
				this._remoteTunnelService.getMode(),
				this._remoteTunnelService.getTunnelStatus(),
			]);
			const state = getRemoteTunnelAccessState(mode, status);
			return state.isSharing || state.isConnecting ? 'devTunnel' : 'off';
		} catch {
			return this.activeMethod;
		}
	}

	private async _applyMethod(method: RemoteConnectionsMethod, enabled: boolean): Promise<IRemoteConnectionsSelectionOutcome> {
		// Choosing Off while sharing stops it, and choosing Dev Tunnels while not sharing starts it.
		if ((method === 'off') !== enabled) {
			return { result: 'unchanged' };
		}
		return this._toggleSharing();
	}

	private async _toggleSharing(): Promise<IRemoteConnectionsSelectionOutcome> {
		const backend = 'devTunnel';
		let toggleResult: unknown;
		try {
			toggleResult = await this._toggle();
		} catch (error) {
			return this._fail(error, 'devTunnel', backend);
		}
		if (toggleResult === 'canceled') {
			return { result: 'applied', failure: { failureReason: 'canceled' }, backend };
		}
		const failure = toRemoteConnectionsToggleFailure(toggleResult);
		return failure ? { result: 'failed', failure, backend } : { result: 'applied', backend };
	}

	private _fail(error: NotificationMessage, reason: RemoteConnectionsFailureReason, backend?: Exclude<RemoteConnectionsMethod, 'off'>): IRemoteConnectionsSelectionOutcome {
		this._notificationService.error(error);
		return { result: 'failed', failure: getRemoteConnectionsToggleFailure(error, reason), errorMessage: toErrorMessage(error), backend };
	}

	async rename(): Promise<void> {
		const currentName = this.name;
		if (!currentName || this.getState().isConnecting) {
			return;
		}
		try {
			await promptToRenameRemoteTunnel(this._quickInputService, this._configurationService, currentName);
			await this._loadName();
		} catch (error) {
			this._notificationService.error(error);
		}
	}

	private async _loadName(): Promise<void> {
		const request = ++this._nameRequest;
		try {
			const name = await this._remoteTunnelService.getTunnelName();
			if (!this._store.isDisposed && request === this._nameRequest) {
				this._tunnelName = name;
				this._nameLoaded = true;
				this._onDidChange.fire();
			}
		} catch (error) {
			if (!this._store.isDisposed && request === this._nameRequest) {
				this._nameLoaded = true;
				this._onDidChange.fire();
				this._notificationService.error(error);
			}
		}
	}
}
