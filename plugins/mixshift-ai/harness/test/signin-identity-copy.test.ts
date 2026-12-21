/**
 * Copy guard for mx-ops#650 (asks 1 and 3, plugin side):
 *   1. No sign-in skill or doc tells the agent or the person to pass
 *      `--person-label`, or to use a shared team login to sign in: who someone
 *      is comes only from their own Google or Microsoft sign-in.
 *   2. mx-feedback's Prerequisites check sign-in (`mixshift auth status --json`)
 *      and offer `mixshift auth login` (mx-auth-login) before filing. Since
 *      mx-ops#736 the CLI refuses feedback with no stored credential, so the
 *      skill says sign-in is required and never offers an anonymous send.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILLS = resolve(HERE, '..', '..', 'skills');
const REPO = resolve(HERE, '..', '..', '..', '..');
const flat = (s: string) => s.replace(/\s+/g, ' ');
const read = (p: string) => readFileSync(p, 'utf8');
const skill = (id: string) => read(join(SKILLS, id, 'SKILL.md'));

function section(md: string, heading: string): string {
  const start = md.indexOf(`## ${heading}`);
  expect(start, `missing section ${heading}`).toBeGreaterThanOrEqual(0);
  const next = md.indexOf('\n## ', start + 3);
  return md.slice(start, next < 0 ? undefined : next);
}

describe('mx-ops#650: no typed address as identity, no shared team login at sign-in', () => {
  const docs = [
    'docs/auth-setup.md',
    'docs/faq.md',
    'docs/install/claude-code.md',
    'docs/install/cli-direct.md',
    'docs/install/cowork-organization.md',
    'docs/install/cowork-personal.md',
  ];

  it('no doc runs a sign-in command with --person-label', () => {
    for (const d of docs) {
      expect(read(join(REPO, d)), d).not.toMatch(/auth login[^\n`]*--person-label/);
      expect(read(join(REPO, d)), d).not.toMatch(/^\s+--person-label /m);
    }
  });

  it('no doc offers the team login as a way to sign in', () => {
    for (const d of docs) {
      expect(flat(read(join(REPO, d))), d).not.toMatch(/team login as before|use your team login|otherwise use (your|their) team login/i);
    }
  });

  it('the sign-in skills tell people to sign in as themselves, never with a shared team login', () => {
    for (const id of ['mx-auth-login', 'mx-welcome']) {
      const s = flat(skill(id));
      expect(s, id).not.toMatch(/still uses a shared team login, use that/i);
      expect(s, id).not.toMatch(/shared team login that asks for the work email/i);
      expect(s, id).toMatch(/own work account/);
    }
    expect(flat(skill('mx-auth-login'))).toMatch(/The CLI ignores `--person-label`/);
  });
});

describe('mx-ops#650: mx-feedback checks sign-in before filing', () => {
  const pre = flat(section(skill('mx-feedback'), 'Prerequisites'));

  it('checks sign-in with the read-only status command', () => {
    expect(pre).toContain('mixshift auth status --json');
    expect(pre).toMatch(/`signed_in` is `false`/);
  });

  it('offers sign-in (mixshift auth login via mx-auth-login) before filing', () => {
    expect(pre).toContain('mixshift auth login');
    expect(pre).toContain('mx-auth-login');
  });

  it('says feedback requires a sign-in and never offers an anonymous send (mx-ops#736)', () => {
    expect(pre).toMatch(/Sending feedback requires a sign-in/);
    expect(pre).toMatch(/do not run `mixshift feedback`/);
    expect(pre).not.toMatch(/file it anyway/i);
    expect(pre).not.toMatch(/accepts feedback without a sign-in/i);
    expect(flat(skill('mx-feedback'))).not.toMatch(/goes without a name/i);
    expect(flat(read(join(SKILLS, 'mx-feedback', 'skill.manifest.yaml')))).not.toMatch(
      /accepts an anonymous submission/i,
    );
  });

  it('keeps the skill and manifest versions in step', () => {
    const v = skill('mx-feedback').match(/^\s+version: "([^"]+)"/m)?.[1];
    const m = read(join(SKILLS, 'mx-feedback', 'skill.manifest.yaml')).match(/^version: "([^"]+)"/m)?.[1];
    expect(v).toBe('0.3.0');
    expect(m).toBe(v);
  });
});
