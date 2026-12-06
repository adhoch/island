/**
 * The hunt's and the story's progress, kept in localStorage so a reload (or tomorrow) carries on. One browser, one hunt: each
 * cousin's tablet has its own. Storage can be missing or full (private tabs), so every access is guarded and the
 * game simply plays without saving.
 */
const KEY = 'island-hunt-v1';

export type Difficulty = 'easy' | 'hard';

export interface SaveData {
  /** shuffles which spot each item hides at */
  seed: number;
  /** every hidden item picked up. Never shrinks: an item used up in a combination stays here, so it never hides again */
  found: string[];
  equipped: string | null;
  /** the getting-warmer chime */
  finder: boolean;
  /** things with no hide spot that the player has been given or has made */
  made: string[];
  /** things used up by combining */
  used: string[];
  /** how many steps of the story are done */
  step: number;
  difficulty: Difficulty;
  /** where the raft floats (x, z, heading); null when there is none, or it is built and not yet put in the water */
  raftAt: [number, number, number] | null;
  /** the captain's marks seen */
  marks: string[];
}

export function freshSave(): SaveData {
  return { seed: Math.floor(Math.random() * 1e9), found: [], equipped: null, finder: true, made: [], used: [], step: 0, difficulty: 'easy', raftAt: null, marks: [] };
}

const pose = (v: unknown): [number, number, number] | null =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? [v[0], v[1], v[2]] : null;

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** a stored value back into a save, or null when it is not one. Fields a save from an older version lacks get defaults */
export function parseSave(value: unknown): SaveData | null {
  if (typeof value !== 'object' || value === null) return null;
  const d = value as Partial<SaveData>;
  if (typeof d.seed !== 'number' || !Array.isArray(d.found)) return null;
  return {
    seed: d.seed,
    found: strings(d.found),
    equipped: typeof d.equipped === 'string' ? d.equipped : null,
    finder: d.finder !== false,
    made: strings(d.made),
    used: strings(d.used),
    step: typeof d.step === 'number' && d.step > 0 ? Math.floor(d.step) : 0,
    difficulty: d.difficulty === 'hard' ? 'hard' : 'easy',
    raftAt: pose(d.raftAt),
    marks: strings(d.marks),
  };
}

export function loadSave(): SaveData {
  try {
    const raw = localStorage.getItem(KEY);
    const save = raw ? parseSave(JSON.parse(raw)) : null;
    if (save) return save;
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
