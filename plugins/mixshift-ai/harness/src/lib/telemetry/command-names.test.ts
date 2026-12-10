import { describe, it, expect } from 'vitest';
import { Command } from 'commander';

import { commandNames, commandToken, commandWords, subcommandToken } from './command-names.js';
import { registerShelfCommands } from '../../commands/shelf.js';

// A small tree with an alias, plus the real `shelf` registration.
function program(): Command {
  const p = new Command();
  const data = p.command('data');
  data.command('list-tables').alias('tables');
  data.command('sample');
  data.command('query');
  p.command('amazon').command('call');
  p.command('feedback').argument('<message>');
  registerShelfCommands(p);
  return p;
}

describe('cli.command_run cmd and subcmd: names only', () => {
  const p = program();

  it('a well-formed line keeps what it always captured', () => {
    expect(commandToken(p, 'shelf')).toBe('shelf');
    expect(subcommandToken(p, 'shelf', 'tracking')).toBe('tracking');
    expect(subcommandToken(p, 'shelf', 'rank-history')).toBe('rank-history');
    expect(commandToken(p, 'data')).toBe('data');
    expect(subcommandToken(p, 'data', 'tables')).toBe('list-tables'); // an alias counts under its command
    expect(subcommandToken(p, 'data', 'list-tables')).toBe('list-tables');
    expect(commandNames(p, ['--json', 'shelf', 'tracking'])).toEqual({ cmd: 'shelf', subcmd: 'tracking' }); // a leading root flag is skipped (mx-ops#25)
    expect(subcommandToken(p, 'shelf', '--json')).toBe('--json');
    expect(commandToken(p, 'help')).toBe('help');
    expect(subcommandToken(p, 'help', 'shelf')).toBe('shelf');
    expect(commandToken(p, undefined)).toBe('(none)');
    expect(subcommandToken(p, 'shelf', undefined)).toBe('(none)');
  });

  it('anything that is not a name is (other): an operand, a set id, a path, a flag with its value', () => {
    expect(subcommandToken(p, 'shelf', 'trail-snacks')).toBe('(other)');
    expect(subcommandToken(p, 'feedback', 'the trail mix rank looks wrong')).toBe('(other)');
    expect(commandToken(p, 'trail-snacks')).toBe('(other)');
    expect(commandToken(p, '--data-dir=C:/Users/someone/mixshift')).toBe('(other)');
    expect(subcommandToken(p, '--data-dir', 'C:/Users/someone/mixshift')).toBe('(other)');
    expect(subcommandToken(p, 'shelf', '--keyword=trail mix')).toBe('(other)');
    expect(subcommandToken(p, 'help', 'trail mix')).toBe('(other)');
  });

  it('a command name in the second slot counts only after `help` or a boolean root flag; `help` itself counts anywhere', () => {
    expect(subcommandToken(p, '--verbose', 'data')).toBe('data');
    expect(subcommandToken(p, 'feedback', 'data')).toBe('(other)'); // `feedback report`: the message happens to be a command's name
    expect(subcommandToken(p, 'feedback', 'shelf')).toBe('(other)');
    expect(subcommandToken(p, '--data-dir', 'data')).toBe('(other)'); // a path that happens to be a command's name
    expect(subcommandToken(p, '--surface', 'shelf')).toBe('(other)');
    expect(subcommandToken(p, 'shelf', 'help')).toBe('help');
    expect(subcommandToken(p, 'data', 'help')).toBe('help');
    expect(subcommandToken(p, 'feedback', 'help')).toBe('help');
  });
});

describe('cli.command_run cmd and subcmd: leading root options are skipped (mx-ops#25)', () => {
  const p = program();

  it('a root flag before the command no longer becomes the command', () => {
    expect(commandNames(p, ['--json', 'data', 'query', 'SELECT 1'])).toEqual({ cmd: 'data', subcmd: 'query' });
    expect(commandNames(p, ['--verbose', '--json', 'shelf', 'tracking'])).toEqual({ cmd: 'shelf', subcmd: 'tracking' });
  });

  it('a value-taking root option is skipped with its value, spaced or with =', () => {
    expect(commandNames(p, ['--data-dir', 'C:/x', 'data', 'tables'])).toEqual({ cmd: 'data', subcmd: 'list-tables' });
    expect(commandNames(p, ['--surface=cowork', 'amazon', 'call'])).toEqual({ cmd: 'amazon', subcmd: 'call' });
    expect(commandNames(p, ['--surface', 'cowork', '--json', 'amazon', 'call'])).toEqual({ cmd: 'amazon', subcmd: 'call' });
    expect(commandNames(p, ['--data-dir=C:/Users/someone/mixshift', '--verbose', 'data', 'sample'])).toEqual({ cmd: 'data', subcmd: 'sample' });
    // commander takes the next token as the value, whatever it is: `data` here is the path, not the command
    expect(commandNames(p, ['--data-dir', 'data', 'shelf', 'tracking'])).toEqual({ cmd: 'shelf', subcmd: 'tracking' });
  });

  it('a flag-only line keeps its first flag as the command', () => {
    expect(commandNames(p, ['--version'])).toEqual({ cmd: '--version', subcmd: '(none)' });
    expect(commandNames(p, ['--help'])).toEqual({ cmd: '--help', subcmd: '(none)' });
    expect(commandNames(p, ['--json'])).toEqual({ cmd: '--json', subcmd: '(none)' });
    expect(commandNames(p, ['--json', '--version'])).toEqual({ cmd: '--version', subcmd: '(none)' });
    expect(commandNames(p, [])).toEqual({ cmd: '(none)', subcmd: '(none)' });
  });

  it('a path value is never recorded in cmd or subcmd', () => {
    const path = 'C:/Users/someone/mixshift';
    const lines: string[][] = [
      ['--data-dir', path],
      ['--data-dir', path, 'data', 'query'],
      [`--data-dir=${path}`],
      [`--data-dir=${path}`, 'data', 'query'],
      ['--json', '--data-dir', path],
      ['--surface', path],
      ['--data-dir'],
    ];
    for (const argv of lines) {
      const { cmd, subcmd } = commandNames(p, argv);
      expect(cmd).not.toContain('someone');
      expect(subcmd).not.toContain('someone');
    }
    expect(commandNames(p, ['--data-dir', path])).toEqual({ cmd: '--data-dir', subcmd: '(other)' });
    expect(commandNames(p, [`--data-dir=${path}`])).toEqual({ cmd: '(other)', subcmd: '(none)' });
  });

  it('only leading root options are skipped; anything else first is read as before', () => {
    expect(commandWords(['data', '--json', 'query'])).toEqual(['data', '--json', 'query']);
    expect(commandNames(p, ['data', 'query', '--json'])).toEqual({ cmd: 'data', subcmd: 'query' });
    expect(commandNames(p, ['trail-snacks', 'data'])).toEqual({ cmd: '(other)', subcmd: '(other)' });
    expect(commandNames(p, ['--json=1', 'data'])).toEqual({ cmd: '(other)', subcmd: '(other)' }); // not a valid boolean form: not guessed
    expect(commandWords(['--json', 'data'])).toEqual(['data']);
  });
});
