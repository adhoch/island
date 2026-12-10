/**
 * The keeper's thread: the second side mystery, followed in any order beside the keeper's log and the ship's thread.
 * Where did the lighthouse keeper go? A slate by the keeper's house holds one line of a tide table; three things the
 * keeper left on a last walk down to the west beach (items.ts) hold the other three; a tide post on that beach keeps
 * the keeper's last note in a tin box that only comes free at low water.
 *
 * The sea in the game does not rise or fall. The tide is a rule: the day has four parts and the seed deals each a
 * water mark, 1 (the lowest) to 4. The post shows the mark for the hour with a pointer; `tideMark` and `lowWater`
 * are there for anything else that needs to ask.
 *
 * Pure data and rules (no three, no DOM, no storage), so scripts/check-mystery.ts can check them. The thread adds
 * nothing to the save: a walk find is a hidden thing (`found`); the slate's table and the note are given ones
 * (`made`). Nothing here can be failed: a read or a wait that gives nothing returns the save it was given.
 */
import { tuneSentence } from './follower';
import { rng, type Difficulty, type SaveData } from './Save';
import { REST_UNTIL, type V2 } from './story';
import type { ThreadPage } from './thread';

export interface WalkFind {
  /** the hidden thing the keeper left (an entry of ITEMS) */
  id: string;
  name: string;
  /** what it tells of the last walk: a fact for the questions page (never a line of the tide table) */
  walk: string;
  /** what it is like in the hand, and where its page of the tide book is, for its own page */
  look: string;
  page: string;
}

/** in the order the keeper left them, from the lighthouse down to the sea */
export const WALK_FINDS: WalkFind[] = [
  { id: 'keeperLantern', name: "The keeper's lantern", walk: 'The keeper set a lantern down beside the trail, a little way below the lighthouse.', look: 'It is the keeper\'s lantern, cold and empty', page: 'folded inside its little door' },
  { id: 'keeperStick', name: "The keeper's walking stick", walk: 'The keeper left the trail in the jungle and pushed a walking stick into the ground there.', look: 'It is the keeper\'s walking stick, worn smooth at the top', page: 'tied round it with string' },
  { id: 'keeperBoots', name: "The keeper's boots", walk: 'The keeper took off a pair of boots and stood them side by side above the west beach.', look: 'They are the keeper\'s boots, stood neatly side by side', page: 'rolled up inside the left boot' },
];

/** the slate by the keeper's house, on the summit: reading it gives its line of the table */
export const SLATE: { at: V2; gives: string[] } = { at: [-290, -296], gives: ['tideTable'] };
/** the tide post on the west beach: at low water its tin box gives the keeper's last note */
export const POST: { at: V2; gives: string[] } = { at: [-762, 176], gives: ['keeperNote'] };

export function isWalkFind(id: string) {
  return WALK_FINDS.some((find) => find.id === id);
}

/** the things that belong to this thread: shown on the questions page, never among the bag's other things */
export function isKeeperThing(id: string) {
  return isWalkFind(id) || SLATE.gives.includes(id) || POST.gives.includes(id);
}

// ---- the tide

export interface TidePart {
  id: string;
  name: string;
  /** the hours this part runs between (night runs through midnight) */
  from: number;
  to: number;
  /** the hour a wait for this part moves the clock to */
  wait: number;
}

/** the four parts of the day. Morning and night are waited for as a rest on a bench waits for them */
export const TIDE_PARTS: TidePart[] = [
  { id: 'morning', name: 'Morning', from: 4, to: 10, wait: REST_UNTIL.morning },
  { id: 'midday', name: 'Midday', from: 10, to: 16, wait: 12.5 },
  { id: 'evening', name: 'Evening', from: 16, to: 20, wait: 17.5 },
  { id: 'night', name: 'Night', from: 20, to: 4, wait: REST_UNTIL.night },
];

/** which part of the day an hour is in (an index into TIDE_PARTS) */
export function partAt(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  return TIDE_PARTS.findIndex((part) => (part.from < part.to ? h >= part.from && h < part.to : h >= part.from || h < part.to));
}

/** the water's mark in each part of the day, by index into TIDE_PARTS: 1 to 4, each once */
export function tideMarks(seed: number): number[] {
  const rand = rng((seed ^ 0x7a3d91c5) >>> 0);
  const marks = [1, 2, 3, 4];
  for (let i = marks.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [marks[i], marks[j]] = [marks[j], marks[i]];
  }
  return marks;
}

/** the mark the water stands at, at an hour of the day */
export function tideMark(seed: number, hour: number): number {
  return tideMarks(seed)[partAt(hour)];
}

/** is the water at its lowest at this hour? */
export function lowWater(seed: number, hour: number): boolean {
  return tideMark(seed, hour) === 1;
}

// ---- the table, in four lines: the slate's, then one with each walk find

