/**
 * Copy guard for the mx-amazon-report run_id rule (mx-ops#782). Agents polled
 * `report poll` with no run id, an empty one, or "undefined" (156 calls in 30
 * days), mostly from scripts that started several reports at once, were
 * throttled, and carried on without a run_id. This test proves the skill tells
 * the agent to check every start for a run_id, not to poll when it is missing,
 * to start again after throttled (or paced), and to start several reports one
 * by one checking each run_id; and that "keep polling through throttled" is
 * scoped to a report that has a run_id.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'skills',
  'mx-amazon-report',
);
const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const manifest = readFileSync(join(SKILL_DIR, 'skill.manifest.yaml'), 'utf8').replace(/\r\n/g, '\n');
const flat = (s: string) => s.replace(/\s+/g, ' ');

/** The text of one `##`/`###` section, up to the next heading of that level or higher. */
function section(heading: string): string {
  const lines = skill.split('\n');
  const start = lines.findIndex((l) => /^#{2,3} /.test(l) && l.replace(/^#+ /, '') === heading);
  expect(start, `section "${heading}" exists`).toBeGreaterThanOrEqual(0);
  const level = (lines[start].match(/^#+/) ?? [''])[0].length;
  let end = lines.length;
  let inFence = false;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('```')) inFence = !inFence;
    const m = !inFence && lines[i].match(/^(#+) /);
    if (m && m[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

/** The one table row of the failure table for a kind. */
function failureRow(kind: string): string {
  const row = skill.split('\n').find((l) => l.startsWith(`| \`${kind}\` |`));
  expect(row, `failure table row for ${kind}`).toBeDefined();
  return row!;
}

describe('mx-amazon-report: check every report start for a run_id (mx-ops#782)', () => {
  it('says only a successful start has a run_id, next to the command list', () => {
    const s = flat(section('Available harness commands'));
    expect(s).toMatch(/\*\*Only a start that succeeded has one\.\*\*/);
    expect(s).toMatch(/no `run_id`: no report was requested, so there is nothing to poll/);
  });

  it('tells the agent to check every start and not to poll when run_id is missing', () => {
    const s = flat(section('Check every start for a run_id (before you poll)'));
    expect(s).toMatch(/Read the answer of \*\*every\*\* start before you poll anything/);
    expect(s).toMatch(/\*\*the start failed and no report was requested\. Do not poll\.\*\*/);
    expect(s).toMatch(/Never pass an empty value, the word `undefined`, or a variable you did not check to `report poll` or `report get`/);
    expect(s).toMatch(/tell the user that report did not start and why/);
  });

  it('tells the agent to read the failure kind, wait retry_after_ms and start again after throttled', () => {
    const s = flat(section('Check every start for a run_id (before you poll)'));
    expect(s).toMatch(/Read `failure_kind`/);
    expect(s).toMatch(/`throttled` or `paced` \(exit 8\)/);
    expect(s).toMatch(/Wait `retry_after_ms` \(about 30 seconds if it is absent\), then \*\*start the same report again\*\*/);
    expect(s).toMatch(/A throttled start is never a run in progress/);
    expect(s).toMatch(/Do not start it again unchanged/);
  });

  it('shows the pattern for starting several reports one by one', () => {
    const raw = section('Starting several reports');
    const s = flat(raw);
    expect(s).toMatch(/\*\*start them one by one and check each `run_id` before you start the next\.\*\*/);
    expect(s).toMatch(/Do not fire several starts at once in a background or parallel script that never reads their answers/);
    expect(s).toMatch(/wait `retry_after_ms` and start that same report again before moving on/);
    expect(s).toMatch(/Poll only the reports that have a `run_id`/);
    expect(s).toMatch(/Tell the user which reports started and which did not/);

    // The script form: sequential (no background `&`), reads run_id, retries throttled/paced.
    const block = raw.match(/```bash\n([\s\S]*?)```/);
    expect(block, 'a bash example').not.toBeNull();
    const code = block![1];
    expect(code).toContain('report start');
    expect(code).toContain('--json');
    expect(code).toContain('"run_id"');
    expect(code).toContain('if [ -n "$run_id" ]');
    expect(code).toContain('"failure_kind"');
    expect(code).toMatch(/throttled\|paced\)/);
    expect(code).toContain('"retry_after_ms"');
    expect(code).toMatch(/sleep /);
    expect(code).toContain('nothing to poll');
    const commands = code.replace(/(^|\s)#.*$/gm, ''); // the shell, without its comments
    expect(commands).not.toMatch(/[^>]&\s*$/m); // nothing sent to the background
    expect(commands).not.toMatch(/\bwait\b/); // no fire-then-wait on background jobs
    expect(commands).not.toContain('report poll');
  });

  it('the example script reads run_id, failure_kind and retry_after_ms from the CLI JSON shape', () => {
    // The CLI prints JSON.stringify(obj, null, 2) (amazon.ts writeJson); the
    // sed patterns in the example must find the fields in that shape.
    const code = section('Starting several reports').match(/```bash\n([\s\S]*?)```/)![1];
    // Each sed in the example, and the same pattern as a JS regex.
    const seds: Record<string, [string, RegExp]> = {
      run_id: [`sed -n 's/.*"run_id": "\\([^"]*\\)".*/\\1/p'`, /"run_id": "([^"]*)"/],
      failure_kind: [`sed -n 's/.*"failure_kind": "\\([^"]*\\)".*/\\1/p'`, /"failure_kind": "([^"]*)"/],
      retry_after_ms: [`sed -n 's/.*"retry_after_ms": \\([0-9]*\\).*/\\1/p'`, /"retry_after_ms": ([0-9]*)/],
    };
    const sedRe = (field: string): RegExp => {
      expect(code, `sed for ${field}`).toContain(seds[field][0]);
      return seds[field][1];
    };
    const ok = JSON.stringify({ status: 'ok', run_id: '3f2c0000-0000-4000-8000-000000000000', report_status: 'IN_QUEUE' }, null, 2);
    const throttled = JSON.stringify(
      { status: 'error', failure_kind: 'throttled', message: 'rate limited', retry_after_ms: 5000 },
      null,
      2,
    );
    expect(ok.match(sedRe('run_id'))![1]).toBe('3f2c0000-0000-4000-8000-000000000000');
    expect(throttled.match(sedRe('run_id'))).toBeNull();
    expect(throttled.match(sedRe('failure_kind'))![1]).toBe('throttled');
    expect(throttled.match(sedRe('retry_after_ms'))![1]).toBe('5000');
  });

  it('scopes "keep polling through throttled" to a report that has a run_id', () => {
    const dur = flat(section('Set duration expectations before you start (do this every time)'));
    expect(dur).toMatch(/`throttled` response \*\*while polling a `run_id`\*\* is to back off and keep polling/);
    expect(dur).toMatch(/A `throttled` answer to `report start` is different: it has no `run_id`/);
    expect(dur).toMatch(/Once a run has a `run_id`, `IN_QUEUE`, `IN_PROGRESS`, and `throttled` are all normal/);

    const row = failureRow('throttled');
    expect(row).toMatch(/\*\*On `report poll` \/ `report get` of a `run_id` you hold:\*\* wait and keep polling/);
    expect(row).toMatch(/\*\*On `report start`:\*\* there is no `run_id` and no report was requested, so there is nothing to poll/);
    expect(row).toMatch(/start the same report again/);
    expect(failureRow('paced')).toMatch(/never poll a paced start/);
  });

  it('carries the rule in the hard rules, the SQP split and the manifest notes', () => {
    const h = flat(section('Hard rules'));
    expect(h).toMatch(/\*\*No `run_id`, no poll\.\*\*/);
    expect(h).toMatch(/Keep polling through `throttled` only for a report that has a `run_id`/);
    expect(h).toMatch(/Start several reports one by one, checking each `run_id`/);

    expect(flat(skill)).toMatch(/Start the groups one by one and check each start for its run_id/);

    const m = flat(manifest);
    expect(m).toMatch(/No run_id, no poll: check every `report start` answer for a run_id/);
    expect(m).toMatch(/after throttled or paced, wait retry_after_ms and start it again/);
    expect(m).toMatch(/Keep polling through throttled only for a report that has a run_id/);
  });

  it('bumps the skill version in SKILL.md and the manifest together', () => {
    expect(skill).toMatch(/^ {2}version: "0\.5\.4"$/m);
    expect(manifest).toMatch(/^version: "0\.5\.4"$/m);
  });
});
