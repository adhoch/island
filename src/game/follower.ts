/**
 * The follower's thread, first part: who answers the whistle, and what does she want? A bone whistle with four
 * holes lies on a beach (items.ts). Played from the flat rock on the west beach, the right tune of four notes brings
 * a seal up the sand. The captain's confession holds how the tune begins and the keeper's last note how it ends, so
 * both earlier threads have to be finished first.
 *
 * The seal is the island's one animal. Before she has answered she keeps to her own water off the west beach and
 * dives when the player comes near; afterwards she follows, always in the nearest deep sea to where the player is.
 * What she does is decided here, as a state stepped through time from the player's place and the depth of the sea;
 * Seal.ts only draws it.
 *
 * Pure data and rules (no three, no DOM, no storage), so scripts/check-mystery.ts can check them. The thread adds
 * nothing to the save: the whistle is a hidden thing (`found`), the seal's answer a given one (`made`). Nothing here
 * can be failed: a tune that brings nothing returns the save it was given with a line saying why.
 */
import { rng, type Difficulty, type SaveData } from './Save';
import type { V2 } from './story';
import type { ThreadPage } from './thread';

/** the hidden thing the thread starts with (an entry of ITEMS) */
export const WHISTLE = 'whistle';
/** the flat rock at the waterline of the west beach: the whistle is played from here, and the tune gives the answer */
export const ROCK: { at: V2; gives: string[] } = { at: [-771, 176], gives: ['sealAnswer'] };

/** the letters that each hold half of the tune (things of MADE, given by the ship's bell and the tide post) */
const TUNE_HOLDERS = ['confession', 'keeperNote'];
/** the marker that the seal coat was given back (a thing of MADE, given by the choice in cave.ts) */
const COAT_GIVEN = 'coatGiven';
const HOLDER_NAMES = ["the captain's confession", "the keeper's last note"];

export function isFollowerThing(id: string) {
  return id === WHISTLE || ROCK.gives.includes(id);
}

// ---- the tune

/** the whistle's holes, lowest note first */
export const HOLES = [1, 2, 3, 4];

/** the tune that calls her: the four holes, each once, in an order the seed deals */
export function tune(seed: number): number[] {
  const rand = rng((seed ^ 0x51ea1c0d) >>> 0);
  const notes = [...HOLES];
  for (let i = notes.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [notes[i], notes[j]] = [notes[j], notes[i]];
  }
  return notes;
}

const holesWord = (count: number) => `${count} ${count === 1 ? 'hole' : 'holes'}`;
const ORDINALS = ['first', 'second', 'third', 'fourth'];
/** how the note at `index` stands to the one before it: "2 holes higher" */
const stepWords = (notes: number[], index: number) => `${holesWord(Math.abs(notes[index] - notes[index - 1]))} ${notes[index] > notes[index - 1] ? 'higher' : 'lower'}`;

/**
 * Half of the tune as it is written: `half` 0 is the captain's (how it begins), 1 the keeper's (how it ends). Easy
 * names the two holes. Hard names none: it says how far each note lies above or below the one before, and three such
 * steps between four different holes fit one tune only.
 */
export function tuneLine(seed: number, half: number, difficulty: Difficulty): string {
  const notes = tune(seed);
  if (difficulty === 'easy') {
    return half === 0 ? `It begins with hole ${notes[0]}, then hole ${notes[1]}.` : `It ends with hole ${notes[2]}, then hole ${notes[3]}.`;
  }
  return half === 0
    ? `The ${ORDINALS[1]} note is ${stepWords(notes, 1)} than the ${ORDINALS[0]}.`
    : `The ${ORDINALS[2]} note is ${stepWords(notes, 2)} than the ${ORDINALS[1]}, and the ${ORDINALS[3]} is ${stepWords(notes, 3)} than the ${ORDINALS[2]}.`;
}

/** the sentence each letter gains: who knew that half, and the half itself */
export function tuneSentence(seed: number, half: number, difficulty: Difficulty): string {
  const line = tuneLine(seed, half, difficulty);
  return half === 0
    ? `The seals come to a tune of four notes on a bone whistle, and I only ever learned how it starts. ${line}`
    : `From the beach I have heard the end of the tune the seals come to. ${line}`;
}

type Held = Pick<SaveData, 'seed' | 'found' | 'made' | 'difficulty'>;

