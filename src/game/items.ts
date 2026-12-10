/**
 * The things hidden on the island, the things made or given along the way, and the rules for combining them. Pure
 * data: add an entry to ITEMS and it is hidden, findable and listed in the journal. Each hunt picks one of an item's
 * `spots` (shuffled by the save's seed), so a second hunt, or a cousin's hunt, is not the same walk.
 *
 * `model` is optional: without it the item is drawn by its placeholder builder (placeholders.ts). Point it at a GLB
 * under public/ to swap in a real model; the grip then needs adjusting (see Game.grip in the console).
 */

import { rng, type SaveData } from './Save';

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

/** weapons and tools can be held; parts are only for combining; story things belong to the keeper's log */
export type ThingKind = 'weapon' | 'tool' | 'part' | 'story';

export interface Thing {
  id: string;
  name: string;
  /** one line for the journal once the player has it */
  blurb: string;
  /** what it is; a thing without a kind is a weapon */
  kind?: ThingKind;
  /** a GLB to use instead of the placeholder, relative to the site root */
  model?: string;
  /** scale applied to `model` */
  modelScale?: number;
  grip: Grip;
}

/** a thing hidden somewhere on the island */
export interface ItemDef extends Thing {
  spots: HideSpot[];
}

/** two things the player has, used up to make one new thing */
export interface Recipe {
  inputs: [string, string];
  output: string;
}

const HELD: Grip = { pos: [0.09, -0.02, 0], rot: [Math.PI / 2, 0, 0] };

/**
 * The first ORIGINAL_ITEMS entries are the first hunt's weapons. Their order and their spots must not change: a
 * save's seed picks their spots in this order (see pickSpots), so a hunt in progress keeps its hiding places.
 */
