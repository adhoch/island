/**
 * The Keeper's Log: the story that runs under the hunt. Pure data and arithmetic (no three, no DOM, no storage), so
 * scripts/check-mystery.ts can play it through without a browser.
 *
 * A lighthouse keeper kept finding gifts and never saw who left them. The keeper marked a trail with carved stones
 * and compass bearings, tore the map in two, wrote the last entry in a cipher, and learned to stop the lamp on the
 * hiding place of the giver: an old sea captain living alone on a rock off the village. The player follows the
 * keeper's steps, strictly in order. Nothing here can be failed.
 */
import { ISLETS, LIGHTHOUSE } from '../world/layout';
import type { Difficulty } from './Save';

// ---- bearings: the one place that turns map positions into compass directions
//
// North is -z everywhere. A bearing is degrees clockwise from north, 0..360: the same angle as the player's heading
// and the camera's yaw (forward = (sin a, 0, -cos a)).

export type V2 = [number, number];

export function normalizeDegrees(degrees: number) {
  return ((degrees % 360) + 360) % 360;
}

/** the compass bearing of `to` as seen from `from` */
export function bearing(from: V2, to: V2) {
  return normalizeDegrees((Math.atan2(to[0] - from[0], -(to[1] - from[1])) * 180) / Math.PI);
}

/** a heading in radians (player heading, camera yaw: unwrapped) as a compass bearing */
export function headingToBearing(radians: number) {
  return normalizeDegrees((radians * 180) / Math.PI);
}

/** the smallest turn from bearing `a` to bearing `b`, -180..180 */
export function bearingDifference(a: number, b: number) {
  return normalizeDegrees(b - a + 180) - 180;
}

export const POINTS_16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const POINT_WORDS: Record<string, string> = { N: 'north', E: 'east', S: 'south', W: 'west' };

/** the index of the nearest compass point when the circle is cut into `points` (8 or 16) */
export function compassPoint(degrees: number, points: 8 | 16) {
  return Math.round(normalizeDegrees(degrees) / (360 / points)) % points;
}

/** the bearing of dial position `index` on a dial of `points` positions */
export function pointBearing(index: number, points: 8 | 16) {
  return (index * 360) / points;
}

/** "SSW" as "south-south-west" */
export function pointName(index: number, points: 8 | 16) {
  return [...POINTS_16[(index * 16) / points]].map((letter) => POINT_WORDS[letter]).join('-');
}

/**
 * The lighthouse beam is a cone along its own +x axis, turned about y by `angle` radians, so it points along
 * (cos angle, -sin angle) on the map. This is the angle that lays the beam on a compass bearing.
 */
export function bearingToBeamAngle(degrees: number) {
  return Math.PI / 2 - (degrees * Math.PI) / 180;
}

export function distance(from: V2, to: V2) {
  return Math.hypot(to[0] - from[0], to[1] - from[1]);
}

/** a pace is about 0.75 m; counts are rounded to the ten, as a keeper pacing them out would */
export function paces(from: V2, to: V2) {
  return Math.max(10, Math.round(distance(from, to) / 0.75 / 10) * 10);
}

// ---- places

export interface Place {
  /** the name the journal and the checks use */
  name: string;
  at: V2;
  /** floats on the water here */
  float?: boolean;
  /** up in the lighthouse watch room: Landmarks.ts sets the exact position against the wall */
  watchRoom?: boolean;
}

/** the low rock off the village jetty where the captain lived */
const SKERRY = ISLETS[4].c as V2;

export const PLACES = {
  bottle: { name: 'the spawn beach', at: [600, 30] },
  stone1: { name: 'the jungle trail', at: [584, -92] },
  tornLeft: { name: 'the jungle trail', at: [300, -52] },
  tin: { name: 'the waterfall pool', at: [160, -56], float: true },
  stone2: { name: 'the top of the falls', at: [118, -38] },
  chest: { name: 'the village', at: [-453, 327] },
  signalStand: { name: 'the north cliffs', at: [-62, -574] },
  logStand: { name: 'the lighthouse', at: LIGHTHOUSE.p as V2, watchRoom: true },
  dial: { name: 'the lighthouse', at: LIGHTHOUSE.p as V2, watchRoom: true },
  shelter: { name: 'the skerry', at: SKERRY },
} satisfies Record<string, Place>;

