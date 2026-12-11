/**
 * plugin.updated decision (mx-ops#186).
 *
 * Two copies of the plugin can run side by side on one machine (a cache
 * dir, a pinned checkout, an automation's own bundle). They share one
 * profile, so the `last_plugin_version` marker used to flip between their
 * versions on every invocation, and each flip emitted `plugin.updated`:
 * the event counted copies that disagreed, not installs that moved.
 *
 * The rule now: emit only on a strict upgrade (the running version is
 * newer than the marker, by compareVersions), and only ever move the
 * marker forward. An older copy running after a newer one emits nothing
 * and leaves the marker where it is, so 0.8.15, 0.8.18, 0.8.15, 0.8.18
 * gives one event (0.8.15 -> 0.8.18), not three.
 */

import { compareVersions } from '../version-check.js';

export interface PluginUpdatedDecision {
  /** Emit plugin.updated { from, to } this invocation. */
  emit: boolean;
  /** Write this value to telemetry.last_plugin_version, or null to leave it. */
  nextMarker: string | null;
}

/**
 * @param lastVersion the profile's telemetry.last_plugin_version (may be absent)
 * @param currentVersion the running plugin's version
 */
export function decidePluginUpdated(
  lastVersion: string | undefined | null,
  currentVersion: string,
): PluginUpdatedDecision {
  // No marker yet (an install from before the field existed): record the
  // version silently; the synthetic plugin.installed covers a first run.
  if (!lastVersion) return { emit: false, nextMarker: currentVersion };
  if (lastVersion === currentVersion) return { emit: false, nextMarker: null };
  if (compareVersions(currentVersion, lastVersion) > 0) {
    return { emit: true, nextMarker: currentVersion };
  }
  // Same version under a different spelling, or an older copy: no event,
  // and the marker never moves down.
  return { emit: false, nextMarker: null };
}
