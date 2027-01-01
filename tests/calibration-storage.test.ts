import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { analyzeCalibration, type Sweep } from '../src/calibration/calibration';
import { DEFAULT_CONFIG } from '../src/search/experiment';
import { exportJson, SessionStore, type SessionRecord } from '../src/storage/db';
import { VALORANT } from '../src/profile/valorant';
import { flatPlayer, runSimSession } from '../src/sim/simPlayer';

const setup = { sens: 0.4, cm360: 40.82, dpi: 800, vMult: 1 };
const cpc = 800 / 2.54; // browser gives raw counts
const sw = (kind: Sweep['kind'], cm: number, factor = 1, ms = 1000): Sweep => ({ kind, cm, dx: Math.round(cm * cpc * factor), dy: 3, durationMs: ms });

describe('calibration', () => {
  it('passes clean sweeps and gives the game gain', () => {
    const c = analyzeCalibration(VALORANT, setup, [sw('slow', 10), sw('slow', 10, 1.01), sw('flick', 10, 1.0, 150), sw('flick', 10, 0.99, 140), sw('verify', 40.82, 1, 1500)], true);
    expect(c.consistent).toBe(true);
    expect(c.baseGain).toBeCloseTo(0.07 * 0.4, 3);
    expect(Math.abs(c.verifyErrorPct!)).toBeLessThan(1);
    expect(c.browserToDpiRatio!).toBeCloseTo(1, 1);
  });
  it('flags pointer acceleration (fast sweeps turn more than slow ones)', () => {
    const c = analyzeCalibration(VALORANT, setup, [sw('slow', 10), sw('slow', 10), sw('flick', 10, 1.2, 150), sw('verify', 40.82)], false);
    expect(c.consistent).toBe(false);
    expect(c.issues.join(' ')).toMatch(/acceleration/);
  });
  it('flags inconsistent slow sweeps and a bad 360 check', () => {
    const c = analyzeCalibration(VALORANT, setup, [sw('slow', 10), sw('slow', 10, 1.1), sw('flick', 10, 1.05, 150), sw('verify', 40.82, 1.2)], true);
    expect(c.consistent).toBe(false);
    expect(c.issues.length).toBeGreaterThanOrEqual(2);
  });
  it('flags a flick that was not fast', () => {
    const c = analyzeCalibration(VALORANT, setup, [sw('slow', 10), sw('slow', 10), sw('flick', 10, 1, 900), sw('verify', 40.82)], true);
    expect(c.consistent).toBe(false);
    expect(c.issues.join(' ')).toMatch(/not fast enough/);
  });
});

describe('IndexedDB session storage and export', () => {
  it('saves, lists, reloads and exports a session with its raw data', async () => {
    const sim = runSimSession(DEFAULT_CONFIG, flatPlayer(), 1);
    const { profile: _p, ...config } = DEFAULT_CONFIG;
    const rec: SessionRecord = {
      id: 's1', kind: 'full', createdAt: 1, updatedAt: 1, appVersion: 'test', profileId: VALORANT.id, setup, calibration: null,
      config, seed: 1, results: sim.exp.records, interruptions: [{ planId: 'search-0-0-flick-1', at: 5, reason: 'pointer-lock-lost' }],
      status: 'complete', report: sim.report, env: { userAgent: 'test', rawInput: true, screen: '1920x1080', devicePixelRatio: 1 },
    };
    const store = new SessionStore();
    await store.save(rec);
    const back = await store.get('s1');
    expect(back!.results.length).toBe(sim.exp.records.length);
    expect((await store.list()).map((s) => s.id)).toEqual(['s1']);
    const j = JSON.parse(exportJson(back!));
    expect(j.seed).toBe(1);
    expect(j.interruptions[0].reason).toBe('pointer-lock-lost');
    expect(j.results[0].attempts[0]).toHaveProperty('spec');
    expect(j.results.some((r: { ratio: number }) => r.ratio !== 1)).toBe(true);
  });
});
