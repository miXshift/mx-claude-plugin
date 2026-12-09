#!/usr/bin/env node
/**
 * check-docs.mjs
 *
 * Doc-currency gate. Customer-facing docs drift behind the shipped skill set and
 * the version fields every release; this catches the mechanical cases
 * deterministically so they fail CI instead of shipping stale (the 0.5.39 README
 * still said "20 skills" and omitted the whole Amazon API surface). The checks:
 *
 *   1. README.md "ships **N** skills" == the number of skill directories.
 *   2. Every skill directory name appears somewhere in README.md, so a new skill
 *      cannot ship undocumented. A *removed* skill surfaces via check (1): the
 *      README still lists it, but N no longer matches the directory count.
 *   3. plugin.json `version` == marketplace.json `plugins[].version`. CONTRIBUTING.md
 *      requires these to move together; check-version-consistency.mjs only covers
 *      per-skill SKILL.md <-> manifest drift, not these two top-level fields.
 *   4. Claude admin-console upload rules (source: the console's EXACT rejection
 *      strings from a live claude.ai org admin-console upload, 2026-07-13:
 *      "Plugin validation failed: Plugin description must be at most 500
 *      characters." and "Skill 'skills/mx-brand-context': SKILL.md description
 *      cannot contain XML tags"). Enforced here so PRs catch a regression before
 *      release: plugin.json `description` and marketplace.json
 *      plugins[*].description must be <= 500 chars and contain no XML-like tags,
 *      and every skills/<id>/SKILL.md frontmatter `description` must contain no
 *      XML-like tags (angle-bracket placeholders like <brand> count — write
 *      [brand] instead). Every SKILL.md frontmatter `description` must also be
 *      <= 1024 chars (source: a customer's plugin install rejected 0.8.16 on
 *      2026-10-08 with "Plugin validation failed: Skill 'skills/mx-amazon-amc':
 *      field 'description' in SKILL.md must be at most 1024 characters", mx-ops#132).
 *      This used to be deliberately unchecked because the admin console did not
 *      enforce it on 2026-07-13; four descriptions then grew past 1024 over eight
 *      PRs with nothing in the way. One surface accepting a value does not mean
 *      every install path will. When a description runs long, cut the mechanism,
 *      not the phrases that tell Claude when to use the skill.
 *   5. Privacy invariants that must stay aligned with shipped behavior:
 *      brand-context sync is disclosed separately from telemetry, automatic
 *      updates after an explicit first share and the kill switch are named,
 *      and opt-out copy does not claim disabled events are still queued.
 *   7. No possessive "Amazon's" (straight or curly apostrophe) in customer-facing
 *      copy: README.md, docs/*.md, docs/install/*.md, UPSTREAM.md, CHANGELOG.md
 *      and the changelog.d/ fragments the next cut folds into it (the changelog
 *      renders verbatim in `mixshift whatsnew`, on /releases and in the Discord
 *      announce). Sam, 2026-10-23: "Amazon's X" follows the trademark rule
 *      everywhere customers read it; write "the budget Amazon suggests", and a
 *      proper name such as "the Amazon Ads console" is fine. The rule lived only
 *      in CONTRIBUTING.md and changelog.d/README.md, so README and the FAQ kept
 *      three until QA flagged them after 0.8.21. changelog.d/README.md states the
 *      rule with the literal word and is skipped.
 *
 * Companion to check-skill-telemetry.mjs / check-version-consistency.mjs; shares
 * their conventions (skip `_`-prefixed dirs, exit-1-with-report). Prose accuracy
 * (capability sections, FAQ answers) is not machine-checkable here — that is the
 * job of the release-docs maintainer skill and the CONTRIBUTING release step.
 *
 * Exit 0 on clean pass; exit 1 with a per-issue report. CI-gating; safe locally.
 */

import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..', '..');
const skillsDir = join(here, '..', '..', 'skills');
const readmePath = join(repoRoot, 'README.md');
const privacyPath = join(repoRoot, 'docs', 'privacy.md');
const pluginJsonPath = join(repoRoot, 'plugins', 'mixshift-ai', '.claude-plugin', 'plugin.json');
const marketplaceJsonPath = join(repoRoot, '.claude-plugin', 'marketplace.json');

