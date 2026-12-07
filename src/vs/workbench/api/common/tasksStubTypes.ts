/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Constant-only remnants of the removed tasks feature. These definitions exist only so that the
 * extension host protocol and the (stubbed) `vscode.tasks` API surface keep compiling and
 * running. Nothing here is backed by a service; the main thread side is a no-op.
 */

/**
 * Pseudo workspace folder key used for user-level (settings) tasks.
 */
export const USER_TASKS_GROUP_KEY = 'settings';

export const TASKS_NOT_SUPPORTED_MESSAGE = 'Tasks are not supported in this build.';