export const ORIGINAL_ITEMS = 5;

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
  {
    id: 'spear',
    name: 'Spear',
    blurb: 'A long pole with a sharp stone tip.',
    model: 'assets/hunt/spear.glb',
    modelScale: 0.85,
    grip: HELD,
    spots: [
      { at: [-120, -150], clue: 'On the high trail, far past the top of the waterfall.' },
      { at: [-60, -130], clue: 'Up on the plateau, where the trail heads for the mountain.' },
      { at: [-385, 30], clue: 'On the long trail between the village and the lighthouse.' },
    ],
  },
  {
    id: 'shield',
    name: 'Turtle Shield',
    blurb: 'Round and tough, like a turtle shell.',
    model: 'assets/hunt/shield.glb',
    grip: HELD,
    spots: [
      { at: [240, 398], clue: 'On the south shore trail, a long walk from anywhere.' },
      { at: [360, 392], clue: 'On the south shore, not far from the end of the beach.' },
      { at: [0, 432], clue: 'Halfway along the south shore trail.' },
    ],
  },
  {
    id: 'stick',
    name: 'Long Stick',
    blurb: 'Straight and springy. It could become something.',
    kind: 'part',
    grip: HELD,
    spots: [
      { at: [470, -86], clue: 'Beside the trail from the beach to the waterfall.' },
      { at: [540, -98], clue: 'Just into the trees, where the trail leaves the beach.' },
    ],
  },
  {
    id: 'cord',
    name: 'Fishing Cord',
    blurb: 'Strong twine from the fishing village.',
    kind: 'part',
    grip: HELD,
    spots: [
      { at: [-418, 344], clue: 'On the sand in front of the fishing village.' },
      { at: [-466, 346], clue: 'On the village beach, near the boats.' },
    ],
  },
  {
    id: 'hook',
    name: 'Shell Hook',
    blurb: 'A hook carved from a shiny shell.',
    kind: 'part',
    grip: HELD,
    spots: [
      { at: [578, 50], clue: 'In the sand on the beach where you woke up.' },
      { at: [606, -20], clue: 'By the water on the north half of the beach.' },
    ],
  },
  {
    id: 'quiver',
    name: 'Quiver of Arrows',
    blurb: 'A bundle of arrows. Now where is a bow?',
    kind: 'part',
    model: 'assets/hunt/quiver.glb',
    modelScale: 0.55,
    grip: HELD,
    spots: [
      { at: [-330, -100], clue: 'On the trail that climbs toward the lighthouse.' },
      { at: [-262, -140], clue: 'Where two trails meet below the mountain top.' },
    ],
  },
  {
    id: 'driftwood',
    name: 'Driftwood Branch',
    blurb: 'Dry, pale wood washed up by the sea.',
    kind: 'part',
    grip: HELD,
    spots: [
      { at: [120, 420], clue: 'Washed up on the south shore.' },
      { at: [-130, 418], clue: 'On the south shore, on the way to the village.' },
    ],
  },
  {
    id: 'rag',
    name: 'Oily Rag',
    blurb: 'It smells of lamp oil.',
    kind: 'part',
    grip: HELD,
    spots: [
      { at: [-452, 362], clue: 'Out on the long jetty at the fishing village.' },
      { at: [-447, 286], clue: 'Between the huts of the fishing village.' },
    ],
  },
  {
    id: 'logs',
    name: 'Driftwood Logs',
    blurb: 'Three fat logs that float. They need tying together.',
    kind: 'part',
    grip: HELD,
    spots: [
      { at: [604, 70], clue: 'At the south end of the beach where you woke up.' },
      { at: [620, -60], clue: 'At the north end of the beach where you woke up.' },
      { at: [-500, 362], clue: 'On the sand at the far side of the fishing village.' },
    ],
  },
  {
    id: 'rope',
    name: 'Coil of Rope',
    blurb: 'Thick rope from a fishing boat. Strong enough to tie logs.',
    kind: 'part',
    grip: HELD,
    spots: [
      { at: [-432, 350], clue: 'On the village beach, where the boats are pulled up.' },
      { at: [-440, 310], clue: 'Behind the big house in the fishing village.' },
      { at: [-396, 360], clue: 'Down by the water, east of the fishing village.' },
    ],
  },
  {
    id: 'plank',
    name: 'Flat Plank',
    blurb: 'A short, flat board. It would push water well.',
    kind: 'part',
    grip: HELD,
    spots: [
      { at: [-478, 356], clue: 'On the village beach, past the fire.' },
      { at: [596, 10], clue: 'On the beach where you woke up, near the trees.' },
      { at: [350, 30], clue: 'In the jungle, beside the trail.' },
    ],
  },
  {
    id: 'handle',
    name: 'Long Handle',
    blurb: 'A smooth pole as tall as you. It needs a blade.',
    kind: 'part',
    grip: HELD,
    spots: [
      { at: [372, 5], clue: 'In the jungle, a little way off the trail.' },
      { at: [196, -20], clue: 'On the bank of the waterfall pool.' },
      { at: [-400, 330], clue: 'At the edge of the fishing village.' },
    ],
  },
  // what the captain's crew left behind, one in each quarter of the island (thread.ts tells whose each was)
  {
    id: 'cookSpoon',
    name: "Cook's Spoon",
    blurb: 'A long wooden spoon with a name cut into the handle.',
    kind: 'story',
    grip: HELD,
    spots: [
      { at: [222, -32], clue: 'On the trail, just before the waterfall pool.' },
      { at: [146, -14], clue: 'On the path that climbs beside the falls.' },
    ],
  },
  {
    id: 'lookoutCap',
    name: "Lookout's Cap",
    blurb: 'A grey wool cap with a name sewn inside.',
    kind: 'story',
    grip: HELD,
    spots: [
      { at: [-175, -150], clue: 'Where the plateau trail ends, high on the hill.' },
      { at: [-372, -222], clue: 'On a bend of the path up to the lighthouse.' },
      { at: [-360, -50], clue: 'On the long trail north of the village, deep in the jungle.' },
    ],
  },
  {
    id: 'carpenterMallet',
    name: "Carpenter's Mallet",
    blurb: 'A heavy wooden mallet with a name burned into its head.',
    kind: 'story',
    grip: HELD,
    spots: [
      { at: [-426, 156], clue: 'On the trail that leaves the village for the lighthouse.' },
      { at: [-410, 110], clue: 'In the jungle north of the village, on the trail.' },
      { at: [-240, 388], clue: 'On the south shore, east of the village.' },
    ],
  },
  {
    id: 'boyCup',
    name: 'Tin Cup',
    blurb: 'A dented tin cup with a name scratched on the bottom.',
    kind: 'story',
    grip: HELD,
    spots: [
      { at: [173, 36], clue: 'At the foot of the cliff, south of the waterfall pool.' },
      { at: [188, 16], clue: 'On the path south of the waterfall pool.' },
      { at: [450, 400], clue: 'At the far east end of the south shore trail.' },
    ],
  },
  // what the keeper left on a last walk from the lighthouse down to the west beach, in that order (keeper.ts)
  {
    id: 'keeperLantern',
    name: "Keeper's Lantern",
    blurb: 'A cold lantern with a page of a tide book folded inside.',
    kind: 'story',
    grip: HELD,
    spots: [
      { at: [-296, -120], clue: 'Beside the trail, a little way down from the lighthouse.' },
      { at: [-247, -159], clue: 'On the trail under the mountain top, where it starts to climb.' },
    ],
  },
  {
    id: 'keeperStick',
    name: "Keeper's Walking Stick",
    blurb: 'A walking stick, worn smooth, with a page of a tide book tied round it.',
    kind: 'story',
    grip: HELD,
    spots: [
      { at: [-398, 70], clue: 'In the jungle north of the village, just off the trail.' },
      { at: [-430, 100], clue: 'West of the trail, where the jungle opens out.' },
    ],
  },
  {
    id: 'keeperBoots',
    name: "Keeper's Boots",
    blurb: 'Boots stood side by side, with a page of a tide book rolled up in the left boot.',
    kind: 'story',
    grip: HELD,
    spots: [
      { at: [-735, 165], clue: 'On the grass above the west beach.' },
      { at: [-742, 188], clue: 'Above the sand on the far west shore.' },
    ],
  },
  {
    id: 'whistle',
    name: 'Bone Whistle',
    blurb: 'A small whistle made of bone, with four holes. Words are scratched along its side.',
    kind: 'story',
    grip: HELD,
    spots: [
      { at: [158, -483], clue: 'On the sand of the little cove in the north, near the water.' },
      { at: [618, -74], clue: 'On the sand of the long beach in the east, near the water.' },
      { at: [-357, 375], clue: 'On the sand of the wide bay in the south-west, near the water.' },
    ],
  },
];

