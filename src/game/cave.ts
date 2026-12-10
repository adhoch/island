/**
 * The sea cave under the west cliffs, where the captain hid the seal coat, and the choice the coat brings.
 *
 * The cave is entered from the raft, and only at low water (keeper.ts keeps the tide). Someone who has the keeper's
 * last note has worked the tide table out, and may wait at the mouth for low water; anyone else waits for the clock.
 * Inside is the seal coat. With the coat held, each time the seal comes ashore to her tune (follower.ts) there is one
 * choice: give it back, or keep it for now. Keeping makes a swimmer fast and can always be changed to giving; giving
 * sends her home.
 *
 * Pure data and rules (no three, no DOM, no storage), so scripts/check-mystery.ts can check them. The thread adds
 * three things to MADE (items.ts) and no save key: the coat, and two markers for the choice made.
 */
import type { SaveData } from './Save';
import type { V2 } from './story';
import type { ThreadPage } from './thread';
import { TIDE_PARTS, lowWater, noteRead, tideMarks } from './keeper';

/**
 * The cave: its mouth at the foot of the cliff, the way out to sea from it (a heading: x by sine, z by cosine), how
 * near a raft must be to go in, how far the seal keeps off, and what it gives.
 */
export const CAVE: { at: V2; out: number; reach: number; keepOff: number; gives: string[] } = {
  at: [-814, -210],
  out: (250 * Math.PI) / 180,
  reach: 9,
  keepOff: 14,
  gives: ['sealCoat'],
};

/**
 * The cave's solid pieces, in the mouth's own frame: `across` the mouth (to the left of someone looking out to sea
 * is positive), `along` the way out (negative is into the cliff), a width across, a depth along, and the heights of
 * the bottom and the top above the sea. Two pillars and a lintel make the arch; the dark inside is a solid block
 * just behind it, so the cave cannot be walked into. Landmarks.ts builds them and makes each a collider.
 */
export interface CaveBlock {
  part: 'pillar' | 'lintel' | 'inside';
  across: number;
  along: number;
  width: number;
  depth: number;
  bottom: number;
  top: number;
}
export const CAVE_BLOCKS: CaveBlock[] = [
  { part: 'pillar', across: -3.3, along: -0.4, width: 1.8, depth: 2.8, bottom: -3, top: 5.0 },
  { part: 'pillar', across: 3.3, along: -0.4, width: 1.8, depth: 2.8, bottom: -3, top: 5.0 },
  { part: 'lintel', across: 0, along: -0.4, width: 8.4, depth: 2.8, bottom: 3.7, top: 5.8 },
  { part: 'inside', across: 0, along: -1.9, width: 5.2, depth: 1.6, bottom: -3, top: 3.9 },
];

/**
 * The water in the mouth: a slab between the pillars whose top stands at the tide's mark, `low` at mark 1 (under the
 * sea's own surface, so the mouth stands open) and `step` higher for each mark above it.
 */
export const CAVE_WATER = { along: 0.55, width: 4.8, depth: 0.5, low: -0.5, step: 1.1 };

/** the place in the world of a point in the mouth's frame */
export function cavePoint(across: number, along: number): V2 {
  const [x, z] = CAVE.at, sine = Math.sin(CAVE.out), cosine = Math.cos(CAVE.out);
  return [x + cosine * across + sine * along, z - sine * across + cosine * along];
}

const COAT = CAVE.gives[0];
/** the choice's two markers (things of MADE with no page): the coat kept for now, and the coat given back */
export const CHOICE: { gives: string[] } = { gives: ['coatKept', 'coatGiven'] };
const [KEPT, GIVEN] = CHOICE.gives;

/** how many times as fast a swimmer is with the seal coat on */
export const COAT_SWIM = 1.6;

type Made = Pick<SaveData, 'made'>;

export const coatFound = (save: Made) => save.made.includes(COAT);
export const coatGiven = (save: Made) => save.made.includes(GIVEN);
/** the coat is in the player's keeping: found, and not given back */
export const holdsCoat = (save: Made) => coatFound(save) && !coatGiven(save);
/** the player chose to keep the coat, and has it still */
export const wearsCoat = (save: Made) => holdsCoat(save) && save.made.includes(KEPT);
export const swimFactor = (save: Made) => (wearsCoat(save) ? COAT_SWIM : 1);

/** the things this file gives: shown on the questions page (thread.ts), never among the bag's other things */
export const isCaveThing = (id: string) => id === COAT || CHOICE.gives.includes(id);
/** the two markers, which have no page to read */
export const isCoatMarker = (id: string) => CHOICE.gives.includes(id);

export const COAT_PAGE: ThreadPage = {
  heading: 'In the sea cave',
  title: 'The seal coat',
  text: 'The raft slides in under the rock on the low water. At the back of the cave, on a dry shelf high above the tide line, lies a bundle wrapped in an old sail. Inside is a coat of soft grey fur, as bright as the day it was left on its rock in the sea. This is the seal coat the captain took. Somebody has been waiting a very long time for it to come home.',
};

