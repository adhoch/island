/**
 * The Keeper's Log: the story that runs under the hunt. Pure data and arithmetic (no three, no DOM, no storage), so
 * scripts/check-mystery.ts can play it through without a browser.
 *
 * A lighthouse keeper kept finding gifts and never saw who left them. The keeper marked a trail with carved stones
 * and compass bearings, tore the map in two, wrote the last entry in a cipher, and learned to stop the lamp on the
 * hiding place of the giver: an old sea captain living alone on a rock off the village. The player follows the
 * keeper's steps, strictly in order, and needs what they find and build on the way: a rod, a torch, a raft, and two
 * codes the story gives. The captain's five marks and his chest are its last chapter. Nothing here can be failed.
 */
import { ISLETS, LIGHTHOUSE } from '../world/layout';
import { rng, type Difficulty } from './Save';
import { CHEST, MARKS, markOrder } from './voyage';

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
  captainChest: { name: 'the palm island', at: CHEST.at },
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

/** `marks`: done by seeing all five of the captain's marks, wherever they are */
export type StepKind = 'pickup' | 'read' | 'open' | 'sight' | 'combine' | 'dial' | 'marks';

/** a thing a step cannot be done without: in the bag, in the hand, or (the raft) tied up near the step's place */
export interface StepNeed {
  thing: 'rod' | 'torch' | 'raft';
  how: 'owned' | 'held' | 'berthed';
}

/** what a locked step's code is made of: signs from the first stone, or the captain's marks */
export type LockKind = 'signs' | 'marks';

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
  needs?: StepNeed;
  lock?: LockKind;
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
    easy: "You copied the secret signs carved on the stone, and the three drawn here will open the keeper's sea chest when you find it, so now follow the trail to a torn page.",
    hard: 'Carved under the moss: thirteen signs, each beside a letter. I copied them all. Below them the keeper scratched: "My sea chest opens to a word of three letters, set in these signs. {riddle} I tore my map in two, so nobody finds my friend before I do. The first half lies on the jungle trail. From this stone, {lead}."',
  },
  {
    id: 'tornLeft', kind: 'pickup', place: 'tornLeft', prompt: 'Pick up the torn page', gives: ['tornLeft'],
    title: 'Half a map',
    easy: 'It is half of a map, and the other half is in a tin that floats under the waterfall, where only a fishing rod can hook it.',
    hard: 'Half of a map, torn down the middle. On the back: "The other half is sealed in a tin. I let it float where the river falls into its pool. From here, {lead}. It bobs away from a hand: swim out to the tin and hook it with a rod and line."',
  },
  {
    id: 'tin', kind: 'pickup', place: 'tin', prompt: 'Hook the floating tin', gives: ['tornRight'],
    title: 'The floating tin',
    easy: 'You have both halves now, so open your bag, tap them both, and put them together.',
    hard: 'The second half, dry inside its tin. The two pieces say nothing apart. (Open the bag, choose both halves, and combine them.)',
    needs: { thing: 'rod', how: 'owned' },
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
    lock: 'signs',
  },
  {
    id: 'lens', kind: 'pickup', place: 'signalStand', prompt: 'Take the glass lens', gives: ['lens'],
    title: 'The signal stand',
    easy: "Put this glass lens in the brass ring, then climb the lighthouse with a torch in your hand and read the keeper's book.",
    hard: 'The glass, still clear after all these years. Ring and glass together make the signal lens. The last entry of this log waits in the watch room at the top of the lighthouse stair. From the cliffs, {lead}. Take a torch: the keeper wrote that page in an ink that only shows when a flame is held to it.',
  },
  {
    id: 'note', kind: 'read', place: 'logStand', prompt: "Read the keeper's book", gives: ['note'],
    title: 'The last entry',
    easy: 'The last page is one secret sign: fit the lens to the dial, wait for night, and tap the same sign.',
    hard: 'The last entry is written in signs alone. With the whole key it can be read: it names a point of the compass. Under it, in plain letters: "Fit the signal lens to the dial. After dark, set the dial to the point I name. The light will stop, and show you where my friend lives."',
    needs: { thing: 'torch', how: 'held' },
  },
  {
    id: 'lamp', kind: 'dial', place: 'dial', prompt: 'Use the lamp dial', gives: [],
    title: 'The light stands still',
    easy: 'The light stopped on a little rock island in the sea past the village jetty, so build a raft and sail out to it!',
    hard: 'The lamp stopped turning. One arm of the light lies on a low rock out in the sea, beyond the village jetty. (The other arm points the opposite way, at empty water.) That rock is where the keeper\'s friend lived. From the lighthouse, {lead}, and then over the water past the end of the long jetty. Go by raft, and tie it up at the rock.',
  },
  {
    id: 'shelter', kind: 'open', place: 'shelter', prompt: "Open the captain's locker", gives: ['cutlass', 'spyglass'],
    title: "The captain's letter",
    easy: 'This was the home of an old sea captain, who left you his cutlass and spyglass, and whose last chest opens with the pictures of his five marks in this order: {order}.',
    hard: 'A driftwood shelter, swept clean. In the locker, a letter: "I was captain of a ship the sea took. This island took me in. I am old and want no thanks, so I left my gifts where the keeper would find them, and watched through my spyglass to see them found. The keeper learned my secret and kept it. Now you have learned it too. The cutlass and the glass are yours. One gift is left, in my chest on the little palm island. I set five marks round this island: three to find with the glass, two that only show by torchlight after dark. Each mark has a picture of its own. Find all five, then set their pictures on my chest in the order I have written here in the keeper\'s signs."',
    needs: { thing: 'raft', how: 'berthed' },
  },
  {
    id: 'marks', kind: 'marks', place: null, prompt: '', gives: [],
    title: 'All five marks',
    easy: "You have seen all five of the captain's marks, so sail to the little palm island east of your first beach and open his chest.",
    hard: 'Five marks, and a picture copied from each one into my bag. The captain\'s chest waits on the little palm island, east of the beach where I woke: a short sail from the mooring there. His letter gives the order the pictures go in.',
  },
  {
    id: 'captainChest', kind: 'open', place: 'captainChest', prompt: "Open the captain's chest", gives: CHEST.gives,
    title: "The captain's last gift",
    easy: 'Inside was a sail for your raft, and now you know every secret of the keeper and the captain!',
    hard: 'The lid lifted to the five pictures. Inside, folded dry, lay a sail, and a line in the captain\'s hand: "For whoever looks after the island next. The sea is yours now." Tied to the raft it will make her fly. That is the whole of the keeper\'s mystery, and the captain\'s.',
    lock: 'marks',
  },
];