/** things with no hiding place: made by combining, or given by the keeper's log (see story.ts) */
export const MADE: Thing[] = [
  { id: 'pole', name: 'Fishing Pole', blurb: 'A stick with a line. It still needs a hook.', kind: 'part', grip: HELD },
  { id: 'rod', name: 'Fishing Rod', blurb: 'Stick, cord and hook. Ready for the jetty.', kind: 'tool', model: 'assets/hunt/rod.glb', grip: HELD },
  { id: 'bowArrows', name: 'Bow and Arrows', blurb: 'The bow, and something to shoot.', kind: 'weapon', grip: HELD },
  { id: 'torch', name: 'Torch', blurb: 'Driftwood wrapped in an oily rag. Hold it at night: it lights the ground, and shows marks the day hides.', kind: 'tool', grip: HELD },
  { id: 'tornLeft', name: 'Torn Page (left half)', blurb: 'Half of a drawing. The tear runs down the right side.', kind: 'story', grip: HELD },
  { id: 'tornRight', name: 'Torn Page (right half)', blurb: 'Half of a drawing. The tear runs down the left side.', kind: 'story', grip: HELD },
  { id: 'map', name: "Keeper's Map", blurb: 'Both halves together: the whole island, with the keeper\'s marks.', kind: 'story', grip: HELD },
  { id: 'keyA', name: 'Cipher Key (first half)', blurb: 'Signs for the letters A to M, copied from a marker stone.', kind: 'story', grip: HELD },
  { id: 'keyB', name: 'Cipher Key (second half)', blurb: 'Signs for the letters N to Z, from the sea chest.', kind: 'story', grip: HELD },
  { id: 'cipherKey', name: 'Cipher Key', blurb: 'Every sign and its letter. Now the secret note can be read.', kind: 'story', grip: HELD },
  { id: 'ring', name: 'Brass Ring', blurb: 'A heavy ring with a groove. Something round fits inside.', kind: 'story', grip: HELD },
  { id: 'lens', name: 'Glass Lens', blurb: 'Thick, clear glass that bends the light.', kind: 'story', grip: HELD },
  { id: 'signalLens', name: 'Signal Lens', blurb: 'The lens in its ring. It fits the lighthouse dial.', kind: 'story', grip: HELD },
  { id: 'note', name: 'Secret Note', blurb: "The keeper's last entry, written in signs.", kind: 'story', grip: HELD },
  { id: 'cutlass', name: "Captain's Cutlass", blurb: 'A curved sea sword, a present from the captain.', kind: 'weapon', model: 'assets/hunt/cutlass.glb', grip: HELD },
  { id: 'spyglass', name: 'Spyglass', blurb: 'Hold it and look through it: far things come close. Some marks can only be seen this way.', kind: 'tool', model: 'assets/hunt/spyglass.glb', grip: HELD },
  { id: 'hull', name: 'Raft Hull', blurb: 'Logs tied side by side. It floats, but there is nothing to steer it with.', kind: 'part', grip: HELD },
  { id: 'paddle', name: 'Paddle', blurb: 'A plank on a long handle, for pushing a raft along.', kind: 'part', grip: HELD },
  { id: 'raft', name: 'Raft', blurb: 'Your own raft. It waits in the water by the nearest mooring post.', kind: 'part', grip: HELD },
  { id: 'sail', name: 'Sail', blurb: "The captain's old sail. With it up, the raft goes much faster.", kind: 'part', grip: HELD },
  { id: 'confession', name: "Captain's Confession", blurb: "What the ship's bell was keeping: the captain's own words.", kind: 'story', grip: HELD },
  { id: 'tideTable', name: "Keeper's Tide Table", blurb: "The line of the tide table chalked on the keeper's slate.", kind: 'story', grip: HELD },
  { id: 'keeperNote', name: "Keeper's Last Note", blurb: "What the tin box on the tide post was keeping: the keeper's own words.", kind: 'story', grip: HELD },
  { id: 'sealAnswer', name: 'The Seal on the Sand', blurb: 'What came to the whistle, and what she wants.', kind: 'story', grip: HELD },
  { id: 'sealCoat', name: 'Seal Coat', blurb: 'The coat of soft grey fur the captain took, found in the sea cave.', kind: 'story', grip: HELD },
  { id: 'coatKept', name: 'The Coat Kept', blurb: 'You chose to keep the seal coat for now.', kind: 'story', grip: HELD },
  { id: 'coatGiven', name: 'The Coat Given Back', blurb: 'You gave the seal coat back, and the seal went home.', kind: 'story', grip: HELD },
];

