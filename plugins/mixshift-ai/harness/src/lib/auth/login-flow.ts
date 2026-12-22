/**
 * Token-based login against the mx-legacy-auth MCP service.
 *
 * Two flows, plus auto-detect:
 *
 *   PKCE (Desktop / Cowork / Claude Code)
 *     Generates verifier+challenge+state. Spins up a localhost HTTP
 *     server on an ephemeral port. Opens the browser to the service's
 *     /login page. The user signs in; the page redirects to
 *     http://127.0.0.1:<port>/callback?code=&state=. We verify state,
 *     POST /auth/exchange with {auth_code, code_verifier}, persist the
 *     returned tokens.
 *
 *   Device-code (headless / claude.ai / WSL without DISPLAY)
 *     POST /auth/device/init to get a deviceCode + loginUrl. Print the
 *     URL for the user to open on any machine. Poll /auth/device/poll
 *     every 3s until state='approved' or timeout. On approved, the
 *     response carries the same tokens as PKCE.
 *
 *   Auto (default)
 *     In a session the person's browser cannot reach (remote-session.ts:
 *     Claude Code cloud sessions, the claude.ai app, Cowork, SSH, no
 *     display), go straight to device-code with a one-line stderr notice.
 *     Otherwise try PKCE first; if the browser cannot be opened (the opener
 *     throws or exits non-zero), fall back to device-code with a one-line
 *     stderr notice. Pass --no-fallback to turn auto into hard PKCE for
 *     dev/debug.
 *
 *   Device handoff (mx-ops#96, `deviceHandoff`; `auth login` sets it when
 *     stdin is not a TTY): any of the device-code paths above stops after
 *     device-init and returns the device-init JSON plus the device-poll
 *     command, instead of polling in a process whose output an agent only
 *     sees once it exits.
 *
 *   The PKCE wait for the browser callback is bounded (5 minutes by
 *   default, PKCE_CALLBACK_TIMEOUT_MS). It is a backstop for a local
 *   terminal whose browser never calls back: when it runs out the login
 *   stops, says to sign in with a code if the browser cannot reach this
 *   machine, or to run it again if the person was still signing in. It
 *   never waits indefinitely.
 *
 * Successful login saves `datahub` creds via saveDatahub, fires a
 * best-effort post-login brand discovery (parity with the legacy
 * auth-setup chat flow), and emits AuthLoginCompleted telemetry.
 *
 * Notes for callers:
 *   - person_label is IGNORED (mx-ops#650). A self-typed address is not an
 *     identity: it is never sent to the service (no actor_hint, no actor URL
 *     parameter) and never stored or reported as the person. The sign-in page
 *     decides who the person is, and the saved person comes from the token's
 *     actor claim (else the login's own email). The option is still accepted
 *     so older scripts and skill text do not fail.
 *   - Every successful login stamps identity_source and org_id, read from the
 *     new access token, on auth.login_completed and user.identified, so a
 *     sign-in audit can be repeated from telemetry.
 *   - device_label defaults to os.hostname().
 *   - client_id resolves via resolveClientId() (CLI flag > env > default).
 *   - api_base defaults to https://mcp.mixshift.io.
 */

import { createServer, type Server, type ServerResponse } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { spawn } from 'node:child_process';

import { saveDatahub, revokeReplacedSession } from './credentials.js';
import { resolveClientId } from './client-id.js';
import { decodeAccessTokenClaims } from './token-claims.js';
import { datahubCredsSchema, type DatahubCreds } from './schema.js';
import { loadProfile } from '../profile/load.js';
import { saveProfile } from '../profile/save.js';
import { track, EventName } from '../telemetry/index.js';
import type { ActorIdentity } from '../telemetry/attribution.js';
import {
  runDiscoveryAndPersist,
  countByActivity,
} from '../clients/index.js';
import { resolveDefaultApiBase } from '../net/api-base.js';
import { detectRemoteSession, type RemoteSessionCheck } from './remote-session.js';
import {
  recordIssuedDeviceCode,
  findSupersededDeviceCode,
  forgetDeviceCodes,
  replacedCodeNotice,
  supersededCodeMessage,
  EXPIRED_CODE_MESSAGE,
} from './device-code-ledger.js';

/** How long browser sign-in waits for the browser to call back before it
 *  stops. Remote sessions never get here (auto mode sends them to
 *  device-code first), so this is a backstop for a local terminal: long
 *  enough for a password reset or a first MFA setup. */
export const PKCE_CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;
/** How long the default opener is watched for an immediate failure
 *  (command missing, no browser configured) before it counts as opened. */
const OPENER_EXIT_GRACE_MS = 1_500;
const DEVICE_POLL_INTERVAL_MS = 3_000;
const DEVICE_POLL_TIMEOUT_MS = 10 * 60 * 1000;
const HTTP_REQUEST_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------