export type PlaceId = keyof typeof PLACES;

/** benches where the player can rest until nightfall or sunrise */
export const RESTS: { id: string; at: V2 }[] = [
  { id: 'villageBench', at: [-468, 337] },
  { id: 'keeperBench', at: [-294, -290] },
];

/** the hours a rest moves the clock to */
export const REST_UNTIL = { night: 20.5, morning: 6.5 };

/** where the lamp must point: from the lighthouse to the skerry */
export const SKERRY_BEARING = bearing(LIGHTHOUSE.p as V2, SKERRY);

// ---- the cipher

/**
 * One sign per letter, A to Z: a line through the numbered points of a 3 x 3 grid (0 top left, 8 bottom right). No
 * two are the same shape moved sideways or up, since a sign is read on its own, with no grid drawn round it.
 */
export const SIGNS = [
  '0268', '0628', '2068', '0482', '2460', '13751', '02460', '6048', '0372', '1768', '3158', '0517', '2735',
  '06284', '1408', '3426', '0417', '2437', '6157', '8153', '8756', '4317', '7143', '0158', '2136', '67852',
];

/** a sign as an SVG path on a 24 x 24 box */
export function signPath(sign: string) {
  return [...sign].map((digit, i) => `${i ? 'L' : 'M'}${4 + (Number(digit) % 3) * 8} ${4 + Math.floor(Number(digit) / 3) * 8}`).join(' ');
}

/** letters to sign numbers (0..25); anything else (a space) is -1 */
export function encode(text: string) {
  return [...text.toUpperCase()].map((letter) => (letter >= 'A' && letter <= 'Z' ? letter.charCodeAt(0) - 65 : -1));
}

/** sign numbers back to letters, using only the signs in `key` (a missing sign reads as "?") */
export function decode(signs: number[], key: number[]) {
  return signs.map((sign) => (sign < 0 ? ' ' : key.includes(sign) ? String.fromCharCode(65 + sign) : '?')).join('');
}

/** which signs each half of the key explains */
export const KEY_HALVES = { keyA: SIGNS.map((_, i) => i).slice(0, 13), keyB: SIGNS.map((_, i) => i).slice(13) };

/** what the dial offers on each difficulty, and which position is right */
export const DIAL = {
  easy: { points: 8 as const, answer: compassPoint(SKERRY_BEARING, 8) },
  hard: { points: 16 as const, answer: compassPoint(SKERRY_BEARING, 16) },
};

/** the keeper's last entry: on Hard, the compass point in signs; on Easy, the one sign to match on the dial */
export const NOTE = {
  hard: encode(pointName(DIAL.hard.answer, 16).replace(/-/g, ' ')),
  easy: DIAL.easy.answer,
};

// ---- the steps

export type StepKind = 'pickup' | 'read' | 'open' | 'sight' | 'combine' | 'dial';

export interface StoryStep {
  id: string;
  kind: StepKind;
  /** where it happens; a combine step happens in the bag */
  place: PlaceId | null;
  /** what the prompt says: "<key> <prompt>" */
  prompt: string;
  /** things put in the bag when the step is done */
  gives: string[];
  /** the log entry the step adds */
  title: string;
  easy: string;
  hard: string;
}

/** how far off the bearing a sighting may be, in degrees */
export const SIGHT_TOLERANCE: Record<Difficulty, number> = { easy: 25, hard: 12 };

/** the bearing the sighting step asks for: from the second marker stone to the lighthouse */
export const SIGHT_BEARING = bearing(PLACES.stone2.at, LIGHTHOUSE.p as V2);