/** which halves of the tune the player has read: the captain's, the keeper's */
export function tuneHalvesKnown(save: Pick<SaveData, 'made'>): boolean[] {
  return TUNE_HOLDERS.map((id) => save.made.includes(id));
}

export const answered = (save: Pick<SaveData, 'made'>) => ROCK.gives.every((id) => save.made.includes(id));
export const hasWhistle = (save: Pick<SaveData, 'found'>) => save.found.includes(WHISTLE);

/** what the rock's page shows above its buttons: the halves of the tune that are known, so nothing must be remembered */
export function whistleLines(save: Held): string[] {
  const known = tuneHalvesKnown(save);
  return known.flatMap((has, half) => (has ? [`${half === 0 ? 'The captain' : 'The keeper'}: "${tuneLine(save.seed, half, save.difficulty).replace(/\.$/, '')}".`] : []));
}

// ---- the pages

export const WHISTLE_PAGE: ThreadPage = {
  heading: 'Something from the sand',
  title: 'The bone whistle',
  text: 'A small whistle made of bone, with four holes in a row. Hole 1 gives the lowest note and hole 4 the highest. Words are scratched along its side: "Play her tune from the flat rock on the west beach".',
};

export const SEAL_ANSWER: ThreadPage = {
  heading: 'What came to the whistle',
  title: 'The seal on the sand',
  text: 'A grey seal swims in to the tune and pulls herself up the sand beside you. She is not afraid. She looks at the whistle, then out to sea, then at you, for a long time. She is one of the seal-folk, and the seal coat the captain took is hers. Without it she cannot go home. She will stay near you now, out in the water, until it is found.',
};

/** the page for a follower thing the player has, to be read again from the questions page */
export function followerPage(save: Pick<SaveData, 'found' | 'made'>, id: string): ThreadPage | null {
  if (id === WHISTLE) return hasWhistle(save) ? WHISTLE_PAGE : null;
  return ROCK.gives.includes(id) && save.made.includes(id) ? SEAL_ANSWER : null;
}

// ---- the whistle at the rock

export const WHISTLE_LINES = {
  none: 'A flat rock at the edge of the sea, worn smooth. It looks like a place to sit and play a tune.',
  /** (the game opens the rock's page in place of saying this) */
  choose: 'Play four notes.',
  quiet: 'The whistle sings out over the water. Nothing answers.',
  wrong: 'Nothing is lost: read the tune again and try once more.',
  comes: 'The whistle sings out over the water. Something is swimming in.',
  /** the right tune again while she is on the sand */
  here: 'The whistle sings out over the water. She is listening.',
  /** the right tune after the seal coat has been given back */
  home: 'The whistle sings out over the water. She has her coat and has gone home. The tune is only a tune now.',
};

/** what a tune played with part of it unknown is told: which letter still holds the rest */
export function needTuneLine(known: boolean[]) {
  const missing = HOLDER_NAMES.filter((_, half) => !known[half]);
  return `${WHISTLE_LINES.quiet} You do not know the whole tune yet: ${missing.join(' and ')} ${missing.length === 1 ? 'holds' : 'hold'} the rest.`;
}

export interface WhistleOutcome {
  save: SaveData;
  /** the seal comes to this tune */
  ok: boolean;
  /** the whistle is in the bag and wants four notes: open the rock's page */
  choose: boolean;
  line: string;
  /** things put in the bag: her answer, the first time */
  gave: string[];
}

/**
 * Play the whistle at the rock. `notes` is the four holes played, in order. Without the whistle the rock is only a
 * rock; with it and no notes it asks for four. She comes only to the right tune played by someone who has read both
 * halves of it; the first time, that gives her answer. Everything else returns the save it was given.
 */
export function blowWhistle(save: SaveData, notes?: number[]): WhistleOutcome {
  const refused = (line: string, choose = false): WhistleOutcome => ({ save, ok: false, choose, line, gave: [] });
  if (!hasWhistle(save)) return refused(WHISTLE_LINES.none);
  if (!notes) return refused(WHISTLE_LINES.choose, true);
  const known = tuneHalvesKnown(save);
  if (known.includes(false)) return refused(needTuneLine(known));
  const answer = tune(save.seed);
  if (notes.length !== answer.length || answer.some((value, i) => value !== notes[i])) return refused(`${WHISTLE_LINES.quiet} ${WHISTLE_LINES.wrong}`);
  if (save.made.includes(COAT_GIVEN)) return refused(WHISTLE_LINES.home);
  if (answered(save)) return { save, ok: true, choose: false, line: WHISTLE_LINES.comes, gave: [] };
  return { save: { ...save, made: [...save.made, ...ROCK.gives] }, ok: true, choose: false, line: WHISTLE_LINES.comes, gave: [...ROCK.gives] };
}

