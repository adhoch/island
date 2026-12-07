/**
 * The Find pulse: the player presses for it, an arrow shows the way to the nearest thing to find for a few seconds,
 * and then it has to recharge. Pure rules (no three, no DOM), so scripts/check-mystery.ts can check them.
 */
import { ITEMS, RECIPES, has } from './items';
import { nextStep } from './rules';
import type { Difficulty, SaveData } from './Save';
import type { MessageId, PlaceId, V2 } from './story';
import { MARKS } from './voyage';

/** how long the arrow shows after a press */
export const SHOW_SECONDS = 4;
/** how long the pulse then takes to be ready again */
export const RECHARGE_SECONDS: Record<Difficulty, number> = { hard: 20, easy: 10 };

/** `seconds` is how long the current phase has lasted (not used while ready) */
export interface PulseState {
  phase: 'ready' | 'showing' | 'recharging';
  seconds: number;
}

export const PULSE_READY: PulseState = { phase: 'ready', seconds: 0 };

/** the hidden things still to be found before `thingId` can be had: none once it is in the bag, or was made and used */
export function missingParts(save: SaveData, thingId: string): string[] {
  if (has(save).includes(thingId) || save.made.includes(thingId)) return [];
  if (ITEMS.some((item) => item.id === thingId)) return save.found.includes(thingId) ? [] : [thingId];
  const recipe = RECIPES.find((entry) => entry.output === thingId);
  return recipe ? recipe.inputs.flatMap((input) => missingParts(save, input)) : [];
}

/**
 * What the pulse may lead to now. When the waiting step needs a thing the player has not got: only that thing's parts
 * still hidden (none left means it is all in the bag, waiting to be joined). While the story waits for the captain's
 * marks: the marks not yet seen. Otherwise the waiting step's place (when it has one) and every hidden thing.
 */
export function pulseWanted(save: SaveData): { place: PlaceId | null; items: string[]; marks: string[] } {
  const step = nextStep(save);
  if (step?.needs && !has(save).includes(step.needs.thing)) return { place: null, items: missingParts(save, step.needs.thing), marks: [] };
  if (step?.kind === 'marks') return { place: null, items: [], marks: MARKS.filter((mark) => !save.marks.includes(mark.id)).map((mark) => mark.id) };
  return { place: step?.place ?? null, items: ITEMS.filter((item) => !save.found.includes(item.id)).map((item) => item.id), marks: [] };
}

/** the candidate nearest to `from` on the map (x and z only: the distance the arrow shows); null when there is none */
export function nearestOnMap<T extends { at: V2 }>(from: V2, candidates: readonly T[]): T | null {
  let nearest: T | null = null;
  let nearestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = Math.hypot(candidate.at[0] - from[0], candidate.at[1] - from[1]);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = candidate;
    }
  }
  return nearest;
}

/** a press of the Find control. It starts a showing only when the pulse is ready and there is something to point at */
export function pressPulse(state: PulseState, hasTarget: boolean): PulseState {
  return state.phase === 'ready' && hasTarget ? { phase: 'showing', seconds: 0 } : state;
}

/**
 * `dt` seconds later. A showing whose target is gone, with nothing else to point at, ends at once and costs no
 * recharge. The recharge is over when its seconds reach the length of the difficulty set now.
 */
export function stepPulse(state: PulseState, dt: number, hasTarget: boolean, difficulty: Difficulty): PulseState {
  if (state.phase === 'ready') return state;
  if (state.phase === 'showing') {
    if (!hasTarget) return PULSE_READY;
    const seconds = state.seconds + dt;
    return seconds >= SHOW_SECONDS ? { phase: 'recharging', seconds: 0 } : { phase: 'showing', seconds };
  }
  const seconds = state.seconds + dt;
  return seconds >= RECHARGE_SECONDS[difficulty] ? PULSE_READY : { phase: 'recharging', seconds };
}

/** how full the pulse is, 0 to 1: 1 when ready, 0 while the arrow shows, rising over the recharge */
export function pulseCharge(state: PulseState, difficulty: Difficulty) {
  if (state.phase === 'ready') return 1;
  if (state.phase === 'showing') return 0;
  return Math.min(1, state.seconds / RECHARGE_SECONDS[difficulty]);
}

/** what to say to a press with nothing to point at: the story may still be waiting on something done in the bag */
export function pulseRefusal(save: SaveData): MessageId {
  return nextStep(save) ? 'findInBag' : 'findNothing';
}