export const LAST_PAGE: ThreadPage = {
  heading: "At the water's edge",
  title: 'The seal goes home',
  text: 'You hold out the seal coat. She takes it gently and looks at you for a long while. Then she turns, slides down the sand and into the sea. Far out she lifts her head to look back, and then she is away under the waves, going home. What the captain took has gone back, and what the keeper promised is done. Seals will come to these rocks by day now, and they will not be afraid of you.',
};

/** the page for a cave thing the player has, to be read again from the questions page; the markers have none */
export function cavePage(save: Made, id: string): ThreadPage | null {
  return id === COAT && coatFound(save) ? COAT_PAGE : null;
}

export const CAVE_LINES = {
  raft: 'A dark cave opens in the foot of the cliff. Only a raft could get in under the rock.',
  full: 'The sea fills the mouth of the cave. A raft could only get in when the water is at its lowest.',
  post: 'The tide post on the west beach shows how high the water stands.',
  /** above the two buttons of the wait page */
  ask: "You know the keeper's tide table, so you know when the water will be low.",
  empty: 'The shelf at the back of the cave is bare now.',
};

/** the two buttons of the wait page, in order */
export const WAIT_CHOICES = ['Wait here for low water', 'Sail on'];
/** the two buttons of the choice page, in order */
export const COAT_CHOICES = ['Give it back', 'Keep it for now'];

export const CHOICE_LINES = {
  /** above the two buttons of the choice page */
  ask: 'She looks at the seal coat in your arms, and then at you. It is hers. What will you do?',
  keep: 'You pull the seal coat round your shoulders. It is warm, and the sea feels like home. She watches from the sand. You can give it back whenever you call her.',
  kept: 'You keep the seal coat on. She is still watching.',
  none: 'You have no seal coat to give.',
};

export interface CaveOutcome {
  save: SaveData;
  /** the raft went in and the coat was found */
  ok: boolean;
  line: string;
  /** the water is not low and the tide table is known: ask whether to wait here for low water */
  offerWait: boolean;
  /** things put in the bag */
  gave: string[];
  /** the hour a wait moves the clock to; null when nothing was waited for */
  hour: number | null;
}

/**
 * Go into the cave at an hour, or (`wait`) wait at its mouth for low water. Only a rider gets in, and only at low
 * water; the coat is found once. A wait is offered to someone who has the keeper's last note, and moves the clock
 * to low water. Everything but finding the coat returns the save it was given.
 */
export function enterCave(save: SaveData, at: { riding: boolean; hour: number }, wait = false): CaveOutcome {
  const told = (line: string, offerWait = false, hour: number | null = null): CaveOutcome => ({ save, ok: false, line, offerWait, gave: [], hour });
  if (!at.riding) return told(CAVE_LINES.raft);
  if (coatFound(save) || coatGiven(save)) return told(CAVE_LINES.empty);
  if (lowWater(save.seed, at.hour)) return { save: { ...save, made: [...save.made, ...CAVE.gives] }, ok: true, line: '', offerWait: false, gave: [...CAVE.gives], hour: null };
  if (!noteRead(save)) return told(`${CAVE_LINES.full} ${CAVE_LINES.post}`);
  if (!wait) return told(CAVE_LINES.full, true);
  const low = TIDE_PARTS[tideMarks(save.seed).indexOf(1)];
  return told(`You wait on the raft until ${low.id}. The water has gone down, and the mouth of the cave stands open.`, false, low.wait);
}

/** is the choice asked now? Only of someone holding the coat, as the seal comes up the sand */
export const choiceOffered = (save: Made, landed: boolean) => landed && holdsCoat(save);

export type CoatChoice = 'give' | 'keep';

export interface ChoiceOutcome {
  save: SaveData;
  /** the coat was given back */
  given: boolean;
  line: string;
  /** markers put in the save */
  gave: string[];
}

/**
 * Choose what to do with the coat. Keeping is remembered once and can be chosen again without change; giving is
 * remembered once and ends the choice. Without the coat in hand the save comes back as it was given.
 */
export function chooseCoat(save: SaveData, choice: CoatChoice): ChoiceOutcome {
  if (!holdsCoat(save)) return { save, given: false, line: CHOICE_LINES.none, gave: [] };
  if (choice === 'give') return { save: { ...save, made: [...save.made, GIVEN] }, given: true, line: '', gave: [GIVEN] };
  if (wearsCoat(save)) return { save, given: false, line: CHOICE_LINES.kept, gave: [] };
  return { save: { ...save, made: [...save.made, KEPT] }, given: false, line: CHOICE_LINES.keep, gave: [KEPT] };
}

// ---- for the questions page (thread.ts builds it)

export const COAT_QUESTION = {
  /** shown once the seal has answered: where she keeps looking */
  caveFact: 'The seal keeps looking north along the shore, to a dark cave at the foot of the west cliffs. The sea fills it except at low water.',
  answer: 'It belongs to the seal-folk. The captain hid it on a dry shelf in the sea cave under the west cliffs, and now it is in your keeping.',
  answerGiven: 'It belongs to the seal-folk. The captain hid it in the sea cave under the west cliffs. You gave it back, and she has gone home with it.',
};