// ---- for the questions page (thread.ts builds it)

export const FOLLOWER_QUESTION = {
  title: 'Who answers the whistle, and what do they want?',
  whistleFact: 'The whistle is to be played from the flat rock on the west beach.',
  halfFacts: ['The captain knew how the tune begins.', 'The keeper heard how the tune ends.'],
  answer: 'A seal answers it. She belongs to the seal-folk, and the seal coat the captain took is hers. She cannot go home without it, so she stays near you while you look for it.',
  /** what her answer adds to the question of the coat */
  coatFact: 'It belongs to the seal who answers the whistle.',
};

// ---- the seal

/** the distances (m), speeds (m/s) and times (s) of what she does */
export const SEAL = {
  /** the least depth of sea she floats in */
  floatDepth: 2,
  /** she rises to watch a player this near */
  watch: 60,
  /** before she has answered she dives when the player is this near; afterwards, this near */
  shy: 10,
  near: 4,
  /** she follows a player within this of deep sea, and is not drawn when the player is farther from her than `far` */
  reach: 150,
  far: 250,
  /** a way longer than this, or one with shallow water on it, she goes by diving */
  hop: 40,
  swim: 3.2,
  walk: 0.9,
  /** radians a second she turns */
  turn: 1.6,
  /** called, she is ashore within `landWithin`; she rests there until the player is `leaveAt` away or `stayMost` has passed */
  landWithin: 45,
  leaveAt: 30,
  stayMost: 50,
  /** gone home, she is never seen farther than this from `home` */
  homeWater: 45,
  /** her own water before she has answered, and where she comes ashore: both off the west beach */
  home: [-806, 178] as V2,
  landing: [-768, 178] as V2,
};

export type SealMode =
  | 'hidden' | 'surface' | 'rest' | 'rise' | 'watch' | 'settle' | 'swim' | 'dive'
  | 'swimIn' | 'walkUp' | 'ashore' | 'walkDown' | 'swimOut';

/** the modes in which she is on the beach or in its shallows: the only ones where the sea may be under `floatDepth` */
export const LANDING_MODES: SealMode[] = ['swimIn', 'walkUp', 'ashore', 'walkDown', 'swimOut'];

/** the clip each mode plays (names as in the model, after `Seal|`) and how long (s) a mode that plays its clip once lasts */
export const SEAL_CLIPS: Record<SealMode, string | null> = {
  hidden: null, surface: 'Swim_F_UP_IP', rest: 'Swim_idle_horisontal', rise: 'Swim_Hor_To_Ver', watch: 'Swim_Idle_Vertical', settle: 'Swim_Ver_To_Hor',
  swim: 'Swim_F_IP', dive: 'Swim_F_Down_IP', swimIn: 'Swim_Slow_F_IP', walkUp: 'Walk_F_IP', ashore: 'Idle_on_land_1', walkDown: 'Walk_F_IP', swimOut: 'Swim_Slow_F_IP',
};
export const LAND_IDLES = ['Idle_on_land_1', 'Idle_on_land_2', 'Idle_on_land_3'];
export const SEAL_ONCE: Partial<Record<SealMode, number>> = { surface: 0.83, rise: 1.67, settle: 1.67, dive: 0.83 };

/** how far under the sea's surface her origin floats in each water mode, in the model's own metres (upright, her origin is at her tail) */
export const SEAL_SINK: Partial<Record<SealMode, number>> = { surface: 0.45, rest: 0.32, rise: 0.45, watch: 0.56, settle: 0.45, swim: 0.34, dive: 0.7, swimIn: 0.3, swimOut: 0.3 };

export interface SealState {
  mode: SealMode;
  x: number;
  z: number;
  /** the way she faces, radians about the vertical (0 looks along +z) */
  heading: number;
  /** seconds in this mode */
  time: number;
  /** where she is making for in the water, or null when there is no sea for her near the player */
  to: V2 | null;
  /** seconds until she next thinks about where to be, and until a resting or watching spell ends */
  think: number;
  spell: number;
  /** called to the beach, and not yet back in the water */
  called: boolean;
  /** how many times she has come ashore */
  landings: number;
  /** which land idle she plays (an index into LAND_IDLES) */
  idle: number;
  /** her own stream of chances */
  rand: number;
}

