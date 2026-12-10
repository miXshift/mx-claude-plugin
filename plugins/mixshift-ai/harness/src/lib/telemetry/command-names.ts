/**
 * The `cmd` and `subcmd` fields of `cli.command_run`: the first two tokens of the command line after any leading
 * root options (`--json`, `--verbose`, `--data-dir <path>`, `--surface <surface>`; see commandWords), by name only.
 *
 * They are taken from argv before parsing, so on a misordered or mistyped line they can be anything the user typed:
 * a path after `--data-dir`, a set id, a keyword. They do not go through redactArgs (the `args` field does), so a token
 * is kept only when it is a name: a registered command or alias, commander's `help`, a registered subcommand or alias
 * of the first token (counted under its canonical name, so `data tables` and `data list-tables` share one bucket),
 * `help` after a command (`shelf help`), a registered command name after `help` or a boolean root flag (`help shelf`,
 * `--json shelf`), or a bare flag name with no `=value`. Anything else is `(other)`: `feedback report` and
 * `--data-dir data` record `(other)`, since there the second token is a value that happens to be a command's name. A command-and-subcommand line captures what it always did; an operand in the second slot (a feedback
 * message, a demo name) is now `(other)` here, and still reaches telemetry through `args`, redacted.
 */

import type { Command } from 'commander';

export const OTHER_TOKEN = '(other)';

const BARE_FLAG = /^--?[A-Za-z][A-Za-z0-9-]*$/;

function find(commands: readonly Command[], token: string): Command | undefined {
  return commands.find((c) => c.name() === token || c.aliases().includes(token));
}

/** The first token, as typed, when it is a name; else `(other)`. */
export function commandToken(program: Command, token: string | undefined): string {
  if (!token) return '(none)';
  try {
    if (BARE_FLAG.test(token) || token === 'help' || find(program.commands, token)) return token;
  } catch {
    // fall through: never throw from telemetry
  }
  return OTHER_TOKEN;
}

/** Root flags that take no value: after one of these (or `help`), the second token can only be a command. */
const BOOLEAN_ROOT_FLAGS = new Set(['--json', '--verbose']);

/** The second token: the canonical name of a registered subcommand of the first, `help`, a command name after `help` or a boolean root flag, or a bare flag; else `(other)`. */
export function subcommandToken(program: Command, group: string | undefined, token: string | undefined): string {
  if (!token) return '(none)';
  try {
    if (BARE_FLAG.test(token)) return token;
    const g = group ? find(program.commands, group) : undefined;
    const sub = g ? find(g.commands, token) : undefined;
    if (sub) return sub.name();
    // Commander's implicit `help` subcommand (`shelf help`, `labels help`).
    if (token === 'help') return token;
    // A command name after `help` or a boolean root flag (`help shelf`, `--json shelf`): a name, as typed.
    if ((group === 'help' || (group !== undefined && BOOLEAN_ROOT_FLAGS.has(group))) && find(program.commands, token)) return token;
  } catch {
    // fall through
  }
  return OTHER_TOKEN;
}

/**
 * The program's root options (cli.ts), and whether each takes a value. They can come before the command
 * (`mixshift --json data query ...`, `mixshift --data-dir <path> data tables`), so they are skipped before
 * `cmd` and `subcmd` are read. Only these: any other leading flag (`--version`, `--help`, an unknown one) is
 * itself what the line ran, and stays as the first token.
 */
const ROOT_OPTIONS: ReadonlyMap<string, boolean> = new Map([
  ['--json', false],
  ['--verbose', false],
  ['--data-dir', true],
  ['--surface', true],
]);

/**
 * argv (without node and the script) with its leading root options removed: `--json` and `--verbose`, and
 * `--data-dir` / `--surface` together with their value (`--data-dir <path>` or `--data-dir=<path>`). Commander
 * takes the next token as a required option's value whatever it looks like, so this does too. When nothing is
 * left (`mixshift --json`, `mixshift --data-dir <path>`), the line is returned as it was, so a flag-only line
 * keeps its first flag as the command.
 */
export function commandWords(argv: readonly string[]): readonly string[] {
  let i = 0;
  while (i < argv.length) {
    const token = argv[i]!;
    const eq = token.indexOf('=');
    const name = eq === -1 ? token : token.slice(0, eq);
    const takesValue = ROOT_OPTIONS.get(name);
    if (takesValue === undefined) break;
    // `--json=x` is not a valid boolean option: stop rather than guess.
    if (eq !== -1 && !takesValue) break;
    i += takesValue && eq === -1 ? 2 : 1;
  }
  return i < argv.length ? argv.slice(i) : argv;
}

/**
 * The `cmd` and `subcmd` of `cli.command_run` for a command line (argv without node and the script): the first
 * command token and its canonical subcommand, after any leading root options, by the names-only rules above.
 */
export function commandNames(program: Command, argv: readonly string[]): { cmd: string; subcmd: string } {
  try {
    const words = commandWords(argv);
    return { cmd: commandToken(program, words[0]), subcmd: subcommandToken(program, words[0], words[1]) };
  } catch {
    return { cmd: OTHER_TOKEN, subcmd: OTHER_TOKEN };
  }
}