/** the things that each hold a line of the table, in the order of the day's parts they tell of */
export const LINE_HOLDERS = [...SLATE.gives, ...WALK_FINDS.map((find) => find.id)];

export interface TideClue {
  /** the part of the day the line is about (an index into TIDE_PARTS) */
  part: number;
  /** Easy: the mark in that part. Hard: never told */
  mark: number | null;
  /** Hard, a walk find's line: how many marks the water rose (or, below zero, fell) since the part before */
  step: number | null;
}

/** what the line held by `holder` (an index into LINE_HOLDERS) tells */
export function tideClue(seed: number, holder: number, difficulty: Difficulty): TideClue {
  const marks = tideMarks(seed);
  if (difficulty === 'easy') return { part: holder, mark: marks[holder], step: null };
  return { part: holder, mark: null, step: holder === 0 ? null : marks[holder] - marks[holder - 1] };
}

const marksWord = (count: number) => `${count} ${count === 1 ? 'mark' : 'marks'}`;

/**
 * The line as it is written. Easy states the mark. Hard states no mark: the slate gives the rule, and each walk find
 * says how far the water rose or fell since the part before, so the table has to be worked out.
 */
export function tideLine(seed: number, holder: number, difficulty: Difficulty): string {
  const clue = tideClue(seed, holder, difficulty);
  const part = TIDE_PARTS[clue.part];
  if (clue.mark !== null) return `${part.name}: the water stands at mark ${clue.mark}.`;
  if (clue.step === null) return `The water stands at each of the ${TIDE_PARTS.length} marks for one part of the day. Mark 1 is the lowest.`;
  return `From ${TIDE_PARTS[clue.part - 1].id} to ${part.id} the water ${clue.step > 0 ? 'rises' : 'falls'} ${marksWord(Math.abs(clue.step))}.`;
}

const unstopped = (line: string) => line.replace(/\.$/, '');

/** the slate's page: the keeper's line of the table, and where the keeper was going */
export function slatePage(seed: number, difficulty: Difficulty): ThreadPage {
  const line = tideLine(seed, 0, difficulty);
  const going = 'When the water is at its lowest I am going down to my tide post on the west beach';
  const text = difficulty === 'easy'
    ? `The keeper wrote the tide on this slate. It says: "${unstopped(line)}". Under that it says: "${going}. The rest of my tide table is in my pocket book".`
    : `Chalk on a slate by the door, in the keeper's hand: "${line}" Under it, written fast: "${going}, to put things right. My pocket tide book has the rest of the table".`;
  return { heading: "The keeper's slate", title: "The keeper's tide table", text };
}

/** the page a walk find opens: what it is, and its line of the table. Easy is two short sentences */
export function walkFindPage(seed: number, id: string, difficulty: Difficulty): ThreadPage | null {
  const index = WALK_FINDS.findIndex((find) => find.id === id);
  if (index < 0) return null;
  const { name, look, page } = WALK_FINDS[index];
  const line = unstopped(tideLine(seed, index + 1, difficulty));
  const text = difficulty === 'easy'
    ? `${look}. A page of the keeper's tide book is ${page}: "${line}".`
    : `${look}. A page torn from the keeper's pocket tide book is ${page}: "${line}". The keeper was on the way down to the sea, and did not come back for it.`;
  return { heading: 'Something the keeper left', title: name, text };
}

export const KEEPER_NOTE: ThreadPage = {
  heading: 'What the tin box was keeping',
  title: "The keeper's last note",
  text: 'I found out what the old captain took: a seal coat, from a rock in the sea. I have kept this light burning for a ship that is never coming. I looked all over the island for the coat and could not find where he hid it. So at low water I am walking out to the rocks where the seals lie, to say sorry for him and to promise the coat will come home. If you are reading this, I did not get back to finish what I began. Please find the coat and finish it for me.',
};

/** the note as it is read: the keeper's own words, then how the seals' tune ends (follower.ts) */
export function notePage(seed: number, difficulty: Difficulty): ThreadPage {
  return { ...KEEPER_NOTE, text: `${KEEPER_NOTE.text} ${tuneSentence(seed, 1, difficulty)}` };
}

type Held = Pick<SaveData, 'seed' | 'found' | 'made' | 'difficulty'>;

export const slateRead = (save: Pick<SaveData, 'made'>) => SLATE.gives.every((id) => save.made.includes(id));
export const noteRead = (save: Pick<SaveData, 'made'>) => POST.gives.every((id) => save.made.includes(id));

/** the page for a keeper thing the player has, to be read again from the questions page */
export function keeperPage(save: Held, id: string): ThreadPage | null {
  if (SLATE.gives.includes(id)) return save.made.includes(id) ? slatePage(save.seed, save.difficulty) : null;
  if (POST.gives.includes(id)) return save.made.includes(id) ? notePage(save.seed, save.difficulty) : null;
  return save.found.includes(id) ? walkFindPage(save.seed, id, save.difficulty) : null;
}

