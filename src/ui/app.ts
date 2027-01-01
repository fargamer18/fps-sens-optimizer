// Screens and the run loop. This file wires input, camera, drills, the hidden
// experiment, storage and rendering together; it holds no experiment logic itself.
// While testing runs, nothing on screen reveals which sensitivity is active.

import { AimState } from '../camera/aim';
import { analyzeCalibration, uncalibratedGain, type Sweep } from '../calibration/calibration';
import { newSeed, rngFor } from '../core/rng';
import { BlockRunner } from '../drills/block';
import { generateSpecs } from '../drills/specs';
import { DRILL_INFO, DRILL_ORDER, type DrillId, type KeyState } from '../drills/types';
import { PointerInput } from '../input/pointer';
import { Scene3D } from '../render/scene';
import { cm360FromSens, roundSens, VALORANT } from '../profile/valorant';
import { METRIC_LABEL } from '../scoring/metrics';
import { decideValidation, DEFAULT_CONFIG, Experiment, type BlockPlan, type ExperimentConfig, type Report, type ValidationResult } from '../search/experiment';
import { APP_VERSION, exportJson, newId, SessionStore, type SessionRecord } from '../storage/db';

const P = VALORANT;
const BREAK_EVERY_MS = 6 * 60 * 1000;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const f1 = (x: number) => (x >= 0 ? '+' : '') + x.toFixed(1) + '%';
const cls = (x: number) => (x > 0.05 ? 'pos' : x < -0.05 ? 'neg' : '');
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type Mode = 'menu' | 'calib' | 'sandbox' | 'run' | 'results';

export class App {
  private store = new SessionStore();
  private scene: Scene3D;
  private input: PointerInput;
  private aim = new AimState(uncalibratedGain(P, 0.4));
  private keys: KeyState = { left: false, right: false };
  private mode: Mode = 'menu';
  private onSpace: (() => void) | null = null;
  private block: BlockRunner | null = null;
  private session: SessionRecord | null = null;
  private exp: Experiment | null = null;
  private lastDrill: DrillId | null = null;
  private lastBreak = performance.now();
  private resume: (() => void) | null = null;
  // calibration recording
  private rec: { active: boolean; dx: number; dy: number; t0: number; t1: number } | null = null;
  private moveCamera = true;

  constructor(stage: HTMLElement, private ui: HTMLElement) {
    this.scene = new Scene3D(stage, P);
    this.input = new PointerInput(this.scene.renderer.domElement);
    this.input.handlers = {
      move: (dx, dy, t) => {
        if (this.rec?.active) { this.rec.dx += dx; this.rec.dy += dy; if (!this.rec.t0) this.rec.t0 = t; this.rec.t1 = t; }
        if (this.moveCamera) this.aim.move(dx, dy);
        this.block?.update(t);
      },
      down: (t) => { this.block?.update(t); this.block?.click(t); },
      key: (code, down, t) => {
        this.block?.update(t); // close the time interval with the old key state first
        if (code === 'KeyA') this.keys.left = down;
        if (code === 'KeyD') this.keys.right = down;
        if (code === 'Space' && down && this.onSpace) { const f = this.onSpace; this.onSpace = null; f(); }
      },
      interrupted: (reason) => this.interrupted(reason),
    };
  }

