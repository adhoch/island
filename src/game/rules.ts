/**
 * What the player may do, and what it changes: picking up, combining, and the steps of the story. Pure functions
 * from one save to the next (no three, no DOM, no storage), so scripts/check-mystery.ts can play the whole game.
 *
 * Nothing can be failed. A move that is not ready, or is wrong, returns the save it was given, untouched, with a
 * message saying why; the same move is open again at once.
 */
import { ITEMS, RECIPES, has, holdable, thing } from './items';
import type { SaveData } from './Save';
import { DIAL, PLACES, SIGHT_BEARING, SIGHT_TOLERANCE, STEPS, bearingDifference, type MessageId, type Place, type StoryStep } from './story';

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

function advance(save: SaveData, step: StoryStep, extra: Partial<SaveData> = {}): Outcome {
  const next = { ...save, ...extra, step: save.step + 1 };
  next.made = [...next.made, ...step.gives];
  return { save: next, ok: true, message: null, gave: step.gives };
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
}

/** do the story step `stepId`, standing at its place. Only the step the story is waiting for can be done */
export function actStep(save: SaveData, stepId: string, context: ActContext): Outcome {
  const step = nextStep(save);
  if (!step || step.id !== stepId || step.kind === 'combine') return refused(save);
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

/** every move open now: the waiting story step, and each pair in the bag that combines */
export function available(save: SaveData): string[] {
  const moves: string[] = [];
  const step = nextStep(save);
  if (step && step.kind !== 'combine') moves.push(`step:${step.id}`);
  const held = has(save);
  for (const recipe of RECIPES) if (held.includes(recipe.inputs[0]) && held.includes(recipe.inputs[1])) moves.push(`combine:${recipe.inputs[0]}+${recipe.inputs[1]}`);
  for (const item of ITEMS) if (!save.found.includes(item.id)) moves.push(`collect:${item.id}`);
  return moves;
}

/** where the helper arrow and the beeps may lead for the story: the waiting step's place on Easy, never on Hard */
export function helperPlace(save: SaveData): Place | null {
  const step = nextStep(save);
  return save.difficulty === 'easy' && step?.place ? PLACES[step.place] : null;
}