// ---- the two codes

/**
 * The words the sea chest's lock may want, each with the riddle Hard's page gives for it. Three different letters
 * from A to M (the half of the key the first stone gives), and never in alphabetical order: the lock lays its signs
 * out alphabetically, so the answer is never simply left to right.
 */
export const CODE_WORDS: { word: string; riddle: string }[] = [
  { word: 'jam', riddle: 'I am sweet and sticky and made from fruit, and you spread me on your bread.' },
  { word: 'leg', riddle: 'You have two of me, a dog has four, and a table has four that never walk.' },
  { word: 'bed', riddle: 'I have a head and a foot but no body, and you lie on me every night.' },
  { word: 'cab', riddle: 'I am a car that takes you where you ask, if you pay the driver.' },
  { word: 'gem', riddle: 'I am a little stone that shines, cut to sparkle in a ring or a crown.' },
  { word: 'ham', riddle: 'I am pink meat from a pig, sliced thin for a sandwich.' },
  { word: 'kid', riddle: 'I am a baby goat, and I am also a word for a child like you.' },
  { word: 'ice', riddle: 'I am water that the cold has made hard, and I melt in a warm hand.' },
  { word: 'lid', riddle: 'I sit on top of a pot or a box and keep what it holds from getting out.' },
  { word: 'bag', riddle: 'You carry me, and I carry your things.' },
  { word: 'big', riddle: 'I am the opposite of small.' },
  { word: 'dig', riddle: 'It is what you do with a spade to make a hole.' },
];

