/**
 * What the player may do, and what it changes: picking up, combining, and the steps of the story. Pure functions
 * from one save to the next (no three, no DOM, no storage), so scripts/check-mystery.ts can play the whole game.
 *
 * Nothing can be failed. A move that is not ready, or is wrong, returns the save it was given, untouched, with a
 * message saying why; the same move is open again at once.
 */
import { ITEMS, RECIPES, has, holdable, thing } from './items';
import type { SaveData } from './Save';
import { BERTH_NEAR, MARKS, MOORINGS, NIGHT_FOR_TORCH } from './voyage';
import { DIAL, PLACES, SIGHT_BEARING, SIGHT_TOLERANCE, STEPS, bearingDifference, distance, lockAnswer, type MessageId, type StepNeed, type StoryStep } from './story';

export interface Outcome {
  save: SaveData;
  /** the move happened */
  ok: boolean;
  /** why not, when there is something to say */
  message: MessageId | null;
  /** things put in the bag by the move */
  gave: string[];
}

const refused = (save: SaveData, message: MessageId | null = null): Outcome => ({ save, ok: false, message, gave: [] });

/** the step the story is waiting for; null once it is finished */
export function nextStep(save: SaveData): StoryStep | null {
  return STEPS[save.step] ?? null;
}

export function storyDone(save: SaveData) {
  return save.step >= STEPS.length;
}

/**
 * Move the story past whatever is already done, and give back the same save when nothing is: the marks chapter with
 * all five marks seen, the captain's chest with what it holds already in the bag. A save from before these were
 * steps can hold both. Nothing is added to the bag.
 */
export function settle(save: SaveData): SaveData {
  for (;;) {
    const step = nextStep(save);
    const done = step?.kind === 'marks'
      ? MARKS.every((mark) => save.marks.includes(mark.id))
      : step?.id === 'captainChest' && step.gives.every((id) => save.made.includes(id));
    if (!done) return save;
    save = { ...save, step: save.step + 1 };
  }
}

function advance(save: SaveData, step: StoryStep, extra: Partial<SaveData> = {}): Outcome {
  const next = { ...save, ...extra, step: save.step + 1 };
  next.made = [...next.made, ...step.gives];
  return { save: settle(next), ok: true, message: null, gave: step.gives };
}

const NEED_MESSAGES: Record<StepNeed['thing'], MessageId> = { rod: 'needRod', torch: 'needTorch', raft: 'needRaft' };

/** whether the thing a step cannot be done without is where it has to be */
function needMet(save: SaveData, step: StoryStep) {
  const need = step.needs;
  if (!need) return true;
  if (!has(save).includes(need.thing)) return false;
  if (need.how === 'held') return save.equipped === need.thing;
  if (need.how === 'berthed') return !!save.raftAt && !!step.place && distance([save.raftAt[0], save.raftAt[1]], PLACES[step.place].at) <= BERTH_NEAR;
  return true;
}

/** pick up a hidden item. A weapon or tool goes straight into the hand, as in the first hunt */
export function collectItem(save: SaveData, id: string): Outcome {
  const def = ITEMS.find((item) => item.id === id);
  if (!def || save.found.includes(id)) return refused(save);
  return { save: { ...save, found: [...save.found, id], equipped: holdable(def) ? id : save.equipped }, ok: true, message: null, gave: [id] };
}

/** the recipe two things make, in either order */
export function recipeFor(a: string, b: string) {
  return RECIPES.find((recipe) => (recipe.inputs[0] === a && recipe.inputs[1] === b) || (recipe.inputs[0] === b && recipe.inputs[1] === a));
}

/** join two things the player has. Both are used up; the hand takes the new thing if it held one of them */
export function combine(save: SaveData, a: string, b: string): Outcome {
  const held = has(save);
  const recipe = a !== b && held.includes(a) && held.includes(b) ? recipeFor(a, b) : undefined;
  if (!recipe) return refused(save, 'noFit');
  const output = thing(recipe.output);
  const inHand = save.equipped === a || save.equipped === b;
  const joined: SaveData = {
    ...save,
    used: [...save.used, a, b],
    made: [...save.made, recipe.output],
    equipped: inHand ? (output && holdable(output) ? recipe.output : null) : save.equipped,
  };
  // joining the map's halves is itself a step of the story
  const step = nextStep(save);
  if (step?.kind === 'combine' && step.id === recipe.output) return { ...advance(joined, step), gave: [recipe.output] };
  return { save: joined, ok: true, message: null, gave: [recipe.output] };
}

