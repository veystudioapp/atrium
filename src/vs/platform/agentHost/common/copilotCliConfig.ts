/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Leftovers of the removed Copilot CLI agent-host provider that the workbench and agent host still reference:
// HydraFusion model ids (Copilot Fusion presentation in the model picker and telemetry), the experiment
// assignment-context root-config key, and the shell init script setting read by the shell init synchronizer.

export const COPILOT_HYDRA_FUSION_MODEL_ID = 'hydrafusion';
/** The runtime's HydraFusion Max model, which it only offers with HydraFusion v2 (`HYDRAFUSION_PLAN_V2`). */
export const COPILOT_HYDRA_FUSION_MAX_MODEL_ID = 'hydrafusion-max';

/** The runtime's HydraFusion routing models, which users see as Copilot Fusion's High and Max effort levels, in that order. */
export const COPILOT_HYDRA_FUSION_MODEL_IDS: readonly string[] = [COPILOT_HYDRA_FUSION_MODEL_ID, COPILOT_HYDRA_FUSION_MAX_MODEL_ID];

/** Whether the model id names one of the runtime's HydraFusion routing models. */
export function isCopilotHydraFusionModelId(modelId: string | undefined): boolean {
	return modelId !== undefined && COPILOT_HYDRA_FUSION_MODEL_IDS.includes(modelId);
}

export const CopilotCliVSCodeAssignmentContextKey = 'copilotCliVSCodeAssignmentContext';

/** Enable VS Code's generated init script for the SDK built-in shell tool. */
export const AgentHostShellToolInitScriptEnabledSettingId = 'chat.agentHost.shellTool.initScript.enabled';