/** how many of the table's four lines the player has */
export function linesKnown(save: Pick<SaveData, 'found' | 'made'>) {
  return (slateRead(save) ? 1 : 0) + WALK_FINDS.filter((find) => save.found.includes(find.id)).length;
}

// ---- the slate

export interface SlateOutcome {
  save: SaveData;
  /** things put in the bag by this read: the table, the first time */
  gave: string[];
  page: ThreadPage;
}

/** read the slate: the first read gives its line of the table; every read opens its page */
export function readSlate(save: SaveData): SlateOutcome {
  const page = slatePage(save.seed, save.difficulty);
  if (slateRead(save)) return { save, gave: [], page };
  return { save: { ...save, made: [...save.made, ...SLATE.gives] }, gave: [...SLATE.gives], page };
}

// ---- the post

/** the waits the post's page offers: each part of the day (indices into TIDE_PARTS) */
export const POST_CHOICES = TIDE_PARTS.map((_, part) => part);

export const POST_LINES = {
  empty: 'The tin box under the lowest mark is open and empty.',
  shut: 'A tin box is clamped shut under the lowest mark.',
  slate: "The keeper's slate, up by the lighthouse, tells more.",
  wrong: 'The tin box stays shut. Nothing is lost: read the tide table again.',
};

/** what the post shows at an hour: the part of the day and the pointer's mark */
export function postReading(seed: number, hour: number) {
  return `It is ${TIDE_PARTS[partAt(hour)].id}, and the pointer on the tide post stands at mark ${tideMark(seed, hour)}.`;
}

export interface PostOutcome {
  save: SaveData;
  /** the box opened and gave the note */
  ok: boolean;
  /** the whole table is known: open the post's page and ask which part of the day to wait for */
  choose: boolean;
  line: string;
  /** things put in the bag */
  gave: string[];
  /** the hour a wait moves the clock to; null when nothing was waited for */
  hour: number | null;
}

/**
 * Read the tide post at an hour, or wait beside it for a part of the day (`wait`, an index into TIDE_PARTS). It
 * always tells its reading. With the note taken, or with fewer than four lines of the table, that is all; with all
 * four and no wait it asks for one; a wait moves the clock, and only a wait for low water opens the box, once.
 */
export function readPost(save: SaveData, hour: number, wait?: number): PostOutcome {
  const told = (line: string, choose = false, to: number | null = null): PostOutcome => ({ save, ok: false, choose, line, gave: [], hour: to });
  const reading = postReading(save.seed, hour);
  if (noteRead(save)) return told(`${reading} ${POST_LINES.empty}`);
  const known = linesKnown(save);
  if (known < LINE_HOLDERS.length) return told(`${reading} ${POST_LINES.shut} You know ${known} of the ${LINE_HOLDERS.length} lines of the keeper's tide table. ${POST_LINES.slate}`);
  const part = wait === undefined ? undefined : TIDE_PARTS[wait];
  if (!part) return told(reading, true);
  const waited = `You wait until ${part.id}. ${postReading(save.seed, part.wait)}`;
  if (!lowWater(save.seed, part.wait)) return told(`${waited} ${POST_LINES.wrong}`, false, part.wait);
  return { save: { ...save, made: [...save.made, ...POST.gives] }, ok: true, choose: false, line: waited, gave: [...POST.gives], hour: part.wait };
}

/**
 * What the post's page shows above its buttons, so nothing has to be remembered. Easy: the four parts with their
 * marks, and which is the lowest. Hard: the four lines, the slate's first and then the finds' in the order found.
 */
export function postLines(save: Held): string[] {
  if (save.difficulty === 'easy') {
    return tideMarks(save.seed).map((mark, part) => `${TIDE_PARTS[part].name}: mark ${mark}.${mark === 1 ? ' That is the lowest.' : ''}`);
  }
  const held = [...save.made.filter((id) => SLATE.gives.includes(id)), ...save.found.filter(isWalkFind)];
  return held.map((id) => {
    const holder = LINE_HOLDERS.indexOf(id);
    return `${holder === 0 ? "The keeper's slate" : WALK_FINDS[holder - 1].name}: "${unstopped(tideLine(save.seed, holder, 'hard'))}".`;
  });
}

// ---- for the questions page (thread.ts builds it)

export const KEEPER_QUESTION = {
  title: 'Where did the lighthouse keeper go?',
  /** what the slate adds */
  slateFact: "The keeper's tide post stands on the west beach.",
  answer: 'The keeper walked down from the lighthouse, across the jungle to the west beach, and at low water went out to the rocks where the seals lie, to promise the seal coat would come home. The keeper did not get back to finish, and asks you to.',
  /** what the note adds to the question of the coat */
  coatFact: 'The keeper looked all over the island for it and never found it.',
};