export interface ActContext {
  /** 0 by day, 1 at night */
  night: number;
  /** the compass bearing the camera faces, degrees */
  facing: number;
  /** the dial position chosen, if the player has chosen one */
  pick?: number;
  /** what the player set on a lock, in order: sign numbers for the sea chest, indices into MARKS for the captain's */
  code?: number[];
}

/** do the story step `stepId`, standing at its place. Only the step the story is waiting for can be done */
export function actStep(save: SaveData, stepId: string, context: ActContext): Outcome {
  // (the captain's chest can still be looked into when the story is over)
  if (stepId === 'captainChest' && storyDone(save)) return refused(save, 'chestEmpty');
  const step = nextStep(save);
  // a combine step is done in the bag, the marks step by seeing the marks
  if (!step || step.id !== stepId || step.kind === 'combine' || step.kind === 'marks') return refused(save);
  if (!needMet(save, step)) return refused(save, NEED_MESSAGES[step.needs!.thing]);
  if (step.lock) {
    if (!context.code) return refused(save, 'chooseLock');
    const answer = lockAnswer(save.seed, step.lock);
    return context.code.length === answer.length && answer.every((value, i) => value === context.code![i]) ? advance(save, step) : refused(save, 'wrongCode');
  }
  if (step.kind === 'sight') {
    const off = Math.abs(bearingDifference(context.facing, SIGHT_BEARING));
    return off <= SIGHT_TOLERANCE[save.difficulty] ? advance(save, step) : refused(save, 'sightTurn');
  }
  if (step.kind === 'dial') {
    const held = has(save);
    if (!held.includes('signalLens')) return refused(save, 'needLens');
    if (save.difficulty === 'hard' && !held.includes('cipherKey')) return refused(save, 'needKey');
    if (context.night <= 0.5) return refused(save, 'needNight');
    if (context.pick === undefined) return refused(save, 'chooseDial');
    if (context.pick !== DIAL[save.difficulty].answer) return refused(save, 'wrongPoint');
    // the lens stays in the dial
    return advance(save, step, { used: [...save.used, 'signalLens'] });
  }
  return advance(save, step);
}

/** call the raft to a mooring post: it floats at the post's berth */
export function bringRaft(save: SaveData, mooringId: string): Outcome {
  const mooring = MOORINGS.find((entry) => entry.id === mooringId);
  if (!mooring) return refused(save);
  if (!has(save).includes('raft')) return refused(save, 'noRaft');
  if (save.raftAt && save.raftAt.every((value, i) => value === mooring.berth[i])) return refused(save, 'raftHere');
  return { save: { ...save, raftAt: [...mooring.berth] }, ok: true, message: null, gave: [] };
}

export interface SeeContext {
  /** looking at the mark through the spyglass */
  scoped: boolean;
  /** standing by the mark with the torch in the hand */
  torch: boolean;
  /** 0 by day, 1 at night */
  night: number;
}

/**
 * Record one of the captain's marks: a far one through the spyglass, a near one by torchlight after dark. They count
 * only while the story waits for them (the captain's letter has been read); the fifth ends that chapter.
 */
export function seeMark(save: SaveData, markId: string, context: SeeContext): Outcome {
  const mark = MARKS.find((entry) => entry.id === markId);
  const step = nextStep(save);
  if (!mark || step?.kind !== 'marks' || save.marks.includes(markId)) return refused(save);
  const shown = mark.kind === 'far' ? context.scoped : context.torch && context.night >= NIGHT_FOR_TORCH;
  if (!shown) return refused(save);
  return { save: settle({ ...save, marks: [...save.marks, markId] }), ok: true, message: null, gave: [] };
}

/** every move open now: the waiting story step, and each pair in the bag that combines */
export function available(save: SaveData): string[] {
  const moves: string[] = [];
  const step = nextStep(save);
  if (step && step.kind !== 'combine' && step.kind !== 'marks') moves.push(`step:${step.id}`);
  const held = has(save);
  for (const recipe of RECIPES) if (held.includes(recipe.inputs[0]) && held.includes(recipe.inputs[1])) moves.push(`combine:${recipe.inputs[0]}+${recipe.inputs[1]}`);
  for (const item of ITEMS) if (!save.found.includes(item.id)) moves.push(`collect:${item.id}`);
  return moves;
}
