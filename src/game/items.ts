/**
 * The things hidden on the island. Pure data: add an entry and it is hidden, findable, holdable and listed in the
 * journal. Each hunt picks one of an item's `spots` (shuffled by the save's seed), so a second hunt, or a cousin's
 * hunt, is not the same walk.
 *
 * `model` is optional: without it the item is drawn by its placeholder builder (placeholders.ts). Point it at a GLB
 * under public/ to swap in a real model; the grip then needs adjusting (see Game.grip in the console).
 */

export interface HideSpot {
  /** world x, z in metres (see world/layout.ts for the map) */
  at: [number, number];
  /** what the journal says while the item is still hidden here */
  clue: string;
  /** float on the water surface here instead of standing on the ground */
  float?: boolean;
}

export interface Grip {
  /** offset from the hand bone, metres, in the bone's axes (x runs along the hand toward the fingers) */
  pos: [number, number, number];
  /** euler rotation (radians) taking the item's own axes (handle along +y) into the hand's */
  rot: [number, number, number];
}

export interface ItemDef {
  id: string;
  name: string;
  /** one line for the journal once it is found */
  blurb: string;
  /** a GLB to use instead of the placeholder, relative to the site root */
  model?: string;
  /** scale applied to `model` */
  modelScale?: number;
  grip: Grip;
  spots: HideSpot[];
}

const HELD: Grip = { pos: [0.09, -0.02, 0], rot: [Math.PI / 2, 0, 0] };

export const ITEMS: ItemDef[] = [
  {
    id: 'slingshot',
    name: 'Slingshot',
    blurb: 'A forked stick and a stretchy band. Good for coconuts.',
    grip: HELD,
    spots: [
      { at: [604, 24], clue: 'Right where you woke up, down by the waves.' },
      { at: [590, -80], clue: 'Where the trail leaves the beach, near the river mouth.' },
      { at: [560, 70], clue: 'On the soft sand at the south end of the beach.' },
    ],
  },
  {
    id: 'sword',
    name: 'Wooden Sword',
    blurb: 'Carved from driftwood. Swish!',
    grip: HELD,
    spots: [
      { at: [400, -76], clue: 'On the jungle trail, beside the river.' },
      { at: [335, -60], clue: 'Deep in the jungle, where the trail hugs the water.' },
      { at: [365, 18], clue: 'In the middle of the jungle, under the tall trees.' },
    ],
  },
  {
    id: 'trident',
    name: 'Golden Trident',
    blurb: 'Three shiny prongs. It likes the water.',
    grip: HELD,
    spots: [
      { at: [165, -49], clue: 'Floating in the pool under the waterfall. You will have to swim!', float: true },
      { at: [190, -32], clue: 'On the bank of the waterfall pool.' },
      { at: [270, -44], clue: 'Beside the river, on the way to the waterfall.' },
    ],
  },
  {
    id: 'boomerang',
    name: 'Boomerang',
    blurb: 'Throw it and it comes back. Mostly.',
    grip: HELD,
    spots: [
      { at: [112, -46], clue: 'At the very top of the waterfall.' },
      { at: [60, -82], clue: 'Up on the high ground, follow the river past the falls.' },
      { at: [0, -112], clue: 'Far along the high trail that heads for the mountain.' },
    ],
  },
  {
    id: 'bow',
    name: 'Bow',
    blurb: 'Bendy wood and a tight string.',
    grip: HELD,
    spots: [
      { at: [-440, 262], clue: 'At the back of the fishing village, where the hill trail starts.' },
      { at: [-400, 290], clue: 'At the edge of the fishing village, on the shore trail.' },
      { at: [-286, -306], clue: 'All the way up at the foot of the lighthouse.' },
    ],
  },
];