async function listSkillDirs() {
  const entries = await readdir(skillsDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
    .map((e) => e.name)
    .sort();
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf-8'));
}

const errors = [];

const skillIds = await listSkillDirs();

let readme = '';
try {
  readme = await readFile(readmePath, 'utf-8');
} catch (err) {
  errors.push(`Cannot read README.md (${err instanceof Error ? err.message : String(err)})`);
}

// 1. Skill count claimed in README matches the directory count.
if (readme) {
  const m = readme.match(/ships\s+\*\*(\d+)\s+skills\*\*/i);
  if (!m) {
    errors.push(
      'Could not find the "ships **N** skills" marker in README.md. If the wording ' +
        'changed, update this regex in check-docs.mjs and the README together.',
    );
  } else if (parseInt(m[1], 10) !== skillIds.length) {
    errors.push(
      `README.md says "ships **${m[1]} skills**" but there are ${skillIds.length} skill ` +
        `directories. Update the count and the skills table.`,
    );
  }
}

// 2. Every shipped skill is mentioned in README (catches undocumented additions).
if (readme) {
  const missing = skillIds.filter((id) => !readme.includes(id));
  if (missing.length) {
    errors.push(
      'These skills are not mentioned anywhere in README.md (add them to the skills ' +
        `table):\n${missing.map((id) => `      - ${id}`).join('\n')}`,
    );
  }
}

// 3. plugin.json and marketplace.json version fields agree.
try {
  const plugin = await readJson(pluginJsonPath);
  const marketplace = await readJson(marketplaceJsonPath);
  const pluginVersion = plugin.version;
  const entry =
    (marketplace.plugins ?? []).find((p) => p.name === plugin.name) ?? marketplace.plugins?.[0];
  const marketplaceVersion = entry?.version;
  if (pluginVersion == null || marketplaceVersion == null) {
    errors.push(
      `Could not read both version fields (plugin.json=${pluginVersion}, ` +
        `marketplace.json=${marketplaceVersion}).`,
    );
  } else if (pluginVersion !== marketplaceVersion) {
    errors.push(
      `Version drift: plugin.json = "${pluginVersion}" but marketplace.json = ` +
        `"${marketplaceVersion}". CONTRIBUTING.md requires these to move together.`,
    );
  }
} catch (err) {
  errors.push(
    `Cannot read/parse plugin.json or marketplace.json (${err instanceof Error ? err.message : String(err)})`,
  );
}

// 4. Claude admin-console upload rules (see header — live console rejections,
//    2026-07-13). <= 500 chars and no XML-like tags on the plugin/marketplace
//    descriptions; no XML-like tags in any SKILL.md frontmatter description,
//    and <= 1024 chars there (install validator, 2026-10-08, mx-ops#132).
const CONSOLE_DESC_MAX = 500;
const SKILL_DESC_MAX = 1024;
const XML_TAG = /<[^>]+>/;

try {
  const plugin = await readJson(pluginJsonPath);
  const marketplace = await readJson(marketplaceJsonPath);
  const descs = [
    ['plugin.json description', plugin.description],
    ...(marketplace.plugins ?? []).map((p, i) => [
      `marketplace.json plugins[${i}] ("${p.name}") description`,
      p.description,
    ]),
  ];
  for (const [label, desc] of descs) {
    if (desc == null) {
      errors.push(`${label} is missing.`);
      continue;
    }
    if (desc.length > CONSOLE_DESC_MAX) {
      errors.push(
        `${label} is ${desc.length} chars; the Claude admin console rejects uploads over ` +
          `${CONSOLE_DESC_MAX} ("Plugin description must be at most 500 characters.").`,
      );
    }
    const tag = desc.match(XML_TAG);
    if (tag) {
      errors.push(
        `${label} contains an XML-like tag (${tag[0]}); the Claude admin console rejects ` +
          `descriptions with XML tags. Use [placeholder] instead of <placeholder>.`,
      );
    }
  }
} catch {
  // Read/parse failure already reported by check 3.
}

for (const id of skillIds) {
  try {
    const raw = await readFile(join(skillsDir, id, 'SKILL.md'), 'utf-8');
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fmMatch) {
      errors.push(`skills/${id}/SKILL.md has no frontmatter block.`);
      continue;
    }
    const fm = parseYaml(fmMatch[1]) ?? {};
    const desc = fm.description;
    if (typeof desc !== 'string' || desc.trim() === '') {
      errors.push(`skills/${id}/SKILL.md frontmatter has no description.`);
      continue;
    }
    const tag = desc.match(XML_TAG);
    if (tag) {
      errors.push(
        `skills/${id}/SKILL.md frontmatter description contains an XML-like tag ` +
          `(${tag[0]}); the Claude admin console rejects it ("SKILL.md description cannot ` +
          `contain XML tags"). Use [placeholder] instead of <placeholder>.`,
      );
    }
    if (desc.length > SKILL_DESC_MAX) {
      errors.push(
        `skills/${id}/SKILL.md frontmatter description is ${desc.length} chars; plugin installs ` +
          `reject the whole plugin over ${SKILL_DESC_MAX} ("field 'description' in SKILL.md must ` +
          `be at most 1024 characters"). Shorten it, keeping the when-to-use phrases.`,
      );
    }
  } catch (err) {
    errors.push(
      `Cannot read/parse skills/${id}/SKILL.md frontmatter (${err instanceof Error ? err.message : String(err)})`,
    );
  }
}