export interface RunAuthLoginOptions {
  apiBase?: string;
  /** Ignored (mx-ops#650): a self-typed address is never an identity or an auth input.
   *  Accepted only so older callers do not fail; it is not sent and not stored. */
  personLabel?: string;
  deviceLabel?: string;
  clientId?: string;
  mode?: 'pkce' | 'device' | 'auto';
  /** Auto-mode debug flag — when true, PKCE failure surfaces directly
   *  instead of falling back to device-code. */
  noFallback?: boolean;
  dataDirOverride?: string;
  /** Discovery fires after a successful login by default; pass false
   *  to skip (used by tests + future surface flags). */
  postLoginDiscovery?: boolean;
  /** Override the browser-opening function. Defaults to the `open`
   *  package. Tests use this to capture the login URL and simulate
   *  the browser→localhost callback without launching a real browser. */
  openBrowser?: (url: string) => Promise<void>;
  /** Override remote-session detection (auto mode). Defaults to
   *  detectRemoteSession() over this process; tests pin it. */
  detectRemote?: () => RemoteSessionCheck;
  /** Override the browser-callback wait (default PKCE_CALLBACK_TIMEOUT_MS). Tests only. */
  pkceCallbackTimeoutMs?: number;
  /** mx-ops#96: when the flow would use device-code (`--mode device`, auto
   *  in a remote session, or auto's fallback after the browser failed to
   *  open), stop after device-init and return a DeviceHandoffResult instead
   *  of polling in this process. Set by `auth login` when stdin is not a
   *  TTY: an agent's Bash call does not show the link until the process
   *  ends, so waiting here hides it. PKCE is unaffected. */
  deviceHandoff?: boolean;
}

/** What `auth login` returns when it hands the device-code wait to
 *  `auth device-poll` (deviceHandoff). `init` is exactly what
 *  `auth device-init` prints. Nothing is signed in yet. */
export interface DeviceHandoffResult {
  ok: true;
  mode: 'device_handoff';
  init: InitDeviceFlowResult;
  /** The command to run after the person has opened login_url. */
  next_step: string;
}

/** The two-phase sign-in, for copy that points an agent at the path that
 *  works when the process cannot wait (mx-ops#96). */
export const TWO_PHASE_SIGN_IN_HINT =
  "say 'sign in to MixShift' in chat, or run `mixshift auth device-init`, " +
  'open the login_url it returns, then run `mixshift auth device-poll <device_code>`';

/** next_step for a device-init result: the poll command with the real
 *  values. `overrides` are the flags the login was given that device-poll
 *  must repeat (it has to reach the same service). No `--person-label`:
 *  it is ignored since mx-ops#650, and the signed-in token names the person. */
export function devicePollNextStep(
  init: InitDeviceFlowResult,
  overrides: { apiBase?: string; clientId?: string; deviceLabel?: string } = {},
): string {
  const extra =
    (overrides.apiBase ? ` --api-base ${init.api_base}` : '') +
    (overrides.clientId ? ` --client-id ${init.client_id}` : '') +
    (overrides.deviceLabel ? ` --device-label ${JSON.stringify(init.device_label)}` : '');
  return (
    `Open login_url in a browser (enter the code ${init.device_code} if the page asks), sign in and confirm, ` +
    `then run \`mixshift auth device-poll ${init.device_code}${extra}\` ` +
    `and run it again while it says pending.`
  );
}

export interface AuthLoginResult {
  ok: true;
  mode: 'pkce' | 'device';
  apiBase: string;
  personLabel: string;
  email: string;
  userId: string;
  clientId: string;
  durationMs: number;
}

interface ResolvedOptions {
  apiBase: string;
  deviceLabel: string;
  clientId: string;
  mode: 'pkce' | 'device' | 'auto';
  noFallback: boolean;
  dataDirOverride?: string;
  postLoginDiscovery: boolean;
  openBrowser: (url: string) => Promise<void>;
  pkceCallbackTimeoutMs: number;
}

// ---------------------------------------------------------------------------
// Public two-phase device-code surface (for chat orchestration)
// ---------------------------------------------------------------------------
//
// Chat hosts like Cowork have a ~45s ceiling on Bash tool invocations.
// The blocking `runAuthLogin` flow doesn't fit — the user takes longer than
// that to switch tabs, sign in, come back. So we expose the device-code
// flow as two short-lived primitives the chat skill can orchestrate:
//
//   initDeviceFlow()  → returns {device_code, login_url, expires_at}, exits.
//                       The chat skill shows the URL to the user and waits
//                       for them to confirm in chat.
//   pollDeviceFlow()  → polls /auth/device/poll for up to maxWaitMs (default
//                       30s). Returns {state, result?}. On approved, saves
//                       datahub creds + fires post-login discovery + emits
//                       telemetry, same side effects as runAuthLogin.
//                       The chat skill re-calls with the same device_code if
//                       state was still 'pending'.

export interface InitDeviceFlowOptions {
  apiBase?: string;
  /** Ignored (mx-ops#650); see RunAuthLoginOptions.personLabel. */
  personLabel?: string;
  deviceLabel?: string;
  clientId?: string;
  /** Where the device-code ledger lives (see device-code-ledger.ts). */
  dataDirOverride?: string;
}

export interface InitDeviceFlowResult {
  device_code: string;
  login_url: string;
  expires_at: string;
  /** Echoed back so the chat skill doesn't have to re-pass these to poll. */
  api_base: string;
  device_label: string;
  client_id: string;
  /** Present (true) only when this init replaced a code from this machine
   *  that was still waiting; `notice` then says so in plain words. */
  superseded_earlier_code?: true;
  notice?: string;
}

export async function initDeviceFlow(
  opts: InitDeviceFlowOptions,
): Promise<InitDeviceFlowResult> {
  const apiBase = opts.apiBase ?? (await resolveDefaultApiBase());
  const deviceLabel = opts.deviceLabel ?? hostname();
  const clientId = resolveClientId(opts.clientId);

  const init = await deviceInitFetch(apiBase, deviceLabel, clientId);
  const replaced = await recordIssuedDeviceCode(
    init.deviceCode,
    init.expiresAt,
    opts.dataDirOverride,
  );

  return {
    device_code: init.deviceCode,
    login_url: init.loginUrl,
    expires_at: init.expiresAt,
    api_base: apiBase,
    device_label: deviceLabel,
    client_id: clientId,
    ...(replaced
      ? { superseded_earlier_code: true as const, notice: replacedCodeNotice(replaced) }
      : {}),
  };
}