  start(): void {
    const loop = () => {
      const now = performance.now();
      this.block?.update(now);
      if (this.block?.state === 'done' && this.mode === 'run') this.blockDone();
      if (this.block?.state === 'done' && this.mode === 'sandbox') this.sandboxDone();
      const targets = this.block?.targets(now) ?? [];
      const cue = this.block?.cue(now) ?? { arrow: 0, strafe: 0 };
      const arrow = $('cue-arrow');
      arrow.hidden = cue.arrow === 0; arrow.className = cue.arrow < 0 ? 'left' : 'right'; arrow.textContent = cue.arrow < 0 ? '◀' : '▶';
      const st = $('cue-strafe');
      st.hidden = cue.strafe === 0;
      if (cue.strafe) {
        const held = cue.strafe < 0 ? this.keys.left && !this.keys.right : this.keys.right && !this.keys.left;
        st.innerHTML = cue.strafe < 0 ? '◀ hold <span class="key">A</span>' : 'hold <span class="key">D</span> ▶';
        st.style.color = held ? '#4ade80' : '#ff3344';
      }
      this.scene.render(this.aim, targets);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    this.home();
  }

  private show(html: string, wide = false): HTMLElement {
    this.ui.innerHTML = `<div class="card${wide ? ' wide' : ''}">${html}</div>`;
    return this.ui.firstElementChild as HTMLElement;
  }
  private clear(): void { this.ui.innerHTML = ''; }
  private crosshair(on: boolean): void { $('crosshair').hidden = !on; }
  private hud(on: boolean): void { $('hud').hidden = !on; }
  private btn(id: string, fn: () => void): void { document.getElementById(id)?.addEventListener('click', fn); }

  /** Lock the pointer from a click, then run `then`. */
  private async lockThen(then: () => void): Promise<void> {
    try { await this.input.lock(); this.clear(); then(); }
    catch { this.show(`<h2>Pointer lock was refused</h2><p>The browser needs a moment after you press Esc. Click again.</p><div class="row"><button class="primary" id="again">Try again</button></div>`); this.btn('again', () => this.lockThen(then)); }
  }

  // ------------------------------------------------------------------ home

  private async home(): Promise<void> {
    this.mode = 'menu'; this.block = null; this.input.unlock(); this.crosshair(false); this.hud(false); this.scene.showMarker(false);
    const sessions = await this.store.list();
    const rows = sessions.map((s) => {
      const d = new Date(s.createdAt).toLocaleString();
      const label = s.kind === 'rematch' ? 'Rematch' : 'Full session';
      const rep = s.report;
      const status = s.status === 'running' ? `in progress, ${s.results.length} sets done` : rep ? verdictShort(rep, s.pooled) : 'complete';
      const canRematch = s.status === 'complete' && s.kind === 'full' && rep?.frozen && rep.frozen.ratio !== 1;
      return `<div class="s"><div><b>${label}</b> <span class="dim small">${esc(d)} · ${esc(status)}</span></div><div class="row" style="margin:0">
        ${s.status === 'running' ? `<button data-a="resume" data-id="${s.id}" class="primary">Resume</button>` : `<button data-a="results" data-id="${s.id}">Results</button>`}
        ${canRematch ? `<button data-a="rematch" data-id="${s.id}">Next-day rematch</button>` : ''}
        ${s.status === 'complete' ? `<button data-a="export" data-id="${s.id}">Export JSON</button>` : ''}
        <button data-a="delete" data-id="${s.id}" class="danger">Delete</button></div></div>`;
    }).join('');
    const el = this.show(`
      <h1>Sens Lab</h1>
      <p class="dim">A blind test of your ${esc(P.name)} sensitivity. You just aim. While you play eight short drills,
      the app quietly swaps the sensitivity between sets of attempts, measures how you do, and narrows in on what works for you.
      It shows the values only at the end, then checks the winner against your current setting in a fresh blind test.</p>
      <p class="dim small">About 45 to 60 minutes with breaks; progress is saved after every set, so you can stop and resume.
      Everything stays in this browser. Works best in Chrome or Edge (raw mouse input).</p>
      <div class="row"><button class="primary" id="new">New session</button></div>
      ${sessions.length ? `<h3>Saved sessions</h3><div class="sessions">${rows}</div>` : ''}`, true);
    this.btn('new', () => this.setup());
    el.querySelectorAll<HTMLButtonElement>('button[data-a]').forEach((b) => b.addEventListener('click', async () => {
      const s = await this.store.get(b.dataset.id!);
      if (!s) return;
      const a = b.dataset.a;
      if (a === 'resume') this.startRun(s);
      if (a === 'results') this.results(s);
      if (a === 'rematch') this.rematch(s);
      if (a === 'export') download(`sens-lab-${s.id}.json`, exportJson(s));
      if (a === 'delete' && b.textContent === 'Delete') { b.textContent = 'Click again to delete'; return; }
      if (a === 'delete') { await this.store.delete(s.id); this.home(); }
    }));
  }

  // ------------------------------------------------------------------ setup

  private setup(): void {
    this.show(`
      <h2>Your current setup</h2>
      <p class="dim">${esc(P.name)}: mouse and keyboard, no scope.</p>
      <label>In-game sensitivity</label><input id="sens" type="number" step="0.001" min="0.01" max="10" value="0.4">
      <label>Measured cm per 360° turn in game</label><input id="cm" type="number" step="0.1" min="5" max="200">
      <p class="dim small">To measure: in the Range, put the crosshair on an edge, mark your mousepad at the mouse's left side, turn slowly
      one full circle until the same edge is back under the crosshair, mark again, and measure between the marks. Keep the marks: you'll use them.</p>
      <label>Mouse DPI (optional, used to cross-check)</label><input id="dpi" type="number" step="50" min="100" max="32000" placeholder="e.g. 800">
      <label>Vertical sensitivity multiplier</label><input id="vm" type="number" step="0.01" value="1.00">
      <div id="err"></div>
      <div class="row"><button class="primary" id="go">Continue to calibration</button><button id="back">Back</button></div>`);
    const dpiEl = $<HTMLInputElement>('dpi'), cmEl = $<HTMLInputElement>('cm'), sensEl = $<HTMLInputElement>('sens');
    const hint = () => { const d = +dpiEl.value, s = +sensEl.value; if (d > 0 && s > 0) cmEl.placeholder = `≈ ${cm360FromSens(P, s, d).toFixed(1)} from DPI`; };
    dpiEl.addEventListener('input', hint); sensEl.addEventListener('input', hint);
    this.btn('back', () => this.home());
    this.btn('go', () => {
      const sens = roundSens(P, +sensEl.value), cm360 = +cmEl.value, dpi = +dpiEl.value || undefined, vMult = +$<HTMLInputElement>('vm').value || 1;
      if (!(sens > 0) || !(cm360 >= 5)) { $('err').innerHTML = `<div class="issue">Enter your sensitivity and your measured cm/360.</div>`; return; }
      const { profile: _p, ...config } = DEFAULT_CONFIG;
      const s: SessionRecord = {
        id: newId(), kind: 'full', createdAt: Date.now(), updatedAt: Date.now(), appVersion: APP_VERSION, profileId: P.id,
        setup: { sens, cm360, dpi, vMult }, calibration: null, config, seed: newSeed(), results: [], interruptions: [], status: 'running',
        env: { userAgent: navigator.userAgent, rawInput: false, screen: `${screen.width}x${screen.height}`, devicePixelRatio: devicePixelRatio },
      };
      this.calibrate(s, () => this.startRun(s));
    });
  }

  // ------------------------------------------------------------------ calibration

  private calibrate(s: SessionRecord, then: () => void): void {
    this.mode = 'calib'; this.crosshair(true); this.hud(false);
    this.show(`
      <h2>Calibration</h2>
      <p>This checks that a physical mouse movement turns exactly as far here as in the game.</p>
      <p>You need two marks on your mousepad a known distance apart (use a ruler; 10 to 20 cm; longer is more accurate),
      and your in-game 360 marks from before. A book or ruler edge at the far mark helps you stop on it.</p>
      <label>Distance between the ruler marks (cm)</label><input id="L" type="number" step="0.5" value="15">
      <div class="row"><button class="primary" id="go">Start</button><button id="back">Back</button></div>`);
    this.btn('back', () => this.home());
    this.btn('go', () => {
      const L = +$<HTMLInputElement>('L').value || 15;
      const steps: { kind: Sweep['kind']; cm: number; text: string }[] = [
        { kind: 'slow', cm: L, text: `Slow sweep 1 of 2. Put the mouse on the left mark. Press <span class="key">Space</span>, move slowly and straight to the right mark, then press <span class="key">Space</span>.` },
        { kind: 'slow', cm: L, text: `Slow sweep 2 of 2. Same again, slowly.` },
        { kind: 'flick', cm: L, text: `Flick sweep 1 of 2. From the left mark, press <span class="key">Space</span>, then flick fast to the right mark (stop on it), then press <span class="key">Space</span>.` },
        { kind: 'flick', cm: L, text: `Flick sweep 2 of 2. Same again, fast.` },
        { kind: 'verify', cm: s.setup.cm360, text: `Check against the game. Put the mouse on your first in-game 360 mark. Press <span class="key">Space</span>, move to the second 360 mark, press <span class="key">Space</span>. If everything matches, the green post ends up under your crosshair again after exactly one full turn.` },
      ];
      const sweeps: Sweep[] = [];
      this.lockThen(() => this.calibStep(s, steps, 0, sweeps, then));
    });
  }

  private calibStep(s: SessionRecord, steps: { kind: Sweep['kind']; cm: number; text: string }[], i: number, sweeps: Sweep[], then: () => void): void {
    if (i >= steps.length) return this.calibSummary(s, sweeps, then);
    const st = steps[i];
    const verify = st.kind === 'verify';
    this.moveCamera = verify;
    if (verify) {
      const pre = analyzeCalibration(P, s.setup, sweeps, this.input.rawInput === 'raw');
      this.aim.setGain(pre.baseGain); this.aim.setAngles(0, 0); this.scene.showMarker(true);
    } else { this.aim.setAngles(0, 0); this.scene.showMarker(false); }
    this.resume = () => this.calibStep(s, steps, i, sweeps, then);
    this.ui.innerHTML = `<div class="card" style="position:fixed;bottom:16px;max-width:620px"><p>${st.text}</p><p class="dim small">Step ${i + 1} of ${steps.length}. Keep the mouse level; only left-right movement is used.</p></div>`;
    this.onSpace = () => {
      this.rec = { active: true, dx: 0, dy: 0, t0: 0, t1: 0 };
      this.ui.innerHTML = `<div class="card" style="position:fixed;bottom:16px;max-width:620px"><p><b>Recording.</b> Move to the mark, then press <span class="key">Space</span>.</p></div>`;
      this.onSpace = () => {
        const r = this.rec!; this.rec = null;
        if (Math.abs(r.dx) < 50) { this.calibStep(s, steps, i, sweeps, then); return; }
        sweeps.push({ kind: st.kind, cm: st.cm, dx: r.dx, dy: r.dy, durationMs: Math.max(1, r.t1 - r.t0) });
        if (verify) {
          const turned = Math.abs(r.dx) * this.aim.gain;
          this.ui.innerHTML = `<div class="card" style="position:fixed;bottom:16px;max-width:620px"><p>That turned <b>${turned.toFixed(1)}°</b> (one full turn is 360°).</p><p class="dim small">Press <span class="key">Space</span> to see the calibration summary.</p></div>`;
          this.onSpace = () => this.calibStep(s, steps, i + 1, sweeps, then);
        } else this.calibStep(s, steps, i + 1, sweeps, then);
      };
    };
  }

  private calibSummary(s: SessionRecord, sweeps: Sweep[], then: () => void): void {
    this.moveCamera = true; this.resume = null; this.onSpace = null;
    this.input.unlock(); this.scene.showMarker(false);
    const c = analyzeCalibration(P, s.setup, sweeps, this.input.rawInput === 'raw');
    s.env.rawInput = c.rawInput;
    const rowsHtml = [
      ['Browser counts per cm', c.countsPerCm.toFixed(1) + (c.browserToDpiRatio ? ` (${(c.browserToDpiRatio * 100).toFixed(0)}% of your DPI)` : '')],
      ['Slow sweeps agree within', c.slowSpreadPct.toFixed(1) + '%'],
      ['Fast vs slow turn', f1(c.flickVsSlowPct) + ` (flick ${c.flickSpeedCmS.toFixed(0)} cm/s)`],
      ['In-game 360 check', c.verifyErrorDeg === null ? 'not done' : `${(360 + c.verifyErrorDeg).toFixed(1)}° (${f1(c.verifyErrorPct!)})`],
      ['Raw mouse input', c.rawInput ? 'yes' : 'no (browser fallback)'],
    ].map(([a, b]) => `<tr><td>${a}</td><td>${esc(b)}</td></tr>`).join('');
    this.show(`
      <h2>Calibration ${c.consistent ? 'passed' : 'needs attention'}</h2>
      <table>${rowsHtml}</table>
      ${c.consistent ? `<div class="ok">The same physical movement gives the same turn here as in the game.</div>` : ''}
      ${c.issues.map((x) => `<div class="issue">${esc(x)}</div>`).join('')}
      ${c.consistent ? '' : `<p class="dim small">If the same movement gives different turns, the test still works for comparing settings, but it will not feel exactly like the game, and the final value is reported as approximate. Fixing it (usually pointer acceleration) and recalibrating is better.</p>`}
      <div class="row">
        <button class="primary" id="cont">${c.consistent ? 'Continue' : 'Continue anyway (result marked approximate)'}</button>
        <button id="redo">Recalibrate</button><button id="prac">Practise aiming first</button><button id="back">Cancel</button>
      </div>`);
    this.btn('cont', async () => { s.calibration = c; await this.store.save(s); then(); });
    this.btn('redo', () => this.calibrate(s, then));
    this.btn('prac', () => this.sandbox(c.baseGain, () => this.calibSummary(s, sweeps, then)));
    this.btn('back', () => this.home());
  }

  // ------------------------------------------------------------------ sandbox (free practice, nothing recorded)

  private sandboxBack: (() => void) | null = null;
  private sandbox(gain: number, back: () => void): void {
    this.show(`<h2>Practice</h2><p>Twelve flicks at your own setting. Nothing is recorded. Press <span class="key">Esc</span> to stop early.</p><div class="row"><button class="primary" id="go">Start</button></div>`);
    this.btn('go', () => this.lockThen(() => {
      this.mode = 'sandbox'; this.crosshair(true); this.sandboxBack = back; this.resume = null;
      const specs = generateSpecs(rngFor(Date.now(), 'sandbox'), 'flick', 12);
      const plan: BlockPlan = { id: 'sandbox', seq: 0, phase: 'practice', comparison: -1, round: -1, drill: 'flick', ratio: 1, sens: 0, attempts: specs.map((spec) => ({ spec, scored: false })) };
      this.block = new BlockRunner(plan, this.aim, gain, this.keys);
      this.block.start(performance.now());
    }));
  }
  private sandboxDone(): void {
    this.block = null; this.input.unlock(); this.mode = 'calib';
    const b = this.sandboxBack; this.sandboxBack = null; b?.();
  }

  // ------------------------------------------------------------------ run

  private cfgOf(s: SessionRecord): ExperimentConfig { return { ...s.config, profile: P }; }

  private baseGain(s: SessionRecord): number {
    return s.calibration?.baseGain ?? uncalibratedGain(P, s.setup.sens);
  }

  private startRun(s: SessionRecord): void {
    if (!s.calibration) return this.calibrate(s, () => this.startRun(s));
    this.session = s;
    this.exp = Experiment.replay(this.cfgOf(s), s.seed, s.setup.sens, s.results);
    this.mode = 'run'; this.crosshair(false); this.hud(false); this.lastDrill = null; this.lastBreak = performance.now();
    const first = s.results.length === 0;
    this.show(`
      <h2>${first ? (s.kind === 'rematch' ? 'Rematch' : 'How this works') : 'Welcome back'}</h2>
      ${first ? `<p>Just aim, as well as you can, the way you do in game. Don't change anything in your mouse software.</p>
      <p>The app will sometimes change your sensitivity between attempts without telling you. That is the test. Don't try to work out which one you have; just play.</p>
      <p>Each drill starts with a short practice. You'll get a break every few minutes. If you press <span class="key">Esc</span> or leave the tab, the set you were in restarts.</p>`
        : `<p>${s.results.length} sets are done. You'll continue where you left off.</p>`}
      <div class="row"><button class="primary" id="go">Start</button><button id="back">Back</button></div>`);
    this.btn('back', () => this.home());
    this.btn('go', () => this.lockThen(() => this.nextBlock()));
  }

  private phaseLabel(): string {
    const ph = this.exp!.currentPhase;
    if (this.session!.kind === 'rematch') return 'Rematch: blind check';
    return ph === 'search' ? 'Part 1 of 3: exploring' : ph === 'validation' ? 'Part 3 of 3: final blind check' : 'Part 2 of 3: all drills';
  }

  private nextBlock(): void {
    const plan = this.exp!.current();
    if (!plan) { void this.finish(); return; }
    this.crosshair(true); this.hud(true);
    const pr = this.exp!.progress();
    $('hud-drill').textContent = DRILL_INFO[plan.drill].name + (plan.phase === 'practice' ? ' · practice' : '');
    $('hud-phase').textContent = this.phaseLabel();
    $('hud-bar').style.width = `${Math.round((pr.doneInStage / Math.max(1, pr.totalInStage)) * 100)}%`;
    this.resume = () => this.nextBlock();

    const begin = () => {
      this.clear();
      const ratio = plan.sens / this.exp!.baselineSens;
      this.block = new BlockRunner(plan, this.aim, this.baseGain(this.session!) * ratio, this.keys);
      this.block.start(performance.now());
    };
    if (plan.drill !== this.lastDrill) {
      const now = performance.now();
      const wantBreak = this.lastDrill !== null && now - this.lastBreak > BREAK_EVERY_MS;
      this.lastDrill = plan.drill;
      const card = () => {
        const info = DRILL_INFO[plan.drill];
        this.ui.innerHTML = `<div class="card" style="max-width:520px;text-align:center"><h2>${esc(info.name)}</h2><p>${esc(info.how)}</p>
          <p class="dim small">${plan.phase === 'practice' ? 'Practice round first, not scored.' : ''}</p><p>Press <span class="key">Space</span> to start.</p></div>`;
        this.onSpace = begin;
      };
      if (wantBreak) {
        this.ui.innerHTML = `<div class="card" style="max-width:520px;text-align:center"><h2>Break?</h2><p>Progress is saved. Rest your hand for a minute if you like.
          You can also close the tab and resume later.</p><p>Press <span class="key">Space</span> when ready.</p></div>`;
        this.onSpace = () => { this.lastBreak = performance.now(); card(); };
      } else card();
    } else begin();
  }

  private async blockDone(): Promise<void> {
    const b = this.block!; this.block = null;
    this.exp!.record(b.plan.id, b.results, Date.now());
    this.session!.results.push(this.exp!.records[this.exp!.records.length - 1]);
    await this.store.save(this.session!);
    this.nextBlock();
  }

  private interrupted(reason: 'pointer-lock-lost' | 'focus-lost' | 'hidden'): void {
    this.keys.left = this.keys.right = false;
    this.rec = null; this.onSpace = null;
    if (this.mode === 'sandbox') { this.block?.abort(); this.sandboxDone(); return; }
    if (this.mode === 'run' && this.block && this.block.state !== 'done') {
      this.session!.interruptions.push({ planId: this.block.plan.id, at: Date.now(), reason });
      this.block.abort(); this.block = null;
      this.store.save(this.session!);
    }
    if (!this.resume) return;
    this.input.unlock();
    const resume = this.resume;
    this.show(`<h2>Paused</h2><p>${reason === 'pointer-lock-lost' ? 'The mouse was released.' : 'The window lost focus.'} The set you were in will restart from its beginning.</p>
      <div class="row"><button class="primary" id="go">Continue</button><button id="home">Save and quit</button></div>`);
    this.btn('go', () => this.lockThen(resume));
    this.btn('home', () => { this.resume = null; this.home(); });
  }

  private async finish(): Promise<void> {
    const s = this.session!;
    this.resume = null; this.input.unlock(); this.crosshair(false); this.hud(false);
    s.status = 'complete';
    s.report = this.exp!.report();
    if (s.kind === 'rematch' && s.parentId) {
      const parent = await this.store.get(s.parentId);
      if (parent) {
        const pu = Experiment.replay(this.cfgOf(parent), parent.seed, parent.setup.sens, parent.results).validationUnits();
        const ru = this.exp!.validationUnits().map((u) => ({ ...u, k: u.k + 1000 }));
        const ratio = s.report.frozen!.ratio;
        s.pooled = decideValidation([...pu, ...ru], ratio, s.report.frozen!.sens, this.cfgOf(s));
      }
    }
    await this.store.save(s);
    this.results(s);
  }

  // ------------------------------------------------------------------ rematch

  private async rematch(parent: SessionRecord): Promise<void> {
    const fr = parent.report!.frozen!;
    const s: SessionRecord = {
      ...structuredClone(parent), id: newId(), kind: 'rematch', parentId: parent.id, createdAt: Date.now(), updatedAt: Date.now(),
      config: { ...parent.config, mode: 'rematch', rematchRatio: fr.ratio }, seed: newSeed(), results: [], interruptions: [], status: 'running', report: undefined, pooled: undefined,
    };
    const hours = (Date.now() - parent.createdAt) / 3.6e6;
    this.show(`<h2>Next-day rematch</h2>
      <p>A fresh blind head-to-head between your current setting and the candidate from ${esc(new Date(parent.createdAt).toLocaleDateString())},
      with new target patterns. No search this time: about 15 minutes.</p>
      ${hours < 12 ? `<div class="issue">It has only been ${hours.toFixed(0)} hours. A rematch tells you most on a different day.</div>` : ''}
      <p class="dim small">Calibration from that session will be reused. Recalibrate if your mouse, DPI, pad or settings changed.</p>
      <div class="row"><button class="primary" id="go">Use saved calibration</button><button id="recal">Recalibrate</button><button id="back">Back</button></div>`);
    this.btn('go', async () => { await this.store.save(s); this.startRun(s); });
    this.btn('recal', () => this.calibrate(s, () => this.startRun(s)));
    this.btn('back', () => this.home());
  }

  // ------------------------------------------------------------------ results

  private results(s: SessionRecord): void {
    this.mode = 'results'; this.input.unlock(); this.crosshair(false); this.hud(false);
    const r = s.report!;
    const base = r.baselineSens;
    const v = r.validation;
    const cal = s.calibration;
    const approx = cal && !cal.consistent;
    const cmFor = (sens: number) => (s.setup.cm360 * base) / sens;
    let head: string;
    if (r.category === 'beat' && r.recommendation) {
      head = `<div class="verdict beat">Switch to ${r.recommendation.sens.toFixed(3)}</div>
        <p>In a fresh blind test, ${r.recommendation.sens.toFixed(3)} beat your current ${base.toFixed(3)} consistently:
        <b>${f1(v!.meanPct)}</b> overall (${Math.round(s.config.ciLevel * 100)}% range ${f1(v!.ciLowPct)} to ${f1(v!.ciHighPct)}). ${esc(v!.reason)}</p>
        <p class="dim">That is ${cmFor(r.recommendation.sens).toFixed(1)} cm/360 instead of ${s.setup.cm360.toFixed(1)}.</p>`;
    } else if (r.category === 'similar') {
      head = `<div class="verdict similar">Keep ${base.toFixed(3)}</div>
        <p>${v ? `The best setting from the search, ${v.candidateSens.toFixed(3)}, did about the same as your current one in the blind check (${f1(v.meanPct)}, range ${f1(v.ciLowPct)} to ${f1(v.ciHighPct)}). ${esc(v.reason)}` : 'No tested setting did better than your current one during the search.'}
        Keeping your current setting is reasonable.</p>`;
    } else {
      head = `<div class="verdict insufficient">Not enough evidence</div>
        <p>${v ? `The candidate ${v.candidateSens.toFixed(3)} scored ${f1(v.meanPct)} against your current setting, but the range (${f1(v.ciLowPct)} to ${f1(v.ciHighPct)}) is too wide to say whether it is really better. ${esc(v.reason)}` : 'The session did not reach a decision.'}
        Keep your current setting for now; a rematch on another day adds evidence.</p>`;
    }
    const pooled = s.pooled ? `<div class="ok"><b>This rematch combined with the first session's blind check:</b> ${verdictWord(s.pooled.category)}, ${f1(s.pooled.meanPct)} (range ${f1(s.pooled.ciLowPct)} to ${f1(s.pooled.ciHighPct)}) over ${s.pooled.n} paired sets.</div>` : '';

    const valTable = v ? `<h3>Blind check: ${v.candidateSens.toFixed(3)} against ${base.toFixed(3)}, per drill</h3>
      <table><tr><th>Drill</th><th>Difference</th><th>Share of overall</th><th>Paired sets</th></tr>
      ${[...v.perDrill].sort((a, b) => Math.abs(b.contributionPct) - Math.abs(a.contributionPct)).map((d) => `<tr><td>${DRILL_INFO[d.drill].name}</td><td class="${cls(d.meanPct)}">${f1(d.meanPct)}</td><td class="${cls(d.contributionPct)}">${f1(d.contributionPct)}</td><td>${d.n}</td></tr>`).join('')}
      </table><p class="dim small">Rounds: ${v.roundPct.map(f1).join(', ')}. Positive = better than your current setting. "Share of overall" is each drill's weighted part of the overall difference, so it shows which drills drove the result.</p>` : '';

    const sensList = [...new Set(r.perDrill.map((p) => p.sens))].sort((a, b) => a - b);
    const matrix = sensList.length ? `<h3>All-drill comparison against ${base.toFixed(3)} (before the blind check)</h3>
      <table><tr><th>Drill</th>${sensList.map((x) => `<th>${x.toFixed(3)}</th>`).join('')}</tr>
      ${DRILL_ORDER.map((d) => `<tr><td>${DRILL_INFO[d].name}</td>${sensList.map((x) => { const p = r.perDrill.find((q) => q.sens === x && q.drill === d); return p && p.n ? `<td class="${cls(p.meanPct)}">${f1(p.meanPct)}</td>` : '<td class="dim">–</td>'; }).join('')}</tr>`).join('')}
      </table><p class="dim small">Tradeoffs show up here: one value can win flicks while another wins tracking. A midpoint is only ever recommended if it was tested itself.</p>` : '';

    const search = r.comparisons.length ? `<h3>What the app tried, in order</h3><table><tr><th>Stage</th><th>Settings</th><th>Sets per setting</th><th>Leader</th><th>Decision</th></tr>
      ${r.comparisons.map((c) => `<tr><td>${c.phase}</td><td>${c.scores.map((x) => `${x.sens.toFixed(3)}${x.sens === base ? '' : ` <span class="${cls(x.pct)}">(${f1(x.pct)})</span>`}`).join(' · ')}</td><td>${c.rounds * c.drills.length}</td><td>${c.winnerSens.toFixed(3)}</td><td class="dim">${esc(c.decision)}</td></tr>`).join('')}</table>
      <p class="dim small">Search status: ${esc(r.searchStatus)}. Tested: ${r.tested.map((t) => t.sens.toFixed(3)).join(', ')}.</p>` : '';

    const calHtml = cal ? `<h3>Calibration</h3>${approx ? `<div class="issue">Calibration was inconsistent, so the app's turn did not exactly match the game. Treat the number as approximate: about ${r.recommendation ? f1((r.recommendation.sens / base - 1) * 100) : 'no'} change from your current setting.</div>` : `<div class="ok">Consistent: slow ${cal.slowSpreadPct.toFixed(1)}%, fast vs slow ${f1(cal.flickVsSlowPct)}, 360 check ${cal.verifyErrorPct === null ? 'n/a' : f1(cal.verifyErrorPct)}.</div>`}` : '';
    const drills = `<h3>How each drill is scored</h3><table>${DRILL_ORDER.map((d) => `<tr><td>${DRILL_INFO[d].name}</td><td style="text-align:left" class="dim">${esc(METRIC_LABEL[d])}; weight ${(P.drillWeights[d] * 100).toFixed(0)}%</td></tr>`).join('')}</table>
      <p class="dim small">Weights were fixed before testing. Each drill is compared as a percentage against your own setting in the same round, so different units can be combined.
      Minimum improvement worth switching: ${r.minImprovementPct.toFixed(0)}%. Interrupted sets discarded: ${s.interruptions.length}.</p>`;

    const canRematch = s.kind === 'full' && r.frozen && r.frozen.ratio !== 1;
    this.show(`<p class="dim small">${s.kind === 'rematch' ? 'Rematch' : 'Session'} from ${esc(new Date(s.createdAt).toLocaleString())} · ${esc(P.name)}</p>
      ${head}${pooled}
      <div class="row">${canRematch ? '<button class="primary" id="rm">Next-day rematch</button>' : ''}<button id="ex">Export JSON</button><button id="home">Home</button></div>
      ${valTable}${matrix}${search}${calHtml}${drills}`, true);
    this.btn('rm', () => this.rematch(s));
    this.btn('ex', () => download(`sens-lab-${s.id}.json`, exportJson(s)));
    this.btn('home', () => this.home());
  }
}

function verdictWord(c: ValidationResult['category']): string {
  return c === 'beat' ? 'the candidate beat your setting' : c === 'similar' ? 'about the same' : 'still not enough evidence';
}
function verdictShort(r: Report, pooled?: ValidationResult): string {
  const c = pooled?.category ?? r.category;
  if (c === 'beat') return `switch to ${(pooled?.candidateSens ?? r.recommendation?.sens ?? 0).toFixed(3)}`;
  return c === 'similar' ? `keep ${r.baselineSens.toFixed(3)}` : 'not enough evidence';
}

function download(name: string, text: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

