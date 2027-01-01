// Mouse and keyboard input. Pointer Lock gives relative movement (movementX/Y) with
// no cursor or screen edge. Where the browser supports it (Chromium on Windows,
// macOS and ChromeOS), unadjustedMovement asks for raw counts that skip OS pointer
// acceleration. Elsewhere it falls back to ordinary Pointer Lock, and calibration
// measures and corrects the scaling.

export interface InputHandlers {
  move(dx: number, dy: number, t: number): void;
  down(t: number): void;
  key(code: string, down: boolean, t: number): void;
  /** Pointer lock was lost, or the tab lost focus or was hidden. */
  interrupted(reason: 'pointer-lock-lost' | 'focus-lost' | 'hidden'): void;
}

export type RawInput = 'raw' | 'plain';

export class PointerInput {
  locked = false;
  rawInput: RawInput = 'plain';
  private wantLock = false;
  handlers: InputHandlers | null = null;

  constructor(private el: HTMLElement) {
    document.addEventListener('pointerlockchange', () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === this.el;
      if (was && !this.locked && this.wantLock) this.handlers?.interrupted('pointer-lock-lost');
    });
    document.addEventListener('mousemove', (e) => {
      if (this.locked && (e.movementX || e.movementY)) this.handlers?.move(e.movementX, e.movementY, e.timeStamp);
    });
    document.addEventListener('mousedown', (e) => { if (this.locked && e.button === 0) this.handlers?.down(e.timeStamp); });
    document.addEventListener('keydown', (e) => {
      if (!this.locked) return;
      if (['KeyA', 'KeyD', 'Space'].includes(e.code)) e.preventDefault();
      if (!e.repeat) this.handlers?.key(e.code, true, e.timeStamp);
    });
    document.addEventListener('keyup', (e) => { if (this.locked) this.handlers?.key(e.code, false, e.timeStamp); });
    window.addEventListener('blur', () => { if (this.wantLock) this.handlers?.interrupted('focus-lost'); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.wantLock) this.handlers?.interrupted('hidden'); });
  }

  /** Must be called from a click handler (browsers require a user gesture). */
  async lock(): Promise<RawInput> {
    this.wantLock = true;
    const req = this.el.requestPointerLock as (o?: { unadjustedMovement?: boolean }) => Promise<void> | void;
    const chromium = (navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } }).userAgentData?.brands?.some((b) => b.brand === 'Chromium') ?? false;
    try {
      const r = req.call(this.el, { unadjustedMovement: true });
      if (r instanceof Promise) await r;
      // Only Chromium honours the option; other browsers accept and ignore it.
      this.rawInput = chromium ? 'raw' : 'plain';
    } catch (e) {
      if ((e as DOMException).name === 'NotSupportedError') {
        const r = req.call(this.el);
        if (r instanceof Promise) await r;
        this.rawInput = 'plain';
      } else throw e;
    }
    return this.rawInput;
  }

  /** Leave pointer lock on purpose (breaks, results); not an interruption. */
  unlock(): void {
    this.wantLock = false;
    if (document.pointerLockElement) document.exitPointerLock();
  }
}