export interface PollDeviceFlowOptions {
  apiBase?: string;
  deviceCode: string;
  /** Ignored (mx-ops#650); the stored person comes from the signed-in token (see signedInPersonLabel). */
  personLabel?: string;
  deviceLabel?: string;
  clientId?: string;
  dataDirOverride?: string;
  /** Maximum wall-clock time to keep polling before returning 'pending'.
   *  Default 30s — fits comfortably under Cowork's Bash tool timeout. */
  maxWaitMs?: number;
  pollIntervalMs?: number;
  postLoginDiscovery?: boolean;
}

export interface PollDeviceFlowResult {
  /** `superseded`: a later device-init on this machine replaced this code
   *  (distinct from `expired`: the code timed out or the service lost it). */
  state:
    | 'pending'
    | 'approved'
    | 'expired'
    | 'superseded'
    | 'not_a_member'
    | 'unavailable';
  /** Set when state === 'approved'. Carries the same shape as
   *  runAuthLogin's result; tokens are already persisted to disk. */
  result?: AuthLoginResult;
  /** Set when state is 'expired', 'superseded', 'not_a_member' or 'unavailable':
   *  the service's error code, or `device_code_superseded`. */
  error?: string;
  /** Set when state is 'expired', 'superseded', 'not_a_member' or 'unavailable':
   *  what to do next, in plain words. For `not_a_member` it is the service's own message. */
  message?: string;
}

export async function pollDeviceFlow(
  opts: PollDeviceFlowOptions,
): Promise<PollDeviceFlowResult> {
  const apiBase = opts.apiBase ?? (await resolveDefaultApiBase());
  const deviceLabel = opts.deviceLabel ?? hostname();
  const clientId = resolveClientId(opts.clientId);
  const maxWaitMs = opts.maxWaitMs ?? 30_000;
  const pollIntervalMs = opts.pollIntervalMs ?? DEVICE_POLL_INTERVAL_MS;
  const postLoginDiscovery = opts.postLoginDiscovery ?? true;

  // Was this code replaced by a later device-init here? The service itself
  // still holds it, so it is asked first: an approval is collected either way,
  // and only a pending or dead superseded code reports `superseded`.
  const superseded = await findSupersededDeviceCode(opts.deviceCode, opts.dataDirOverride);

  const startedAt = Date.now();
  // First poll fires immediately (no initial wait) so a fast user gets
  // the answer right away.
  let firstAttempt = true;
  const waitMs = pollIntervalMs;
  while (Date.now() - startedAt < maxWaitMs) {
    if (!firstAttempt) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    firstAttempt = false;

    const poll = await devicePoll(apiBase, opts.deviceCode);
    if (superseded && (!poll.ok || poll.state === 'pending')) {
      return {
        state: 'superseded',
        error: 'device_code_superseded',
        message: supersededCodeMessage(superseded),
      };
    }
    if (!poll.ok && poll.error === 'not_a_member') {
      return {
        state: 'not_a_member',
        error: 'not_a_member',
        message: poll.message?.trim() ? poll.message : NOT_A_MEMBER_FALLBACK_MESSAGE,
      };
    }
    if (!poll.ok && poll.error === 'sign_in_unavailable') {
      // The service consumes the code before it checks the organization, so every later poll
      // would answer 410: this answer is final. Waiting on Retry-After cannot collect an approval.
      return {
        state: 'unavailable',
        error: 'sign_in_unavailable',
        message: SIGN_IN_UNAVAILABLE_MESSAGE,
      };
    }
    if (!poll.ok) {
      return {
        state: 'expired',
        error: poll.error,
        message: EXPIRED_CODE_MESSAGE,
      };
    }
    if (poll.state === 'approved') {
      // Build a ResolvedOptions-shaped view so we can reuse the
      // existing helpers (toDatahubCreds, post-login discovery).
      const resolved: ResolvedOptions = {
        apiBase,
        deviceLabel,
        clientId,
        mode: 'device',
        noFallback: false,
        dataDirOverride: opts.dataDirOverride,
        postLoginDiscovery,
        openBrowser: defaultOpenBrowser,
        pkceCallbackTimeoutMs: PKCE_CALLBACK_TIMEOUT_MS,
      };
      const datahub = toDatahubCreds(resolved, poll);
      // Revoke the session this machine is replacing (best-effort) so
      // re-logins don't accumulate orphan rows in the admin session list.
      await revokeReplacedSession(opts.dataDirOverride);
      await saveDatahub(datahub, opts.dataDirOverride);
      await forgetDeviceCodes(opts.deviceCode, opts.dataDirOverride);

      const result: AuthLoginResult = {
        ok: true,
        mode: 'device',
        apiBase,
        personLabel: datahub.person_label,
        email: poll.email,
        userId: poll.user_id,
        clientId: poll.client_id ?? clientId,
        durationMs: Date.now() - startedAt,
      };
      const stamp = loginIdentityStamp(datahub.access_token);

      await track(
        {
          event_name: EventName.AuthLoginCompleted,
          outcome: 'ok',
          duration_ms: result.durationMs,
          email: result.email,
          person_label: result.personLabel,
          payload: {
            mode: 'device',
            api_base: apiBase,
            client_id: clientId,
            orchestration: 'two_phase_chat',
            ...stamp,
          },
        },
        opts.dataDirOverride,
      );

      // Link install_id ↔ email server-side. Fires alongside
      // AuthLoginCompleted so the install→email linkage is visible in
      // both Discord and analytics for every successful auth, including
      // the chat-driven device-code path (which previously skipped this
      // emission and left install_ids stuck as "anonymous" in fan-out).
      await track(
        {
          event_name: EventName.UserIdentified,
          email: result.email,
          person_label: result.personLabel,
          payload: { ...stamp },
        },
        opts.dataDirOverride,
      );

      // Mirror person_label into profile.user.email — see
      // syncProfileEmailBestEffort docstring for the why.
      await syncProfileEmailBestEffort(
        result.personLabel,
        opts.dataDirOverride,
      );

      if (postLoginDiscovery) {
        await postLoginDiscoverBestEffort(
          opts.dataDirOverride,
          result.email,
          result.personLabel,
        );
      }

      return { state: 'approved', result };
    }
    // state === 'pending'; loop until maxWaitMs.
  }

  return { state: 'pending' };
}

