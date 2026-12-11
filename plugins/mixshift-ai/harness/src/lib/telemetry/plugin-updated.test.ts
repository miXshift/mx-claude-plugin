import { describe, it, expect } from 'vitest';
import { decidePluginUpdated } from './plugin-updated.js';

describe('decidePluginUpdated (mx-ops#186)', () => {
  it('records a missing marker silently', () => {
    expect(decidePluginUpdated(undefined, '0.8.18')).toEqual({
      emit: false,
      nextMarker: '0.8.18',
    });
  });

  it('does nothing when the version is unchanged', () => {
    expect(decidePluginUpdated('0.8.18', '0.8.18')).toEqual({ emit: false, nextMarker: null });
  });

  it('emits and moves the marker on a strict upgrade', () => {
    expect(decidePluginUpdated('0.8.15', '0.8.18')).toEqual({
      emit: true,
      nextMarker: '0.8.18',
    });
    // numeric, not lexical: 0.8.9 -> 0.8.10 is an upgrade
    expect(decidePluginUpdated('0.8.9', '0.8.10').emit).toBe(true);
  });

  it('never emits on a downgrade and never moves the marker down', () => {
    expect(decidePluginUpdated('0.8.18', '0.8.15')).toEqual({ emit: false, nextMarker: null });
    expect(decidePluginUpdated('0.8.10', '0.8.9')).toEqual({ emit: false, nextMarker: null });
  });

  it('0.8.15, 0.8.18, 0.8.15, 0.8.18 alternation gives one event and ends on 0.8.18', () => {
    let marker: string | undefined = '0.8.15';
    const events: Array<{ from: string | undefined; to: string }> = [];
    for (const running of ['0.8.15', '0.8.18', '0.8.15', '0.8.18']) {
      const d = decidePluginUpdated(marker, running);
      if (d.emit) events.push({ from: marker, to: running });
      if (d.nextMarker !== null) marker = d.nextMarker;
    }
    expect(events).toEqual([{ from: '0.8.15', to: '0.8.18' }]);
    expect(marker).toBe('0.8.18');
  });
});
