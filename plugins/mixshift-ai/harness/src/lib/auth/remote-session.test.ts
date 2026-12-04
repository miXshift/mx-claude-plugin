import { describe, it, expect } from 'vitest';
import { detectRemoteSession, type RemoteSessionInputs } from './remote-session.js';

/** A desktop Linux baseline (a display, no remote markers): local. */
function inputs(over: Partial<RemoteSessionInputs> & { env?: NodeJS.ProcessEnv } = {}): RemoteSessionInputs {
  return {
    platform: over.platform ?? 'linux',
    paths: over.paths ?? ['/home/me/.claude/plugins/mixshift-ai/harness/dist/cli.js'],
    env: { DISPLAY: ':0', ...over.env },
  };
}

describe('detectRemoteSession (mx-ops#508)', () => {
  it('a desktop with a display and no remote markers is local', () => {
    expect(detectRemoteSession(inputs())).toEqual({ remote: false });
    expect(detectRemoteSession(inputs({ platform: 'darwin', env: { DISPLAY: undefined } }))).toEqual({ remote: false });
    expect(detectRemoteSession(inputs({ platform: 'win32', env: { DISPLAY: undefined } }))).toEqual({ remote: false });
    // Local Claude Code alone is not remote.
    expect(detectRemoteSession(inputs({ env: { CLAUDECODE: '1' } }))).toEqual({ remote: false });
  });

  it('Claude Code cloud sessions (Claude Code on the web) are remote', () => {
    expect(detectRemoteSession(inputs({ env: { CLAUDE_CODE_REMOTE: 'true' } }))).toMatchObject({
      remote: true,
      signal: 'claude_code_remote',
    });
    expect(detectRemoteSession(inputs({ env: { CLAUDE_CODE_REMOTE_SESSION_ID: 'cse_x' } })).signal).toBe(
      'claude_code_remote',
    );
    expect(detectRemoteSession(inputs({ env: { CLAUDE_CODE_REMOTE: 'false' } })).remote).toBe(false);
  });

  it('Cowork env and the cloud-session payload path are remote', () => {
    expect(detectRemoteSession(inputs({ env: { COWORK: '1' } })).signal).toBe('cowork_env');
    expect(detectRemoteSession(inputs({ env: { COWORK_VERSION: '1.2.3' } })).signal).toBe('cowork_env');
    expect(detectRemoteSession(inputs({ env: { COWORK_PLUGIN_HOST: 'x' } })).signal).toBe('cowork_env');
    expect(
      detectRemoteSession(inputs({ paths: ['/sessions/abc/mnt/.remote-plugins/plugin_1/harness/dist/cli.js'] })).signal,
    ).toBe('cloud_session_path');
    // Anchored: a lookalike directory name does not match.
    expect(detectRemoteSession(inputs({ paths: ['/home/me/sessions/foo.remote-plugins-old/cli.js'] })).remote).toBe(false);
  });

  it('SSH shells are remote, even on macOS', () => {
    expect(detectRemoteSession(inputs({ platform: 'darwin', env: { SSH_CONNECTION: '1.2.3.4 5 6.7.8.9 22' } })).signal).toBe('ssh');
    expect(detectRemoteSession(inputs({ env: { SSH_TTY: '/dev/pts/0' } })).signal).toBe('ssh');
    expect(detectRemoteSession(inputs({ platform: 'win32', env: { SSH_CLIENT: '1.2.3.4 5 22' } })).signal).toBe('ssh');
  });

  it('Linux with no display is remote; a Wayland display counts as a display', () => {
    expect(detectRemoteSession(inputs({ env: { DISPLAY: undefined } }))).toMatchObject({ remote: true, signal: 'no_display' });
    expect(detectRemoteSession(inputs({ env: { DISPLAY: undefined, WAYLAND_DISPLAY: 'wayland-0' } })).remote).toBe(false);
  });

  it('MIXSHIFT_REMOTE_SESSION overrides detection both ways', () => {
    expect(detectRemoteSession(inputs({ env: { MIXSHIFT_REMOTE_SESSION: '1' } }))).toMatchObject({
      remote: true,
      signal: 'env_override',
    });
    expect(detectRemoteSession(inputs({ env: { MIXSHIFT_REMOTE_SESSION: 'false', CLAUDE_CODE_REMOTE: 'true' } }))).toEqual({
      remote: false,
    });
    // An unrecognized value is ignored, not treated as an override.
    expect(detectRemoteSession(inputs({ env: { MIXSHIFT_REMOTE_SESSION: 'maybe' } })).remote).toBe(false);
  });

  it('every remote answer carries a plain reason for the one-line notice', () => {
    const r = detectRemoteSession(inputs({ env: { CLAUDE_CODE_REMOTE: 'true' } }));
    expect(r.reason).toBe('a cloud Claude Code session (for example Claude Code on the web)');
  });
});