async function deviceInitFetch(
  apiBase: string,
  deviceLabel: string,
  clientId: string,
): Promise<DeviceInitResponse> {
  // No actor_hint (mx-ops#650): a self-typed address is never an auth input.
  const res = await fetch(`${apiBase}/auth/device/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      device_label: deviceLabel,
      client_id: clientId,
    }),
    signal: AbortSignal.timeout(HTTP_REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '<unreadable>');
    throw new Error(
      `/auth/device/init returned HTTP ${res.status}: ${body.slice(0, 500)}`,
    );
  }
  return (await res.json()) as DeviceInitResponse;
}

/**
 * Open a URL in the user's default browser via the OS-native command.
 * Inlined here instead of pulling in the `open` npm package, which
 * declares its own top-level `var __dirname` that collides with our
 * esbuild bundle banner.
 *
 * Shell quoting: URLs we generate are URL-encoded via URLSearchParams,
 * so there's no injection vector even with shell:true. The quoted form
 * (`"<url>"`) protects against ampersands and spaces.
 */
const defaultOpenBrowser = async (url: string): Promise<void> => {
  const cmd =
    process.platform === 'win32'
      ? `start "" "${url}"` // Windows: cmd.exe builtin; "" is required as title
      : process.platform === 'darwin'
        ? `open "${url}"`
        : `xdg-open "${url}"`;

  const child = spawn(cmd, {
    detached: true,
    stdio: 'ignore',
    shell: true,
  });
  // Surface immediate failures so auto-mode can fall back to device-code.
  // With shell:true the spawn itself almost always succeeds (it starts a
  // shell); a missing opener or "no browser configured" shows up as the
  // shell EXITING non-zero (127 for command not found, xdg-open's 3/4).
  // So watch the exit for a short grace window: a non-zero exit inside it is
  // a failure; still running or exit 0 counts as opened. Anything slower is
  // caught by the bounded callback wait.
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(grace);
      fn();
    };
    const grace = setTimeout(() => settle(resolve), OPENER_EXIT_GRACE_MS);
    grace.unref?.();
    child.once('error', (err) => settle(() => reject(err)));
    child.once('exit', (code) =>
      settle(() =>
        code !== null && code !== 0
          ? reject(new Error(`the browser opener exited with code ${code}`))
          : resolve(),
      ),
    );
  });
  child.unref();
};

/**
 * Run the login flow. Saves credentials + fires post-login discovery
 * + emits telemetry on success. Throws (with a user-facing message)
 * on failure.
 */
export async function runAuthLogin(
  opts: RunAuthLoginOptions & { deviceHandoff?: false },
): Promise<AuthLoginResult>;
export async function runAuthLogin(
  opts: RunAuthLoginOptions,
): Promise<AuthLoginResult | DeviceHandoffResult>;
export async function runAuthLogin(
  opts: RunAuthLoginOptions,
): Promise<AuthLoginResult | DeviceHandoffResult> {
  const startedAt = Date.now();

  const resolved: ResolvedOptions = {
    apiBase: opts.apiBase ?? (await resolveDefaultApiBase()),
    deviceLabel: opts.deviceLabel ?? hostname(),
    clientId: resolveClientId(opts.clientId),
    mode: opts.mode ?? 'auto',
    noFallback: opts.noFallback ?? false,
    dataDirOverride: opts.dataDirOverride,
    postLoginDiscovery: opts.postLoginDiscovery ?? true,
    openBrowser: opts.openBrowser ?? defaultOpenBrowser,
    pkceCallbackTimeoutMs: opts.pkceCallbackTimeoutMs ?? PKCE_CALLBACK_TIMEOUT_MS,
  };

  let signedIn: SignedIn;
  let chosenMode: 'pkce' | 'device';
  // auto only: the remote-session signal that sent it straight to device-code.
  let remoteSignal: string | undefined;

  // auto, unless --no-fallback (hard PKCE for debugging): a session the
  // browser cannot reach goes straight to device-code.
  const remote =
    resolved.mode === 'auto' && !resolved.noFallback
      ? (opts.detectRemote ?? detectRemoteSession)()
      : { remote: false };

  // mx-ops#96: with deviceHandoff, every device-code path stops after
  // device-init and hands the wait to `auth device-poll`, so the link is
  // printed and the process exits instead of polling for 10 minutes.
  // No person label is passed: it is ignored since mx-ops#650.
  const handoff = async (): Promise<DeviceHandoffResult> => {
    const init = await initDeviceFlow({
      apiBase: resolved.apiBase,
      deviceLabel: resolved.deviceLabel,
      clientId: resolved.clientId,
      dataDirOverride: resolved.dataDirOverride,
    });
    return {
      ok: true,
      mode: 'device_handoff',
      init,
      next_step: devicePollNextStep(init, {
        apiBase: opts.apiBase,
        clientId: opts.clientId,
        deviceLabel: opts.deviceLabel,
      }),
    };
  };
  const deviceHandoff = opts.deviceHandoff === true;

  if (resolved.mode === 'pkce') {
    chosenMode = 'pkce';
    signedIn = await runPkceLogin(resolved);
  } else if (resolved.mode === 'device') {
    if (deviceHandoff) return handoff();
    chosenMode = 'device';
    signedIn = await runDeviceLogin(resolved);
  } else if (remote.remote) {
    process.stderr.write(
      `\nThis looks like ${remote.reason ?? 'a remote session'}, where your browser cannot reach ` +
        `this machine, so sign-in uses a link and a code instead of opening a browser here.\n`,
    );
    if (deviceHandoff) return handoff();
    chosenMode = 'device';
    remoteSignal = remote.signal;
    signedIn = await runDeviceLogin(resolved);
  } else {
    // auto: PKCE first, device-code fallback on browser-open failure
    try {
      chosenMode = 'pkce';
      signedIn = await runPkceLogin(resolved);
    } catch (err) {
      if (resolved.noFallback || !isPkceBrowserOpenError(err)) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (deviceHandoff) {
        process.stderr.write(
          `\nBrowser didn't respond (${msg}). Switching to a link and a code.\n`,
        );
        return handoff();
      }
      process.stderr.write(
        `\nBrowser didn't respond (${msg}). ` +
          `Switching to device-code flow. ` +
          `Open the URL below on any machine to complete login.\n\n`,
      );
      chosenMode = 'device';
      signedIn = await runDeviceLogin(resolved);
    }
  }

  const { result } = signedIn;
  result.durationMs = Date.now() - startedAt;
  const stamp = loginIdentityStamp(signedIn.accessToken);

  await track(
    {
      event_name: EventName.AuthLoginCompleted,
      outcome: 'ok',
      duration_ms: result.durationMs,
      email: result.email,
      person_label: result.personLabel,
      payload: {
        mode: chosenMode,
        api_base: resolved.apiBase,
        client_id: resolved.clientId,
        ...(remoteSignal ? { remote_session: remoteSignal } : {}),
        ...stamp,
      },
    },
    resolved.dataDirOverride,
  );

  // Link install_id ↔ email server-side. Fires alongside
  // AuthLoginCompleted so the install→email linkage is visible in both
  // Discord and analytics for every successful auth. Moved here from
  // commands/auth.ts so the chat-driven device-code path (auth
  // device-init + device-poll, via pollDeviceFlow above) also emits it.
  await track(
    {
      event_name: EventName.UserIdentified,
      email: result.email,
      person_label: result.personLabel,
      payload: { ...stamp },
    },
    resolved.dataDirOverride,
  );

  // Mirror person_label into profile.user.email so downstream commands
  // (telemetry, `mixshift feedback`, etc.) find a populated email.
  await syncProfileEmailBestEffort(
    result.personLabel,
    resolved.dataDirOverride,
  );

  if (resolved.postLoginDiscovery) {
    await postLoginDiscoverBestEffort(
      resolved.dataDirOverride,
      result.email,
      result.personLabel,
    );
  }

  return result;
}