export const RECIPES: Recipe[] = [
  { inputs: ['tornLeft', 'tornRight'], output: 'map' },
  { inputs: ['keyA', 'keyB'], output: 'cipherKey' },
  { inputs: ['ring', 'lens'], output: 'signalLens' },
  { inputs: ['stick', 'cord'], output: 'pole' },
  { inputs: ['pole', 'hook'], output: 'rod' },
  { inputs: ['bow', 'quiver'], output: 'bowArrows' },
  { inputs: ['driftwood', 'rag'], output: 'torch' },
  { inputs: ['logs', 'rope'], output: 'hull' },
  { inputs: ['plank', 'handle'], output: 'paddle' },
  { inputs: ['hull', 'paddle'], output: 'raft' },
];

const THINGS = new Map<string, Thing>([...ITEMS, ...MADE].map((t) => [t.id, t]));

export function thing(id: string): Thing | undefined {
  return THINGS.get(id);
}

export function kindOf(t: Thing): ThingKind {
  return t.kind ?? 'weapon';
}

/** weapons and tools go in the hand */
export function holdable(t: Thing) {
  return kindOf(t) === 'weapon' || kindOf(t) === 'tool';
}

/** the weapons hidden on the island: what "Found X of N" counts */
export const HIDDEN_WEAPONS = ITEMS.filter((i) => kindOf(i) === 'weapon');

/** what the player has now: everything found or made, less what combining used up */
export function has(save: Pick<SaveData, 'found' | 'made' | 'used'>): string[] {
  return [...save.found, ...save.made].filter((id) => !save.used.includes(id));
}

/**
 * Where each item hides for a seed. The original items draw from the seed's own stream, in order, exactly as the
 * first hunt did; every later item draws from a second stream, so adding items never moves an original.
 */
export function pickSpots(seed: number): Map<string, HideSpot> {
  const original = rng(seed), later = rng((seed ^ 0x9e3779b9) >>> 0);
  const picked = new Map<string, HideSpot>();
  ITEMS.forEach((def, i) => {
    const rand = i < ORIGINAL_ITEMS ? original : later;
    picked.set(def.id, def.spots[Math.floor(rand() * def.spots.length)]);
  });
  return picked;
}