export interface SealInput {
  player: V2;
  /** she has answered the whistle (the save holds her answer) */
  answered: boolean;
  /** the right tune was played since the last step */
  called: boolean;
  /** the depth of the sea at a place, in metres; 0 or less on land, and where the water is a pool or a river */
  depth(x: number, z: number): number;
  /** she has her coat and has gone home: she keeps to her own water as before her answer, and no tune brings her */
  gone?: boolean;
  /** it is night: a seal who has gone home is under the water until day */
  night?: boolean;
}

export function sealStart(seed: number): SealState {
  return { mode: 'hidden', x: SEAL.home[0], z: SEAL.home[1], heading: Math.PI / 2, time: 0, to: null, think: 0, spell: 0, called: false, landings: 0, idle: 0, rand: (seed ^ 0x2f6b1a77) >>> 0 };
}

/** the next chance in her stream, 0 to 1; moves the stream on */
function chance(state: SealState): number {
  state.rand = (state.rand + 0x6d2b79f5) >>> 0;
  let t = state.rand;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const apart = (ax: number, az: number, bx: number, bz: number) => Math.hypot(ax - bx, az - bz);
const deep = (input: SealInput, x: number, z: number) => input.depth(x, z) >= SEAL.floatDepth;

/** the nearest deep sea to a place, looking outward ring by ring; null when there is none within `reach` */
export function nearestDeep(input: SealInput, at: V2, least: number): V2 | null {
  for (let radius = Math.max(6, least); radius <= SEAL.reach; radius += 6) {
    let best: V2 | null = null, bestDepth = 0;
    for (let bearing = 0; bearing < 16; bearing++) {
      const angle = (bearing / 16) * Math.PI * 2;
      const x = at[0] + Math.sin(angle) * radius, z = at[1] + Math.cos(angle) * radius;
      const depth = input.depth(x, z);
      // a little more than she needs, so the place still serves when she drifts a step
      if (depth >= SEAL.floatDepth + 0.3 && depth > bestDepth) [best, bestDepth] = [[x, z], depth];
    }
    if (best) return best;
  }
  return null;
}

/** is the straight way between two places deep sea all along? */
function clearWay(input: SealInput, ax: number, az: number, bx: number, bz: number) {
  const steps = Math.ceil(apart(ax, az, bx, bz) / 2);
  for (let i = 1; i <= steps; i++) if (input.depth(ax + ((bx - ax) * i) / steps, az + ((bz - az) * i) / steps) < SEAL.floatDepth + 0.15) return false;
  return true;
}

/** where she wants to be in the water: by the player once she has answered, in her own water before */
function wanted(state: SealState, input: SealInput): V2 | null {
  if (input.answered) return nearestDeep(input, input.player, SEAL.near + 2);
  // her own water: a place near home, away from the player
  let best: V2 | null = null, bestAway = SEAL.shy + 8;
  for (let i = 0; i < 6; i++) {
    const angle = chance(state) * Math.PI * 2, radius = chance(state) * 8;
    const x = SEAL.home[0] + Math.sin(angle) * radius, z = SEAL.home[1] + Math.cos(angle) * radius;
    const away = apart(x, z, input.player[0], input.player[1]);
    if (input.depth(x, z) >= SEAL.floatDepth + 0.3 && away > bestAway) [best, bestAway] = [[x, z], away];
  }
  return best;
}

/** the deep water nearest the landing, on the line out from it to her home: where she comes up when called */
function offLanding(input: SealInput): V2 | null {
  const [lx, lz] = SEAL.landing, [hx, hz] = SEAL.home;
  const length = apart(lx, lz, hx, hz);
  for (let along = 4; along <= length + 30; along += 2) {
    const x = lx + ((hx - lx) * along) / length, z = lz + ((hz - lz) * along) / length;
    if (input.depth(x, z) >= SEAL.floatDepth + 0.3) return [x, z];
  }
  return null;
}

const turned = (from: number, to: number, most: number) => {
  const gap = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + Math.max(-most, Math.min(most, gap));
};
const toward = (ax: number, az: number, bx: number, bz: number) => Math.atan2(bx - ax, bz - az);

/** move her toward a place at a speed, facing the way she goes; true when she is there */
function go(state: SealState, to: V2, speed: number, dt: number): boolean {
  const gap = apart(state.x, state.z, to[0], to[1]);
  state.heading = turned(state.heading, toward(state.x, state.z, to[0], to[1]), SEAL.turn * 2 * dt);
  if (gap <= speed * dt) {
    [state.x, state.z] = to;
    return true;
  }
  state.x += ((to[0] - state.x) / gap) * speed * dt;
  state.z += ((to[1] - state.z) / gap) * speed * dt;
  return false;
}

function enter(state: SealState, mode: SealMode) {
  state.mode = mode;
  state.time = 0;
}

/**
 * Step her through `dt` seconds. Returns a new state; the one given is not changed. She changes place only by
 * swimming or walking at her own speed, or by coming up from a dive somewhere else.
 */
export function sealStep(before: SealState, given: SealInput, dt: number): SealState {
  // gone home, she is as she was before her answer, and deaf to the tune
  const gone = !!given.gone;
  const input: SealInput = gone ? { ...given, answered: false, called: false } : given;
  const state: SealState = { ...before, to: before.to ? [...before.to] : null };
  if (gone) state.called = false;
  state.time += dt;
  state.think -= dt;
  state.spell -= dt;
  const [px, pz] = input.player;
  const playerGap = apart(state.x, state.z, px, pz);
  const landing = LANDING_MODES.includes(state.mode);
  if (input.called && !landing) state.called = true;
  // called while she is on the beach: she stays longer, or turns back if she was leaving
  if (input.called && landing) {
    if (state.mode === 'ashore') state.time = 0;
    else if (state.mode === 'walkDown') enter(state, 'walkUp');
    else if (state.mode === 'swimOut') enter(state, 'swimIn');
  }

  if (gone && landing) {
    // she leaves the beach at once, from wherever on it she is
    if (state.mode === 'ashore' || state.mode === 'walkUp') enter(state, 'walkDown');
    else if (state.mode === 'swimIn') enter(state, 'swimOut');
  }

  if (state.mode === 'hidden') {
    if (state.time < 1.2 || (gone && input.night)) return state;
    if (state.called) {
      const from = offLanding(input);
      if (from) {
        [state.x, state.z] = from;
        state.heading = toward(from[0], from[1], SEAL.landing[0], SEAL.landing[1]);
        enter(state, 'surface');
      }
      return state;
    }
    if (state.think > 0) return state;
    state.think = 1;
    const to = wanted(state, input);
    if (!to || apart(to[0], to[1], px, pz) > SEAL.far) return state;
    [state.x, state.z] = to;
    state.to = to;
    state.heading = toward(to[0], to[1], px, pz);
    enter(state, 'surface');
    return state;
  }

  if (landing) return sealLanding(state, input, dt, playerGap);

  // in the water: a player too near, a call, or a player gone far away all send her under
  const keep = input.answered ? SEAL.near : SEAL.shy;
  const strayed = gone && (!!input.night || apart(state.x, state.z, SEAL.home[0], SEAL.home[1]) > SEAL.homeWater);
  if (state.mode !== 'dive' && (strayed || playerGap < keep || playerGap > SEAL.far || (state.called && state.mode !== 'surface') || !deep(input, state.x, state.z))) {
    enter(state, 'dive');
    return state;
  }
  if (state.mode === 'dive') {
    const ahead: V2 = [state.x + Math.sin(state.heading) * SEAL.swim * dt, state.z + Math.cos(state.heading) * SEAL.swim * dt];
    if (deep(input, ahead[0], ahead[1])) [state.x, state.z] = ahead;
    if (state.time >= SEAL_ONCE.dive!) {
      enter(state, 'hidden');
      state.think = 1.2 + chance(state) * 2;
    }
    return state;
  }
  if (state.mode === 'surface') {
    if (state.time >= SEAL_ONCE.surface!) {
      const from = state.called ? offLanding(input) : null;
      if (from && apart(state.x, state.z, from[0], from[1]) < 3) enter(state, 'swimIn');
      else if (state.called) enter(state, 'dive');
      else {
        enter(state, 'rest');
        state.spell = 2 + chance(state) * 3;
      }
    }
    return state;
  }

  // where should she be? thought about once a second
  let newPlace = false;
  if (state.think <= 0) {
    state.think = 1;
    if (input.answered) {
      const to = nearestDeep(input, input.player, SEAL.near + 2);
      if (!to) {
        enter(state, 'dive');
        return state;
      }
      // she stays where she is while that is still a good place: near enough, and no farther than the best by much
      const best = apart(to[0], to[1], px, pz);
      if (playerGap > best + 14) {
        state.to = to;
        newPlace = true;
      }
    }
  }
  const wantGap = state.to ? apart(state.x, state.z, state.to[0], state.to[1]) : 0;
  const mustMove = state.to !== null && wantGap > 3;
  // the way is looked at before she sets off, and again when she is given a new place while swimming
  if (mustMove && (state.mode !== 'swim' || newPlace)) {
    if (wantGap > SEAL.hop || !clearWay(input, state.x, state.z, state.to![0], state.to![1])) {
      enter(state, 'dive');
      return state;
    }
    if (state.mode === 'rest') enter(state, 'swim');
    else if (state.mode === 'watch') enter(state, 'settle');
  }

  switch (state.mode) {
    case 'swim': {
      if (!state.to || go(state, state.to, SEAL.swim, dt)) {
        enter(state, 'rest');
        state.spell = 2 + chance(state) * 3;
      }
      break;
    }
    case 'rest': {
      if (state.spell <= 0 && playerGap < SEAL.watch) enter(state, 'rise');
      else if (state.spell <= -12) {
        // a long rest with nobody near: she swims a little way and rests again
        const angle = chance(state) * Math.PI * 2;
        const to: V2 = [state.x + Math.sin(angle) * 8, state.z + Math.cos(angle) * 8];
        state.spell = 4 + chance(state) * 6;
        if (!input.answered && apart(to[0], to[1], SEAL.home[0], SEAL.home[1]) < 14 && clearWay(input, state.x, state.z, to[0], to[1]) && apart(to[0], to[1], px, pz) > SEAL.shy + 6) state.to = to;
      }
      break;
    }
    case 'rise': {
      state.heading = turned(state.heading, toward(state.x, state.z, px, pz), SEAL.turn * dt);
      if (state.time >= SEAL_ONCE.rise!) {
        enter(state, 'watch');
        state.spell = 7 + chance(state) * 8;
      }
      break;
    }
    case 'watch': {
      state.heading = turned(state.heading, toward(state.x, state.z, px, pz), SEAL.turn * dt);
      if (state.spell <= 0 || playerGap > SEAL.watch + 10) enter(state, 'settle');
      break;
    }
    case 'settle': {
      if (state.time >= SEAL_ONCE.settle!) {
        enter(state, 'rest');
        state.spell = 3 + chance(state) * 5;
      }
      break;
    }
  }
  return state;
}

/** the beach: in through the shallows, up the sand, a rest, and back */
function sealLanding(state: SealState, input: SealInput, dt: number, playerGap: number): SealState {
  const out = () => offLanding(input) ?? SEAL.home;
  switch (state.mode) {
    case 'swimIn': {
      const arrived = go(state, SEAL.landing, SEAL.swim, dt);
      if (arrived || input.depth(state.x, state.z) < 0.35) enter(state, 'walkUp');
      break;
    }
    case 'walkUp': {
      if (go(state, SEAL.landing, SEAL.walk, dt)) {
        enter(state, 'ashore');
        state.landings += 1;
        state.spell = 3 + chance(state) * 3;
        state.idle = 1;
      }
      break;
    }
    case 'ashore': {
      if (state.spell <= 0) {
        state.spell = 3.3 + chance(state) * 3;
        state.idle = Math.floor(chance(state) * LAND_IDLES.length);
      }
      // she turns, slowly, to face whoever called her
      state.heading = turned(state.heading, toward(state.x, state.z, input.player[0], input.player[1]), SEAL.turn * 0.3 * dt);
      if (playerGap > SEAL.leaveAt || state.time >= SEAL.stayMost) enter(state, 'walkDown');
      break;
    }
    case 'walkDown': {
      go(state, out(), SEAL.walk, dt);
      if (input.depth(state.x, state.z) >= 0.35) enter(state, 'swimOut');
      break;
    }
    case 'swimOut': {
      const arrived = go(state, out(), SEAL.swim, dt);
      if (arrived || input.depth(state.x, state.z) >= SEAL.floatDepth + 0.3) {
        state.called = false;
        state.to = [state.x, state.z];
        enter(state, input.gone ? 'dive' : 'rest');
        state.spell = 2 + chance(state) * 3;
        state.think = 2;
      }
      break;
    }
  }
  return state;
}

/** is she drawn? */
export const sealDrawn = (state: SealState) => state.mode !== 'hidden';