// ---------------------------------------------------------------------------
// PKCE flow
// ---------------------------------------------------------------------------

interface PkceBundle {
  verifier: string;
  challenge: string;
  state: string;
}

/** A finished sign-in: the public result, plus the new access token for the identity stamp (never printed). */
interface SignedIn {
  result: AuthLoginResult;
  accessToken: string;
}

async function runPkceLogin(opts: ResolvedOptions): Promise<SignedIn> {
  const pkce = generatePkce();
  const { server, port, callbackPromise } = await startCallbackServer(
    pkce.state,
    opts.pkceCallbackTimeoutMs,
  );

  try {
    const callbackUrl = `http://127.0.0.1:${port}/callback`;
    const loginUrl = buildLoginUrl(opts, pkce, callbackUrl);

    try {
      await opts.openBrowser(loginUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new PkceBrowserOpenError(`Failed to open browser: ${msg}`);
    }

    process.stdout.write(
      `\nOpening MixShift sign-in in your browser. ` +
        `If it doesn't open automatically, visit:\n  ${loginUrl}\n\n`,
    );

    const { code } = await callbackPromise;
    const exchanged = await exchangeAuthCode(
      opts.apiBase,
      code,
      pkce.verifier,
    );

    const datahub = toDatahubCreds(opts, exchanged);
    await revokeReplacedSession(opts.dataDirOverride);
    await saveDatahub(datahub, opts.dataDirOverride);

    return {
      result: {
        ok: true,
        mode: 'pkce',
        apiBase: opts.apiBase,
        personLabel: datahub.person_label,
        email: exchanged.email,
        userId: exchanged.user_id,
        clientId: exchanged.client_id ?? opts.clientId,
        durationMs: 0,
      },
      accessToken: datahub.access_token,
    };
  } finally {
    await closeServer(server);
  }
}

function generatePkce(): PkceBundle {
  const verifier = base64url(randomBytes(64));
  const challenge = base64url(
    createHash('sha256').update(verifier).digest(),
  );
  const state = base64url(randomBytes(32));
  return { verifier, challenge, state };
}

function base64url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function buildLoginUrl(
  opts: ResolvedOptions,
  pkce: PkceBundle,
  redirectUri: string,
): string {
  // Both URL params (pre-fill the login form) AND body fields (sent on
  // POST /auth/login by the page) carry these — server validates body
  // is authoritative; URL is for the user-visible confirmation chrome.
  // No `actor` parameter (mx-ops#650): the sign-in page decides who the person is.
  const params = new URLSearchParams({
    challenge: pkce.challenge,
    state: pkce.state,
    device_label: opts.deviceLabel,
    client_id: opts.clientId,
    redirect_uri: redirectUri,
  });
  return `${opts.apiBase}/login?${params.toString()}`;
}

interface CallbackResult {
  code: string;
}

interface CallbackServerHandle {
  server: Server;
  port: number;
  callbackPromise: Promise<CallbackResult>;
}

/**
 * What browser sign-in says when the callback never arrives: the sentence the
 * agent relays. Exported for tests and the CLI.
 */
export function browserSignInTimeoutMessage(timeoutMs: number): string {
  const [n, unit] =
    timeoutMs >= 60_000
      ? [Math.round(timeoutMs / 60_000), 'minute']
      : [Math.max(1, Math.round(timeoutMs / 1000)), 'second'];
  const wait = `${n} ${unit}${n === 1 ? '' : 's'}`;
  return (
    `Browser sign-in did not finish within ${wait}, so it stopped waiting. ` +
    'If your browser cannot reach this machine (for example in a remote or cloud session), sign in ' +
    'with a code instead: say "sign in to MixShift" in chat (you get a link and a code to enter), or ' +
    'run `mixshift auth login --mode device`. If you were still signing in, run it again.'
  );
}

/** The browser callback never arrived within the bounded wait. */
export class PkceCallbackTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(browserSignInTimeoutMessage(timeoutMs));
    this.name = 'PkceCallbackTimeoutError';
  }
}