// 5. Privacy statements whose truth can be checked mechanically against stable
//    product contracts. This intentionally avoids prose exact-matching beyond
//    the command/env names that users need in order to control the behavior.
try {
  const privacy = await readFile(privacyPath, 'utf-8');
  if (/brand context[\s\S]{0,240}never leave your machine/i.test(privacy)) {
    errors.push(
      'docs/privacy.md says brand context never leaves the machine, but explicit context ' +
        'sharing and participant-gated auto-publish send document content to the org store.',
    );
  }
  for (const required of [
    '`mixshift context push',
    '`MIXSHIFT_CONTEXT_AUTOPUBLISH=off`',
    'does not enqueue new events',
    // Onboarding nudges (mx-ops#557 plan section 8 call 4): per-person activity
    // is used to help people get set up, by service email, and that is disclosed.
    "use each person's activity to help them get set up",
  ]) {
    if (!privacy.includes(required)) {
      errors.push(
        `docs/privacy.md must include "${required}" so context sharing and telemetry opt-out ` +
          'behavior remain accurately disclosed.',
      );
    }
  }
} catch (err) {
  errors.push(
    `Cannot read docs/privacy.md (${err instanceof Error ? err.message : String(err)})`,
  );
}

// 6. BRAND-CONTEXT-SCHEMA.md parity: shared/BRAND-CONTEXT-SCHEMA.md is the
//    source of truth; every per-skill references/ copy must match it verbatim.
//    The copies exist so each skill folder stays self-contained when packaged,
//    but they historically drifted (12 copies shipped a posture vocabulary the
//    validator rejects for over a month). Byte-parity makes the next drift a CI
//    failure instead of a customer bug report. Compare with normalized line
//    endings so a checkout's CRLF smudge cannot false-positive the gate.
try {
  const sharedSchemaPath = join(here, '..', '..', 'shared', 'BRAND-CONTEXT-SCHEMA.md');
  const normalizeEol = (s) => s.replace(/\r\n/g, '\n');
  const sharedSchema = normalizeEol(await readFile(sharedSchemaPath, 'utf-8'));
  for (const id of skillIds) {
    const copyPath = join(skillsDir, id, 'references', 'BRAND-CONTEXT-SCHEMA.md');
    let copy;
    try {
      copy = normalizeEol(await readFile(copyPath, 'utf-8'));
    } catch {
      continue; // not every skill bundles the schema reference
    }
    if (copy !== sharedSchema) {
      errors.push(
        `skills/${id}/references/BRAND-CONTEXT-SCHEMA.md differs from ` +
          'shared/BRAND-CONTEXT-SCHEMA.md (the source of truth). Edit the shared ' +
          'file and sync every per-skill copy verbatim.',
      );
    }
  }
} catch (err) {
  errors.push(
    `Cannot read shared/BRAND-CONTEXT-SCHEMA.md for the parity check (${err instanceof Error ? err.message : String(err)})`,
  );
}

// 7. No possessive "Amazon's" in customer-facing copy (see the header).
{
  const POSSESSIVE = /\bAmazon['\u2019]s\b/;
  const files = ['README.md', 'UPSTREAM.md', 'CHANGELOG.md'];
  const addDir = async (rel, skip = []) => {
    let names = [];
    try {
      names = await readdir(join(repoRoot, rel));
    } catch {
      return; // directory absent is fine
    }
    for (const n of names.sort()) {
      if (n.endsWith('.md') && !skip.includes(n)) files.push(`${rel}/${n}`);
    }
  };
  await addDir('docs');
  await addDir('docs/install');
  await addDir('changelog.d', ['README.md']);
  for (const rel of files) {
    let text;
    try {
      text = await readFile(join(repoRoot, rel), 'utf-8');
    } catch {
      continue; // UPSTREAM.md and friends are optional
    }
    text.split(/\r?\n/).forEach((line, i) => {
      if (POSSESSIVE.test(line)) {
        errors.push(
          `${rel}:${i + 1} uses the possessive "Amazon's" in customer-facing copy. ` +
            'Recast it ("the answer Amazon gives", "the Amazon APIs"); a proper name ' +
            'such as "the Amazon Ads console" is fine.',
        );
      }
    });
  }
}

if (errors.length === 0) {
  console.log(
    `✓ Docs are current: README lists all ${skillIds.length} skills, version fields agree, ` +
      'descriptions pass the admin-console and install rules.',
  );
  process.exit(0);
}

console.error(`✗ check-docs found ${errors.length} issue(s):\n`);
for (const e of errors) console.error(`  - ${e}`);
console.error('\nFix the docs (README skills table + count, version sync) and re-run `npm run check-docs`.');
process.exit(1);
