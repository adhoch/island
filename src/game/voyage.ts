/**
 * The raft, the captain's marks and his chest: where things are and the numbers the rules use. Pure data (no three,
 * no DOM), so scripts/check-mystery.ts can check it. Coordinates are (x, z) in metres.
 */
import { ISLETS, LIGHTHOUSE } from '../world/layout';
import { rng } from './Save';
import type { V2 } from './story';

/** a post in the shallows where the raft can be called to. `berth` is where it then floats: x, z, heading */
export interface Mooring {
  id: string;
  name: string;
  at: V2;
  berth: [number, number, number];
}

export const MOORINGS: Mooring[] = [
  { id: 'beachMooring', name: 'the beach where you woke up', at: [640, 34], berth: [650, 34, Math.PI / 2] },
  { id: 'villageMooring', name: 'the village beach', at: [-430, 372], berth: [-430, 382, Math.PI] },
  { id: 'isletMooring', name: 'the palm islet', at: [762, -48], berth: [755, -48, -Math.PI / 2] },
  { id: 'skerryMooring', name: 'the skerry', at: [-470, 440], berth: [-470, 436, 0] },
];

export type MarkKind = 'far' | 'near';

/** one of the captain's five marks. `height` is how far above the ground (or the sea bed) at `at` a far mark's board stands */
export interface Mark {
  id: string;
  kind: MarkKind;
  at: V2;
  height: number;
  /** a far mark's board: how big it is (m), and where it is meant to be seen from (it faces there) */
  board?: { size: number; seenFrom: V2 };
  /** what the bag says while the mark has not been seen */
  hint: string;
  /** one word for the mark: the captain's letter spells these in signs on Hard */
  name: string;
  /** where it is, as Easy's letter says it */
  place: string;
  /** the mark's own picture: five rows of five cells, `#` lit */
  picture: string[];
}

const STACK = ISLETS[1].c as V2, PALM_ISLET = ISLETS[0].c as V2;

export const MARKS: Mark[] = [
  { id: 'stackMark', kind: 'far', at: STACK, height: 39.5, board: { size: 4, seenFrom: LIGHTHOUSE.p as V2 }, hint: 'On top of a tall rock out in the sea, west of the lighthouse. Sail close on your raft and look up.', name: 'rock', place: 'the tall rock', picture: ['..#..', '.###.', '..#..', '#.#.#', '.###.'] },
  { id: 'isletMark', kind: 'far', at: PALM_ISLET, height: 4, board: { size: 2.5, seenFrom: [596, 34] }, hint: 'On the little island with the palm trees, east of the beach where you woke up.', name: 'palm', place: 'the palm island', picture: ['.....', '.##.#', '####.', '.##.#', '.....'] },
  { id: 'towerMark', kind: 'far', at: LIGHTHOUSE.p as V2, height: 0, hint: 'Near the top of the lighthouse, under the lamp.', name: 'lamp', place: 'the lighthouse', picture: ['..#..', '..#..', '#####', '.#.#.', '#...#'] },
  { id: 'jettyMark', kind: 'near', at: [-452, 386], height: 0, hint: 'At the very end of the long jetty in the village.', name: 'jetty', place: 'the jetty', picture: ['..#..', '..##.', '..#..', '#####', '.###.'] },
  { id: 'houseMark', kind: 'near', at: [LIGHTHOUSE.p[0] - 6.2, LIGHTHOUSE.p[1] + 7.4], height: 0, hint: "On the wall of the keeper's house, beside the lighthouse.", name: 'house', place: "the keeper's house", picture: ['#...#', '##.##', '.###.', '..#..', '.....'] },
];

/**
 * The order the captain's chest wants the five marks' pictures in, as indices into MARKS. It changes with the hunt,
 * and is never the order the marks are listed in (the lock's buttons are in that order).
 */
export function markOrder(seed: number): number[] {
  const rand = rng((seed ^ 0x51ed270b) >>> 0);
  for (;;) {
    const order = MARKS.map((_, index) => index);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    if (order.some((mark, index) => mark !== index)) return order;
  }
}

/** how near its place (m) a step that needs the raft wants the raft berthed: the skerry's berth is 16 m from the shelter */
export const BERTH_NEAR = 30;

/** the captain's chest, on the palm islet, and what is in it */
export const CHEST: { at: V2; gives: string[] } = { at: [816, -44], gives: ['sail'] };

/** metres a second */
export const RAFT_SPEED = { plain: 6, sail: 9 };

/** the raft's size: a circle of this radius is kept on open water */
export const RAFT_RADIUS = 1.3;

/** the camera's field of view through the spyglass, degrees */
export const SCOPE_FOV = 12;

/** the torch shows things from this much night (0 day, 1 night) */
export const NIGHT_FOR_TORCH = 0.5;
/**
 * The light the torch gives. `shown` is how bright it looks on screen a metre from the flame, whatever the camera's
 * exposure (the night's exposure is many times the day's, and more again under the trees); `range` is where it has
 * faded to nothing, in metres; `lift` is how far above the flame the light sits, clear of the hand that holds it.
 * It comes up with the night between `fade`'s two values of the sky's night level, as the village lamps do.
 */
export const TORCH_LIGHT = { shown: 8, range: 16, lift: 0.3, fade: [0.25, 0.8] as [number, number] };

/** half the width of the square of sea the raft may sail */
export const SEA_LIMIT = 1000;

/** deep enough to float the raft: the bed this far below the surface */
export const RAFT_DRAUGHT = 0.6;

/** the raft may float here: open sea (not the river or the pool), deep enough, inside the world */
export function isSea(bedHeight: number, waterLevel: number, x: number, z: number) {
  return waterLevel === 0 && bedHeight <= -RAFT_DRAUGHT && Math.abs(x) <= SEA_LIMIT && Math.abs(z) <= SEA_LIMIT;
}