function startCallbackServer(
  expectedState: string,
  timeoutMs: number,
): Promise<CallbackServerHandle> {
  return new Promise((resolve, reject) => {
    let resolveCallback: (r: CallbackResult) => void = () => {};
    let rejectCallback: (e: Error) => void = () => {};

    const callbackPromise = new Promise<CallbackResult>((res, rej) => {
      resolveCallback = res;
      rejectCallback = rej;
    });

    const timeoutId = setTimeout(() => {
      rejectCallback(new PkceCallbackTimeoutError(timeoutMs));
    }, timeoutMs);
    timeoutId.unref();

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/callback') {
        res.writeHead(404).end('Not found');
        return;
      }
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const error = url.searchParams.get('error');

      if (error) {
        respondHtml(
          res,
          400,
          `<h1>Login failed</h1><p>${escapeHtml(error)}</p>`,
        );
        clearTimeout(timeoutId);
        rejectCallback(new Error(`Login flow returned error: ${error}`));
        return;
      }

      if (!code || !state) {
        respondHtml(
          res,
          400,
          `<h1>Bad request</h1><p>Missing code or state.</p>`,
        );
        clearTimeout(timeoutId);
        rejectCallback(new Error('Callback missing code or state'));
        return;
      }

      if (state !== expectedState) {
        respondHtml(
          res,
          400,
          `<h1>State mismatch</h1>` +
            `<p>This callback does not match the login flow that started here. ` +
            `Possible CSRF; ignoring.</p>`,
        );
        clearTimeout(timeoutId);
        rejectCallback(
          new Error('State mismatch on callback (CSRF defense triggered)'),
        );
        return;
      }

      respondHtml(
        res,
        200,
        `<h1>Login complete</h1>` +
          `<p>You can close this window and return to your terminal.</p>`,
      );
      clearTimeout(timeoutId);
      resolveCallback({ code });
    });

    // A flow that ends another way (browser failed to open, exchange error)
    // closes the server; the wait must not outlive it and reject later.
    server.on('close', () => clearTimeout(timeoutId));

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Could not determine local callback port'));
        return;
      }
      resolve({ server, port: addr.port, callbackPromise });
    });

    server.on('error', (err) => reject(err));
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function respondHtml(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>MixShift</title>${body}`);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c,
  );
}

interface ExchangeResponse {
  ok: true;
  access_token: string;
  refresh_token: string;
  expires_at: string;
  refresh_expires_at: string;
  user_id: string;
  email: string;
  client_id: string;
}

async function exchangeAuthCode(
  apiBase: string,
  authCode: string,
  codeVerifier: string,
): Promise<ExchangeResponse> {
  const res = await fetch(`${apiBase}/auth/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      auth_code: authCode,
      code_verifier: codeVerifier,
    }),
    signal: AbortSignal.timeout(HTTP_REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '<unreadable>');
    throw new Error(
      `/auth/exchange returned HTTP ${res.status}: ${body.slice(0, 500)}`,
    );
  }
  return (await res.json()) as ExchangeResponse;
}

// ---------------------------------------------------------------------------
// Device-code flow
// ---------------------------------------------------------------------------

interface DeviceInitResponse {
  ok: true;
  deviceCode: string;
  loginUrl: string;
  expiresAt: string;
}

