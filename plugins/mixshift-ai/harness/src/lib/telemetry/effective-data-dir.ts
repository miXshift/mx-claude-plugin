/**
 * The data dir a CLI invocation's own telemetry belongs to (mx-ops#99).
 *
 * cli.ts runs three cross-cutting telemetry steps on every invocation: the
 * first-run consent notice, the lifecycle events (cli.command_run, and the
 * synthetic plugin.installed when the install id is new) and the exit flush.
 * They used to run against the default data dir (MIXSHIFT_DATA_DIR, else
 * ~/.mixshift) whatever the command was told or found:
 *
 *   - `--data-dir <path>` is a root option, but those steps ran before
 *     commander parsed argv, so they never saw it.
 *   - `task preflight` finds the real data dir (a granted anchor folder) by
 *     scanning the sandbox (sessions_scan, cwd_scan). In a fresh Cowork
 *     sandbox the default dir is a throwaway home with no install id, so
 *     every scheduled run minted a new anonymous install there and sent a
 *     plugin.installed, a consent.acknowledged and an unattributed
 *     cli.command_run from it.
 *
 * This module gives cli.ts the dir to use: the `--data-dir` value read from
 * argv up front, or the dir a command hands back once it has resolved one
 * (setEffectiveDataDir). Telemetry still never breaks the CLI: these are pure
 * argv reads and a module-level variable.
 */

/** Root options that take a value as the next argv token. */
const ROOT_OPTIONS_WITH_VALUE = new Set(['--data-dir', '--surface']);

let effectiveDataDir: string | undefined;

/**
 * Record the data dir this invocation actually works in. Called by a command
 * that resolves its own dir (today `task preflight`, after discovery), so the
 * lifecycle events, the consent state and the exit flush use the same dir as
 * the command's own events. The last call wins.
 */
export function setEffectiveDataDir(dir: string): void {
  effectiveDataDir = dir;
}

/** The dir a command handed back, if any. */
export function getEffectiveDataDir(): string | undefined {
  return effectiveDataDir;
}

/** Test seam: forget a dir handed back by an earlier call. */
export function resetEffectiveDataDir(): void {
  effectiveDataDir = undefined;
}

/**
 * The `--data-dir` value in argv (`--data-dir <path>` or `--data-dir=<path>`),
 * read without commander because cli.ts needs it before parsing. Like
 * commander, the last one wins, and nothing after a bare `--` is an option.
 * `argv` is the full process.argv (node, script, then the arguments).
 */
export function dataDirFromArgv(argv: readonly string[]): string | undefined {
  let found: string | undefined;
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') break;
    if (a === '--data-dir') {
      const next = args[i + 1];
      if (next !== undefined && next !== '--') {
        found = next;
        i++;
      }
    } else if (a.startsWith('--data-dir=')) {
      const value = a.slice('--data-dir='.length);
      if (value) found = value;
    }
  }
  return found || undefined;
}

/**
 * The first two command words in argv (`task`, `preflight`), skipping root
 * options and their values, so `mixshift --json --data-dir X task preflight`
 * reads the same as `mixshift task preflight`.
 */
export function commandWords(argv: readonly string[]): string[] {
  const words: string[] = [];
  const args = argv.slice(2);
  for (let i = 0; i < args.length && words.length < 2; i++) {
    const a = args[i];
    if (a === '--') break;
    if (a.startsWith('-')) {
      if (ROOT_OPTIONS_WITH_VALUE.has(a)) i++;
      continue;
    }
    words.push(a);
  }
  return words;
}

/**
 * True for a command that resolves its own data dir and hands it back, so
 * cli.ts runs the consent and lifecycle steps after the command instead of
 * before it. Today only `task preflight`.
 */
export function resolvesOwnDataDir(argv: readonly string[]): boolean {
  const [cmd, sub] = commandWords(argv);
  return cmd === 'task' && sub === 'preflight';
}