/** the sea chest's code for a hunt: a word, its riddle, and the word as three signs */
export function chestCode(seed: number) {
  const entry = CODE_WORDS[Math.floor(rng((seed ^ 0x2c1b3c6d) >>> 0)() * CODE_WORDS.length)];
  return { ...entry, signs: encode(entry.word) };
}

/** what opens a lock, in order: sign numbers for the sea chest, indices into MARKS for the captain's chest */
export function lockAnswer(seed: number, lock: LockKind): number[] {
  return lock === 'signs' ? chestCode(seed).signs : markOrder(seed);
}

/**
 * The buttons a lock offers, in the order they are laid out. Signs: alphabetical; all thirteen of the first stone's
 * on Hard, the answer and three others on Easy. Marks: the five, in the order they are listed.
 */
export function lockChoices(seed: number, lock: LockKind, difficulty: Difficulty): number[] {
  if (lock === 'marks') return MARKS.map((_, index) => index);
  if (difficulty === 'hard') return [...KEY_HALVES.keyA];
  const answer = chestCode(seed).signs;
  const rand = rng((seed ^ 0x7f4a7c15) >>> 0);
  const others = KEY_HALVES.keyA.filter((sign) => !answer.includes(sign));
  const picked = [...answer];
  while (picked.length < 6) picked.push(...others.splice(Math.floor(rand() * others.length), 1));
  return picked.sort((a, b) => a - b);
}

/** the place a step's entry sends the player to next: the next step that has a place. The marks chapter has none to send to */
function nextPlace(index: number): PlaceId | null {
  for (let i = index + 1; i < STEPS.length; i++) {
    if (STEPS[i].kind === 'marks') return null;
    if (STEPS[i].place) return STEPS[i].place;
  }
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
  // (the fifth mark may be seen anywhere, so its page has nowhere to pace from)
  if (STEPS[index].kind === 'marks') return null;
  const from = entryPlace(index), to = nextPlace(index);
  // (no arrow from a place to itself: the book and the dial share the watch room)
  if (!from || !to || distance(PLACES[from].at, PLACES[to].at) < 1) return null;
  return { to: PLACES[to].name, bearing: bearing(PLACES[from].at, PLACES[to].at), paces: paces(PLACES[from].at, PLACES[to].at) };
}

/** the text of the entry step `index` adds to the log. The codes in it are the hunt's own, so it takes the seed */
export function entryText(index: number, difficulty: Difficulty, seed: number) {
  const step = STEPS[index];
  const order = markOrder(seed).map((mark) => MARKS[mark].place).join(', ');
  if (difficulty === 'easy') return step.easy.replace('{order}', order);
  const clue = pictureClue(index);
  const lead = clue ? `walk about ${clue.paces} paces ${pointName(compassPoint(clue.bearing, 16), 16)}` : '';
  return step.hard.replace('{lead}', lead).replace('{sight}', String(Math.round(SIGHT_BEARING))).replace('{riddle}', chestCode(seed).riddle);
}

/**
 * The row of signs an entry carries under its words, or null. Easy's first stone: the sea chest's three signs.
 * Hard's captain's letter: the five marks' names in the chest's order, a gap (-1) between names.
 */
export function entrySigns(index: number, difficulty: Difficulty, seed: number): number[] | null {
  const step = STEPS[index];
  if (step.id === 'stone1' && difficulty === 'easy') return chestCode(seed).signs;
  if (step.id === 'shelter' && difficulty === 'hard') return encode(markOrder(seed).map((mark) => MARKS[mark].name).join(' '));
  return null;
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
  chestEmpty: 'The chest is empty now.',
  needRod: 'The tin bobs away from your hand. You need a fishing rod to hook it: find a stick, a cord and a hook.',
  needTorch: 'The page looks empty. The keeper wrote it in an ink that only shows by a flame: hold your torch.',
  needRaft: 'The locker is too heavy to swim home with. Bring your raft to this rock first.',
  chooseLock: 'Set the lock.',
  wrongCode: 'The lock does not open. Nothing is lost: look at the page again and try once more.',
  findNothing: 'The arrow has nothing left to find.',
  findInBag: 'Nothing to point at just now. Open your bag: two of your things may fit together.',
};

export type MessageId = keyof typeof MESSAGES;