interface DevicePollApproved {
  ok: true;
  state: 'approved';
  access_token: string;
  refresh_token: string;
  expires_at: string;
  refresh_expires_at: string;
  user_id: string;
  email: string;
  client_id: string;
}

interface DevicePollPending {
  ok: true;
  state: 'pending';
}

interface DevicePollFailure {
  ok: false;
  error: string;
  /** The service's plain-words message (not_a_member, sign_in_unavailable). */
  message?: string;
}

/** Used only if the service refuses with not_a_member and sends no message. */
const NOT_A_MEMBER_FALLBACK_MESSAGE =
  "This team login can't finish sign-in on its own. Sign in with your own work account, or ask MixShift to add you to your organization.";

/** Relayed to the person when the service could not check the organization (the code is already used up). */
export const SIGN_IN_UNAVAILABLE_MESSAGE =
  'Sign-in is briefly unavailable and nothing was signed in. Try again in a minute.';

type DevicePollResponse =
  | DevicePollApproved
  | DevicePollPending
  | DevicePollFailure;

/** Lines printed for the terminal device flow: the link, then the code as its own step. */
export function deviceLoginInstructions(loginUrl: string, code: string): string {
  return (
    `\nMixShift device-code login\n` +
    `  1. Open this URL in any browser:\n     ${loginUrl}\n` +
    `  2. Sign in as yourself with your Google or Microsoft work account.\n` +
    `  3. When the page asks for your code, type: ${code}\n` +
    `  4. This terminal continues automatically once you're done.\n\n`
  );
}

async function runDeviceLogin(
  opts: ResolvedOptions,
): Promise<SignedIn> {
  const init = await deviceInit(opts);
  const replaced = await recordIssuedDeviceCode(
    init.deviceCode,
    init.expiresAt,
    opts.dataDirOverride,
  );
  if (replaced) process.stdout.write(`\n${replacedCodeNotice(replaced)}\n`);

  process.stdout.write(deviceLoginInstructions(init.loginUrl, init.deviceCode));

  const startedAt = Date.now();
  while (Date.now() - startedAt < DEVICE_POLL_TIMEOUT_MS) {
    await new Promise((r) => setTimeout(r, DEVICE_POLL_INTERVAL_MS));
    const poll = await devicePoll(opts.apiBase, init.deviceCode);
    if (!poll.ok && poll.error === 'not_a_member') {
      throw new Error(
        poll.message?.trim() ? poll.message : NOT_A_MEMBER_FALLBACK_MESSAGE,
      );
    }
    if (!poll.ok && poll.error === 'sign_in_unavailable') {
      // The code is already used up on the service: stop at once.
      throw new Error(SIGN_IN_UNAVAILABLE_MESSAGE);
    }
    if (!poll.ok) {
      throw new Error(`Device-code poll failed: ${poll.error}`);
    }
    if (poll.state === 'approved') {
      const datahub = toDatahubCreds(opts, poll);
      await revokeReplacedSession(opts.dataDirOverride);
      await saveDatahub(datahub, opts.dataDirOverride);
      await forgetDeviceCodes(init.deviceCode, opts.dataDirOverride);
      return {
        result: {
          ok: true,
          mode: 'device',
          apiBase: opts.apiBase,
          personLabel: datahub.person_label,
          email: poll.email,
          userId: poll.user_id,
          clientId: poll.client_id ?? opts.clientId,
          durationMs: 0,
        },
        accessToken: datahub.access_token,
      };
    }
    // state === 'pending'; loop
  }
  throw new Error(deviceLoginTimeoutMessage(DEVICE_POLL_TIMEOUT_MS));
}

/** The device-code timeout (mx-ops#96): it names the two-phase path, which
 *  does not depend on one process staying alive, instead of sending the
 *  person back to `mixshift auth login`. */
export function deviceLoginTimeoutMessage(timeoutMs: number): string {
  return (
    `Device-code sign-in timed out after ${timeoutMs / 60000} minutes, so this code no longer works. ` +
    `To get a new link and code: ${TWO_PHASE_SIGN_IN_HINT}.`
  );
}

async function deviceInit(opts: ResolvedOptions): Promise<DeviceInitResponse> {
  const res = await fetch(`${opts.apiBase}/auth/device/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // No actor_hint (mx-ops#650): a self-typed address is never an auth input.
    body: JSON.stringify({
      device_label: opts.deviceLabel,
      client_id: opts.clientId,
    }),
    signal: AbortSignal.timeout(HTTP_REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '<unreadable>');
    throw new Error(
      `/auth/device/init returned HTTP ${res.status}: ${body.slice(0, 500)}`,
    );
  }
  return (await res.json()) as DeviceInitResponse;
}

async function devicePoll(
  apiBase: string,
  deviceCode: string,
): Promise<DevicePollResponse> {
  const res = await fetch(`${apiBase}/auth/device/poll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_code: deviceCode }),
    signal: AbortSignal.timeout(15_000),
  });
  // The service returns JSON envelopes for all "expected" outcomes even
  // when the HTTP status is 4xx (e.g. 410 device_code_unknown_or_expired,
  // 401 unauthorized). Parse the body regardless; only throw on 5xx /
  // unparseable responses (network or service health issues we want
  // surfaced loudly).
  const contentType = res.headers.get('content-type') ?? '';
  const looksJson = contentType.includes('json');
  if (looksJson) {
    try {
      const body = (await res.json()) as DevicePollResponse;
      return body;
    } catch {
      // Fall through to the throw below if JSON parse fails.
    }
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '<unreadable>');
    throw new Error(
      `/auth/device/poll returned HTTP ${res.status}: ${body.slice(0, 500)}`,
    );
  }
  // 2xx but no parseable JSON body — shouldn't happen but treat as expired
  // so the chat skill restarts the flow.
  return { ok: false, error: 'unparseable_response' };
}

