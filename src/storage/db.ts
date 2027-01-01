// Sessions live in the browser's IndexedDB. Nothing leaves the machine unless the
// player exports a JSON file.

import type { CalibrationResult, Setup } from '../calibration/calibration';
import type { BlockRecord, ExperimentConfig, Report, ValidationResult } from '../search/experiment';

export const APP_VERSION = '0.1.0';

export interface Interruption { planId: string; at: number; reason: 'pointer-lock-lost' | 'focus-lost' | 'hidden' | 'quit' }

export interface SessionRecord {
  id: string;
  kind: 'full' | 'rematch';
  parentId?: string;
  createdAt: number;
  updatedAt: number;
  appVersion: string;
  profileId: string;
  setup: Setup;
  calibration: CalibrationResult | null;
  /** Config minus the profile object (stored by id). */
  config: Omit<ExperimentConfig, 'profile'>;
  seed: number;
  /** Completed blocks only, in order. Interrupted blocks are not here. */
  results: BlockRecord[];
  interruptions: Interruption[];
  status: 'running' | 'complete';
  report?: Report;
  /** Rematch only: this rematch's blind check pooled with the parent session's. */
  pooled?: ValidationResult;
  env: { userAgent: string; rawInput: boolean; screen: string; devicePixelRatio: number };
}

const DB = 'sens-optimizer';
const STORE = 'sessions';

function open(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = idb.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function tx<T>(idb: IDBFactory, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open(idb).then((db) => new Promise<T>((res, rej) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); res(req.result); };
    t.onerror = () => { db.close(); rej(t.error); };
  }));
}

export class SessionStore {
  constructor(private idb: IDBFactory = globalThis.indexedDB) {}
  save(s: SessionRecord): Promise<IDBValidKey> { s.updatedAt = Date.now(); return tx(this.idb, 'readwrite', (st) => st.put(structuredClone(s))); }
  get(id: string): Promise<SessionRecord | undefined> { return tx(this.idb, 'readonly', (st) => st.get(id)); }
  async list(): Promise<SessionRecord[]> {
    const all = await tx<SessionRecord[]>(this.idb, 'readonly', (st) => st.getAll());
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  delete(id: string): Promise<undefined> { return tx(this.idb, 'readwrite', (st) => st.delete(id)); }
}

/** Everything needed to audit or re-run the analysis: calibration, candidate
 *  assignments, raw attempt results, interruptions and the seed. */
export function exportJson(s: SessionRecord): string {
  return JSON.stringify({ format: 'sens-optimizer-session', formatVersion: 1, ...s }, null, 2);
}

export function newId(): string {
  return `${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 8)}`;
}
