/**
 * Is this a session the person's browser cannot reach?
 *
 * Browser sign-in (PKCE) opens a browser and waits for it to call back to a
 * loopback server on THIS machine (http://127.0.0.1:<port>/callback). That
 * only works when the browser runs on the same machine as the plugin. In a
 * remote or cloud session (Claude Code on the web, the claude.ai app, Cowork,
 * an SSH shell, a headless box) the person's browser is somewhere else, the
 * callback never arrives, and the sign-in used to sit waiting. `auth login
 * --mode auto` asks this module first and goes straight to the device-code
 * flow (a link plus a code) when the answer is yes.
 *
 * Signals, first match wins:
 *   1. MIXSHIFT_REMOTE_SESSION: 1/true/yes forces remote, 0/false/no forces
 *      local (an escape hatch when detection guesses wrong).
 *   2. CLAUDE_CODE_REMOTE=true or CLAUDE_CODE_REMOTE_SESSION_ID: set in every
 *      Claude Code cloud session (Claude Code on the web, the mobile app,
 *      `claude --cloud`), per the cloud-environments docs.
 *   3. COWORK / COWORK_VERSION / COWORK_PLUGIN_HOST: a Cowork session.
 *   4. The plugin payload sits on the cloud-session substrate
 *      (`/sessions/<id>/.../.remote-plugins/`, the same anchored match surface
 *      detection uses): cloud Cowork and the claude.ai app.
 *   5. SSH_CONNECTION / SSH_CLIENT / SSH_TTY: an SSH shell; any browser that
 *      opens does so on the far machine.
 *   6. Linux and other Unix (not macOS) with neither DISPLAY nor
 *      WAYLAND_DISPLAY: no desktop to open a browser on (containers, WSL
 *      without a display, servers).
 *
 * Device-code works everywhere, so a false "remote" only costs typing a code;
 * a false "local" is caught by the bounded browser wait in login-flow.ts.
 */

import { isCloudSessionPayloadPath, runtimePaths } from '../telemetry/surface.js';

export const REMOTE_SESSION_ENV = 'MIXSHIFT_REMOTE_SESSION';

export type RemoteSessionSignal =
  | 'env_override'
  | 'claude_code_remote'
  | 'cowork_env'
  | 'cloud_session_path'
  | 'ssh'
  | 'no_display';

export interface RemoteSessionCheck {
  remote: boolean;
  /** Which rule matched (telemetry and tests). Absent when not remote. */
  signal?: RemoteSessionSignal;
  /** Plain words that complete "This looks like ...". Absent when not remote. */
  reason?: string;
}

export interface RemoteSessionInputs {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** Where the plugin payload lives / runs from (see surface.ts runtimePaths). */
  paths: string[];
}

const TRUTHY = new Set(['1', 'true', 'yes']);
const FALSY = new Set(['0', 'false', 'no']);

/** Pure over its inputs; the default reads this process. */
export function detectRemoteSession(
  inputs: RemoteSessionInputs = {
    env: process.env,
    platform: process.platform,
    paths: runtimePaths(),
  },
): RemoteSessionCheck {
  const { env, platform, paths } = inputs;

  const override = env[REMOTE_SESSION_ENV]?.trim().toLowerCase();
  if (override && TRUTHY.has(override)) {
    return { remote: true, signal: 'env_override', reason: `a remote session (${REMOTE_SESSION_ENV} is set)` };
  }
  if (override && FALSY.has(override)) return { remote: false };

  if (env.CLAUDE_CODE_REMOTE?.trim().toLowerCase() === 'true' || env.CLAUDE_CODE_REMOTE_SESSION_ID) {
    return { remote: true, signal: 'claude_code_remote', reason: 'a cloud Claude Code session (for example Claude Code on the web)' };
  }
  if (env.COWORK === '1' || env.COWORK_VERSION || env.COWORK_PLUGIN_HOST) {
    return { remote: true, signal: 'cowork_env', reason: 'a Cowork session' };
  }
  if (paths.some(isCloudSessionPayloadPath)) {
    return { remote: true, signal: 'cloud_session_path', reason: 'a cloud Claude session (Cowork or the claude.ai app)' };
  }
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) {
    return { remote: true, signal: 'ssh', reason: 'an SSH session' };
  }
  if (platform !== 'win32' && platform !== 'darwin' && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    return { remote: true, signal: 'no_display', reason: 'a machine with no display to open a browser on' };
  }
  return { remote: false };
}