export const STEPS: StoryStep[] = [
  {
    id: 'bottle', kind: 'pickup', place: 'bottle', prompt: 'Pick up the bottle', gives: [],
    title: 'A bottle on the sand',
    easy: "This old page says somebody left presents for the lighthouse keeper, so go and find the keeper's marker stone.",
    hard: 'Day 1 of this log. I keep the light on the mountain. Things appear for me on this island: a slingshot on the sand, a sword beside the trail. I never see who leaves them, and I mean to find out. I have set a marker stone where the trail leaves the beach. From where this bottle lay, {lead}.',
  },
  {
    id: 'stone1', kind: 'read', place: 'stone1', prompt: 'Read the marker stone', gives: ['keyA'],
    title: 'The first marker stone',
    easy: 'You copied the secret signs carved on the stone, and now the trail leads to a torn page.',
    hard: 'Carved under the moss: thirteen signs, each beside a letter. I copied them all. Below them the keeper scratched: "I tore my map in two, so nobody finds my friend before I do. The first half lies on the jungle trail. From this stone, {lead}."',
  },
  {
    id: 'tornLeft', kind: 'pickup', place: 'tornLeft', prompt: 'Pick up the torn page', gives: ['tornLeft'],
    title: 'Half a map',
    easy: 'It is half of a map, and the other half is in a tin that floats under the waterfall.',
    hard: 'Half of a map, torn down the middle. On the back: "The other half is sealed in a tin. I let it float where the river falls into its pool. From here, {lead}. You will have to swim."',
  },
  {
    id: 'tin', kind: 'pickup', place: 'tin', prompt: 'Open the floating tin', gives: ['tornRight'],
    title: 'The floating tin',
    easy: 'You have both halves now, so open your bag, tap them both, and put them together.',
    hard: 'The second half, dry inside its tin. The two pieces say nothing apart. (Open the bag, choose both halves, and combine them.)',
  },
  {
    id: 'map', kind: 'combine', place: null, prompt: '', gives: [],
    title: "The keeper's map",
    easy: 'The map shows a stone at the top of the waterfall, where you must stand and look toward the lighthouse.',
    hard: 'The whole map at last. A second marker stone is drawn at the top of the falls. From the pool, {lead}, up the trail. Beside it the keeper wrote: "Stand at my stone and face the light on the mountain, bearing {sight} degrees. Look, and you will see what I saw."',
  },
  {
    id: 'sight', kind: 'sight', place: 'stone2', prompt: 'Look toward the lighthouse', gives: [],
    title: 'Smoke beyond the hills',
    easy: 'Far away you can see smoke from the fishing village, so go and look in the big open house there.',
    hard: 'Facing the lighthouse from the stone, I saw it: a thread of smoke rising beyond the hills, where the map shows a fishing village. The keeper wrote: "They keep my sea chest in the open house by the fire. From this stone the village lies {lead}, as the gull flies."',
  },
  {
    id: 'chest', kind: 'open', place: 'chest', prompt: 'Open the sea chest', gives: ['keyB', 'ring'],
    title: 'The sea chest',
    easy: 'The chest held more secret signs and a brass ring that needs a lens from the north cliffs.',
    hard: 'The chest held the rest of the signs, N to Z, and a brass ring with an empty groove. A note lay under them: "The ring is half of my signal lens. The glass I left on the signal stand, on the cliffs of the north coast. From the village, {lead}. Join the two halves of the key as well. You will need to read."',
  },
  {
    id: 'lens', kind: 'pickup', place: 'signalStand', prompt: 'Take the glass lens', gives: ['lens'],
    title: 'The signal stand',
    easy: "Put this glass lens in the brass ring, then climb the lighthouse and read the keeper's book.",
    hard: 'The glass, still clear after all these years. Ring and glass together make the signal lens. The last entry of this log waits in the watch room at the top of the lighthouse stair. From the cliffs, {lead}.',
  },
  {
    id: 'note', kind: 'read', place: 'logStand', prompt: "Read the keeper's book", gives: ['note'],
    title: 'The last entry',
    easy: 'The last page is one secret sign: fit the lens to the dial, wait for night, and tap the same sign.',
    hard: 'The last entry is written in signs alone. With the whole key it can be read: it names a point of the compass. Under it, in plain letters: "Fit the signal lens to the dial. After dark, set the dial to the point I name. The light will stop, and show you where my friend lives."',
  },
  {
    id: 'lamp', kind: 'dial', place: 'dial', prompt: 'Use the lamp dial', gives: [],
    title: 'The light stands still',
    easy: 'The light stopped on a little rock island in the sea past the village jetty, so swim out to it!',
    hard: 'The lamp stopped turning. One arm of the light lies on a low rock out in the sea, beyond the village jetty. (The other arm points the opposite way, at empty water.) That rock is where the keeper\'s friend lived. From the lighthouse, {lead}, and then a swim from the end of the long jetty.',
  },
  {
    id: 'shelter', kind: 'open', place: 'shelter', prompt: "Open the captain's locker", gives: ['cutlass', 'spyglass'],
    title: "The captain's letter",
    easy: 'This was the home of an old sea captain, who left all the presents and two more just for you.',
    hard: 'A driftwood shelter, swept clean. In the locker, a letter: "I was captain of a ship the sea took. This island took me in. I am old and want no thanks, so I left my gifts where the keeper would find them, and watched through my spyglass to see them found. The keeper learned my secret and kept it. Now you have learned it too. The cutlass and the glass are yours. Look after the island."',
  },
];

