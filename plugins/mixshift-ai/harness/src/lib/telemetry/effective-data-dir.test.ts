import { describe, it, expect, afterEach } from 'vitest';
import {
  commandWords,
  dataDirFromArgv,
  getEffectiveDataDir,
  resetEffectiveDataDir,
  resolvesOwnDataDir,
  setEffectiveDataDir,
} from './effective-data-dir.js';

const argv = (...args: string[]): string[] => ['node', 'cli.js', ...args];

describe('dataDirFromArgv (mx-ops#99)', () => {
  it('reads --data-dir <path> and --data-dir=<path>, anywhere before --', () => {
    expect(dataDirFromArgv(argv('--data-dir', '/a', 'task', 'preflight'))).toBe('/a');
    expect(dataDirFromArgv(argv('task', 'preflight', '--data-dir=/b'))).toBe('/b');
    expect(dataDirFromArgv(argv('data', 'query', '--json', '--data-dir', '/c'))).toBe('/c');
  });

  it('the last one wins, as in commander', () => {
    expect(dataDirFromArgv(argv('--data-dir', '/a', '--data-dir=/b'))).toBe('/b');
  });

  it('is undefined when absent, empty, missing its value, or after --', () => {
    expect(dataDirFromArgv(argv('task', 'preflight'))).toBeUndefined();
    expect(dataDirFromArgv(argv('--data-dir='))).toBeUndefined();
    expect(dataDirFromArgv(argv('--data-dir'))).toBeUndefined();
    expect(dataDirFromArgv(argv('telemetry', 'emit', '--', '--data-dir', '/x'))).toBeUndefined();
  });
});

describe('commandWords / resolvesOwnDataDir', () => {
  it('skips root options and their values', () => {
    expect(commandWords(argv('--json', '--data-dir', '/a', '--surface', 'cowork', 'task', 'preflight'))).toEqual([
      'task',
      'preflight',
    ]);
  });

  it('is true for task preflight only', () => {
    expect(resolvesOwnDataDir(argv('task', 'preflight', '--brand', 'x'))).toBe(true);
    expect(resolvesOwnDataDir(argv('--data-dir=/a', 'task', 'preflight'))).toBe(true);
    expect(resolvesOwnDataDir(argv('task'))).toBe(false);
    expect(resolvesOwnDataDir(argv('data', 'query'))).toBe(false);
    expect(resolvesOwnDataDir(argv())).toBe(false);
  });
});

describe('setEffectiveDataDir', () => {
  afterEach(() => resetEffectiveDataDir());

  it('holds the last dir a command handed back', () => {
    expect(getEffectiveDataDir()).toBeUndefined();
    setEffectiveDataDir('/first');
    setEffectiveDataDir('/second');
    expect(getEffectiveDataDir()).toBe('/second');
  });
});