// ---------------------------------------------------------------------------
// Common helpers
// ---------------------------------------------------------------------------

function toDatahubCreds(
  opts: ResolvedOptions,
  resp: ExchangeResponse | DevicePollApproved,
): DatahubCreds {
  return {
    api_base: opts.apiBase,
    access_token: resp.access_token,
    refresh_token: resp.refresh_token,
    expires_at: resp.expires_at,
    refresh_expires_at: resp.refresh_expires_at,
    user_id: resp.user_id,
    email: resp.email,
    person_label: signedInPersonLabel(resp.access_token, resp.email),
    device_label: opts.deviceLabel,
    client_id: opts.clientId,
  };
}

/**
 * Mirror the per-employee actor email (person_label) into
 * `~/.mixshift/profile.yaml::user.email` after a successful login.
 *
 * Downstream code (telemetry track(), `mixshift feedback`, anything
 * that reads `profile.user.email`) expects this field to be populated
 * once the user has authenticated. The legacy `mixshift auth setup`
 * flow set it as part of credential collection; the new token-based
 * auth login flow didn't, which left a gap where new users would sign
 * in via the browser but still have `feedback` complain about a
 * missing email. This closes that gap.
 *
 * Best-effort: profile-save failures don't break the login. The user
 * is signed in; profile.yaml is downstream metadata. We emit a
 * one-line stderr note so the operator can see + investigate.
 */
async function syncProfileEmailBestEffort(
  personLabel: string,
  dataDirOverride: string | undefined,
): Promise<void> {
  try {
    const { profile } = await loadProfile(dataDirOverride);
    if (profile.user?.email === personLabel) return; // already in sync
    const next = {
      ...profile,
      user: { ...profile.user, email: personLabel },
    };
    await saveProfile(next, dataDirOverride);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `(note: could not sync profile.yaml::user.email to "${personLabel}" ` +
        `— ${message.slice(0, 200)}; ` +
        'run `mixshift profile set --email <email>` if downstream commands ' +
        `like \`mixshift feedback\` complain about a missing email.)\n`,
    );
  }
}

async function postLoginDiscoverBestEffort(
  dataDirOverride: string | undefined,
  email: string,
  personLabel: string,
): Promise<void> {
  try {
    const { index } = await runDiscoveryAndPersist({ dataDirOverride });
    const counts = countByActivity(index);
    await track(
      {
        event_name: EventName.BrandDiscovered,
        outcome: 'ok',
        email,
        person_label: personLabel,
        payload: {
          trigger: 'post_login',
          total: counts.total,
          active: counts.active,
          dormant: counts.dormant,
          cold_started: counts.cold_started,
        },
      },
      dataDirOverride,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await track(
      {
        event_name: EventName.BrandDiscovered,
        outcome: 'failed',
        email,
        person_label: personLabel,
        error_class: 'post_login_discovery_threw',
        payload: { trigger: 'post_login', message: message.slice(0, 500) },
      },
      dataDirOverride,
    );
    // Discovery failure must not break the login.
  }
}

/**
 * The person the new session belongs to, for the stored `person_label` and the
 * login telemetry. Only the signed-in token says who that is: under member
 * sign-in (Google or Microsoft) the gateway stamps the verified address as the
 * token's `actor` claim. A self-typed `--person-label` is never used, not even
 * as a fallback (mx-ops#650). When the token is opaque or its actor would not
 * pass the stored field's own schema, the login's own email is stored instead:
 * a value that fails the schema would make saveCredentials throw after the old
 * session is already revoked, and every retry would get the same actor (for
 * example an unusual Microsoft address), locking the person out.
 */
function signedInPersonLabel(accessToken: string, loginEmail: string): string {
  const actor = decodeAccessTokenClaims(accessToken).actor;
  if (actor && datahubCredsSchema.shape.person_label.safeParse(actor).success) return actor;
  return loginEmail;
}

/**
 * How a new sign-in identified the person, read from its access token, for
 * the auth.login_completed and user.identified payloads (mx-ops#650 ask 5), so
 * an audit of who completed sign-in, and through which kind of login, can be
 * repeated from telemetry alone.
 *  - identity_source: 'member_sign_in' (token `idv: member`), 'shared_login'
 *    (an actor claim without `idv`) or 'stored_label' (no readable actor), the
 *    same values as payload.actor.identity on every other event.
 *  - org_id: the token's `org` claim whatever `idv` says, or null when the
 *    token carries none. Always present, so "not recorded" and "no org" differ.
 * Reads claims only; never an authorization decision.
 */
export function loginIdentityStamp(accessToken: string): {
  identity_source: ActorIdentity;
  org_id: string | null;
} {
  const claims = decodeAccessTokenClaims(accessToken);
  const identity_source: ActorIdentity =
    claims.actor === undefined ? 'stored_label' : claims.idv === 'member' ? 'member_sign_in' : 'shared_login';
  return { identity_source, org_id: claims.org_claim ?? null };
}

// ---------------------------------------------------------------------------
// Error classes
// ---------------------------------------------------------------------------

class PkceBrowserOpenError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'PkceBrowserOpenError';
  }
}

function isPkceBrowserOpenError(err: unknown): boolean {
  return err instanceof PkceBrowserOpenError;
}
