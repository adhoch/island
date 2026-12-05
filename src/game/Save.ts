/**
 * The hunt's progress, kept in localStorage so a reload (or tomorrow) carries on. One browser, one hunt: each
 * cousin's tablet has its own. Storage can be missing or full (private tabs), so every access is guarded and the
 * game simply plays without saving.
 */
const KEY = 'island-hunt-v1';

export interface SaveData {
  /** shuffles which spot each item hides at */
  seed: number;
  found: string[];
  equipped: string | null;
  /** the getting-warmer chime */
  finder: boolean;
}

export function freshSave(): SaveData {
  return { seed: Math.floor(Math.random() * 1e9), found: [], equipped: null, finder: true };
}

export function loadSave(): SaveData {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const d = JSON.parse(raw) as Partial<SaveData>;
      if (typeof d.seed === 'number' && Array.isArray(d.found)) {
        return { seed: d.seed, found: d.found.filter((x) => typeof x === 'string'), equipped: d.equipped ?? null, finder: d.finder !== false };
      }
    }
  } catch { /* no storage: play without it */ }
  return freshSave();
}

export function storeSave(d: SaveData) {
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
  } catch { /* no storage */ }
}

/** a small repeatable random stream (mulberry32) */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