/** the place a step's entry sends the player to next: the next step that has a place */
function nextPlace(index: number): PlaceId | null {
  for (let i = index + 1; i < STEPS.length; i++) if (STEPS[i].place) return STEPS[i].place;
  return null;
}

/** the place the player is at when a step's entry is written (a combine step is read where the last thing was found) */
function entryPlace(index: number): PlaceId | null {
  for (let i = index; i >= 0; i--) if (STEPS[i].place) return STEPS[i].place;
  return null;
}

export interface PictureClue {
  /** where to go */
  to: string;
  /** which way, as a compass bearing, and how far */
  bearing: number;
  paces: number;
}

/** Easy's picture clue for the entry of step `index`: an arrow on a compass, a pace count, a place name */
export function pictureClue(index: number): PictureClue | null {
  const from = entryPlace(index), to = nextPlace(index);
  // (no arrow from a place to itself: the book and the dial share the watch room)
  if (!from || !to || distance(PLACES[from].at, PLACES[to].at) < 1) return null;
  return { to: PLACES[to].name, bearing: bearing(PLACES[from].at, PLACES[to].at), paces: paces(PLACES[from].at, PLACES[to].at) };
}

/** the text of the entry step `index` adds to the log */
export function entryText(index: number, difficulty: Difficulty) {
  const step = STEPS[index];
  if (difficulty === 'easy') return step.easy;
  const clue = pictureClue(index);
  const lead = clue ? `walk about ${clue.paces} paces ${pointName(compassPoint(clue.bearing, 16), 16)}` : '';
  return step.hard.replace('{lead}', lead).replace('{sight}', String(Math.round(SIGHT_BEARING)));
}

/** what the game says when something is not ready yet. None of these is a failure: the same move is open again at once */
export const MESSAGES = {
  noFit: 'Those two do not fit together. Try another pair.',
  sightTurn: 'Nothing that way. Turn until you face the lighthouse.',
  needLens: 'The dial has an empty ring-shaped slot. Something is missing.',
  needKey: 'The note is all signs. Join both halves of the cipher key to read it.',
  needNight: 'The lens is in. The lamp is only lit after dark: come back at night, or rest on the bench by the keeper\'s house.',
  chooseDial: 'Set the dial.',
  wrongPoint: 'The light swings round and shows only open sea. Try another setting.',
  noRaft: 'A mooring post, for tying up a raft. You have no raft yet.',
  raftHere: 'Your raft is already here.',
  deepWater: 'The water is too deep to step off here. Sail closer to the shore.',
  chestLocked: "The lid will not move. Five small pictures are carved on it: the captain's five marks.",
  chestEmpty: 'The chest is empty now.',
  findNothing: 'Nothing left to find. You found it all!',
  findInBag: 'Nothing to point at just now. Open your bag: two of your things may fit together.',
};

export type MessageId = keyof typeof MESSAGES;
