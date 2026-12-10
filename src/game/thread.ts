/**
 * The ship's thread: the first side mystery, followed in any order beside the keeper's log. Who sailed with the
 * captain, and what sank his ship? Four things the crew left behind are hidden, one in each quarter of the island
 * (items.ts), and the ship's bell stands on the north cliffs. Each crew member kept one night watch and rang the
 * bell a number of times; ringing the four counts in watch order makes the bell give up the captain's confession.
 *
 * Pure data and rules (no three, no DOM, no storage), so scripts/check-mystery.ts can check them. The thread adds
 * nothing to the save: a crew find is a hidden thing (`found`), the confession a given one (`made`). Nothing here
 * can be failed: a ring that is not ready, or is wrong, returns the save it was given with a line saying why.
 */
import { CAVE, COAT_PAGE, COAT_QUESTION, cavePage, coatFound, coatGiven, isCaveThing } from './cave';
import { FOLLOWER_QUESTION, ROCK, SEAL_ANSWER, WHISTLE, WHISTLE_PAGE, answered as sealAnswered, followerPage, hasWhistle, isFollowerThing, tuneHalvesKnown, tuneSentence } from './follower';
import { pickSpots } from './items';
import { KEEPER_QUESTION, POST, SLATE, WALK_FINDS, isKeeperThing, keeperPage, linesKnown, noteRead, slateRead } from './keeper';
import { rng, type Difficulty, type SaveData } from './Save';
import { STEPS, type V2 } from './story';

export interface CrewMember {
  /** the hidden thing this one left behind (an entry of ITEMS) */
  id: string;
  name: string;
  job: string;
  /** what became of them, told once their thing is found */
  fate: string;
  /** what the thing looks like in the hand, for its page */
  mark: string;
}

export const CAPTAIN = 'Captain Eli Varn';
export const SHIP = 'the Grey Heron';

export const CREW: CrewMember[] = [
  { id: 'cookSpoon', name: 'Bessa Marl', job: 'the cook', fate: 'She rowed to the next island and cooked for a whole harbour.', mark: 'A long wooden spoon. A name is cut into the handle' },
  { id: 'lookoutCap', name: 'Tam Hollis', job: 'the lookout', fate: 'He stayed, and built the oldest house in the village.', mark: 'A grey wool cap. A name is sewn inside' },
  { id: 'carpenterMallet', name: 'Joss Reed', job: "the ship's carpenter", fate: 'He made a small boat from what washed ashore and sailed home.', mark: 'A heavy wooden mallet. A name is burned into its head' },
  { id: 'boyCup', name: 'Wren', job: "the ship's boy", fate: 'A passing ship took him aboard, and he grew up to be a sailor.', mark: 'A dented tin cup. A name is scratched on the bottom' },
];

/** the ship's bell: on the north cliffs, a short walk from the signal stand */
export const BELL: { at: V2; gives: string[] } = { at: [-82, -566], gives: ['confession'] };

export function isCrewFind(id: string) {
  return CREW.some((member) => member.id === id);
}

/** the things that belong to this thread: shown on the questions page, never among the bag's other things */
export function isThreadThing(id: string) {
  return isCrewFind(id) || BELL.gives.includes(id) || isKeeperThing(id) || isFollowerThing(id) || isCaveThing(id);
}

// ---- the code: who kept which watch, and how many bells each rang

/** the numbers 0..3 in an order the seed deals */
function deal(seed: number, salt: number): number[] {
  const rand = rng((seed ^ salt) >>> 0);
  const order = [0, 1, 2, 3];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** the crew (indices into CREW) in the order they kept the night's four watches */
export function watchOrder(seed: number): number[] {
  return deal(seed, 0x51ed270b);
}

/**
 * How many bells each crew member rang, by index into CREW: 1 to 4, each once. Never dealt so that the code runs
 * 1-2-3-4: then the first two watches swap their counts.
 */
export function bellCounts(seed: number): number[] {
  const counts = deal(seed, 0x3c6ef372).map((value) => value + 1);
  const order = watchOrder(seed);
  if (order.every((member, watch) => counts[member] === watch + 1)) [counts[order[0]], counts[order[1]]] = [counts[order[1]], counts[order[0]]];
  return counts;
}

/** what the bell wants: the bell counts in watch order */
export function bellCode(seed: number): number[] {
  const counts = bellCounts(seed);
  return watchOrder(seed).map((member) => counts[member]);
}

export interface CrewClue {
  /** which watch they kept, 1 to 4 */
  watch: number;
  bells: number;
  /** whom they woke for the next watch (an index into CREW); null for the last watch, which ended at morning */
  woke: number | null;
}

/** what a crew member's thing tells about the code */
export function crewClue(seed: number, member: number): CrewClue {
  const order = watchOrder(seed);
  const watch = order.indexOf(member);
  return { watch: watch + 1, bells: bellCounts(seed)[member], woke: order[watch + 1] ?? null };
}

const ORDINALS = ['first', 'second', 'third', 'fourth'];
const bells = (count: number) => `${count} ${count === 1 ? 'bell' : 'bells'}`;

/**
 * The clue as the thing words it. Easy says the watch and the bells. Hard says the bells and who was woken next, so
 * the order has to be worked out: the last watch woke nobody, and the first is the one nobody woke.
 */
export function clueLine(seed: number, member: number, difficulty: Difficulty): string {
  const clue = crewClue(seed, member);
  if (difficulty === 'easy') return `I kept the ${ORDINALS[clue.watch - 1]} watch and rang ${bells(clue.bells)}.`;
  return clue.woke === null ? `I rang ${bells(clue.bells)}, and then it was morning.` : `I rang ${bells(clue.bells)}, then I woke ${CREW[clue.woke].name}.`;
}

export interface ThreadPage {
  /** the heading the book shows over the page */
  heading: string;
  title: string;
  text: string;
}

/** the page a crew find opens: whose it was, and its clue. Easy is two short sentences */
export function findPage(seed: number, id: string, difficulty: Difficulty): ThreadPage | null {
  const member = CREW.findIndex((entry) => entry.id === id);
  if (member < 0) return null;
  const { name, job, mark } = CREW[member];
  const clue = clueLine(seed, member, difficulty);
  const text = difficulty === 'easy'
    ? `It belonged to ${name}, ${job} of ${SHIP}. On it are the words: "${clue.slice(0, -1)}".`
    : `${mark}: ${name}, ${job} of ${SHIP}. Under the name, in small careful letters: "${clue.slice(0, -1)}". Every sailor who kept a night watch rang the ship's bell, and each of them rang it a different number of times.`;
  return { heading: 'Something from the ship', title: `${name}, ${job}`, text };
}

export const CONFESSION: ThreadPage = {
  heading: 'What the bell was keeping',
  title: "The captain's confession",
  text: `I am ${CAPTAIN}, and ${SHIP} was my ship. I took a seal coat from a rock in the sea, and it was not mine to take. That night a storm came and the sea took my ship. My crew all swam safe to shore. I hid the coat on this island and was too ashamed to tell anyone. It must go back to the one it belongs to.`,
};

/** the confession as it is read: the captain's own words, then how the seals' tune begins (follower.ts) */
export function confessionPage(seed: number, difficulty: Difficulty): ThreadPage {
  return { ...CONFESSION, text: `${CONFESSION.text} ${tuneSentence(seed, 0, difficulty)}` };
}

/** the page for a thread thing the player has, to be read again from the questions page */
export function threadPage(save: Pick<SaveData, 'seed' | 'found' | 'made' | 'difficulty'>, id: string): ThreadPage | null {
  if (isCaveThing(id)) return cavePage(save, id);
  if (isFollowerThing(id)) return followerPage(save, id);
  if (isKeeperThing(id)) return keeperPage(save, id);
  if (BELL.gives.includes(id)) return save.made.includes(id) ? confessionPage(save.seed, save.difficulty) : null;
  return save.found.includes(id) ? findPage(save.seed, id, save.difficulty) : null;
}

// ---- the bell

export const BELL_LINES = {
  toldAll: 'The bell rings once, soft and clear. It has told all it knows.',
  /** (the game opens the bell's page in place of saying this) */
  choose: 'Ring the watches in order.',
  wrong: 'The bell rings, but nothing answers. Nothing is lost: read the clues again and try once more.',
};

/** what the bell says when rung by someone who does not know all four who rang it */
export function needCrewLine(known: number) {
  const lead = 'The bell tolls once, low and slow, as if it is waiting.';
  if (known === 0) return `${lead} Four sailors rang it on its last night. You do not know any of them yet.`;
  return `${lead} You know ${known} of the 4 sailors who rang it. Find what the others left behind.`;
}

export interface BellOutcome {
  save: SaveData;
  /** the bell gave up the confession */
  ok: boolean;
  /** the bell is ready and wants the four counts: open its page */
  choose: boolean;
  line: string;
  /** things put in the bag by the ring */
  gave: string[];
}

export function crewFound(save: Pick<SaveData, 'found'>) {
  return CREW.filter((member) => save.found.includes(member.id)).length;
}

/**
 * Ring the ship's bell. `code` is the four counts rung, in order. With the confession already given, or with fewer
 * than four crew finds, the bell only tolls; with all four and no code it asks for one; a wrong order changes
 * nothing; the right order gives the confession, once.
 */
export function ringBell(save: SaveData, code?: number[]): BellOutcome {
  const refused = (line: string, choose = false): BellOutcome => ({ save, ok: false, choose, line, gave: [] });
  if (BELL.gives.every((id) => save.made.includes(id))) return refused(BELL_LINES.toldAll);
  const known = crewFound(save);
  if (known < CREW.length) return refused(needCrewLine(known));
  if (!code) return refused(BELL_LINES.choose, true);
  const answer = bellCode(save.seed);
  if (code.length !== answer.length || answer.some((value, i) => value !== code[i])) return refused(BELL_LINES.wrong);
  return { save: { ...save, made: [...save.made, ...BELL.gives] }, ok: true, choose: false, line: '', gave: [...BELL.gives] };
}

/** the choices the bell's page offers: ring 1, 2, 3 or 4 bells */
export const BELL_CHOICES = [1, 2, 3, 4];

/**
 * What the bell's page shows above its buttons, so nothing has to be remembered. Easy: the four watches in order,
 * each with its sailor and bell count, to copy. Hard: the four clues, in the order the things were found.
 */
export function bellLines(save: Pick<SaveData, 'seed' | 'found' | 'difficulty'>): string[] {
  if (save.difficulty === 'easy') {
    const counts = bellCounts(save.seed);
    return watchOrder(save.seed).map((member, watch) => `The ${ORDINALS[watch]} watch: ${CREW[member].name}, ${bells(counts[member])}.`);
  }
  return save.found.filter(isCrewFind).map((id) => {
    const member = CREW.findIndex((entry) => entry.id === id);
    return `${CREW[member].name}: "${clueLine(save.seed, member, 'hard').slice(0, -1)}".`;
  });
}

// ---- the questions page

export interface CrewRow {
  id: string;
  found: boolean;
  name: string;
  job: string;
  fate: string;
  /** where to look while the thing is still hidden */
  hint: string;
}

export interface WalkRow {
  id: string;
  found: boolean;
  name: string;
  /** what the thing tells of the walk, told once it is found */
  line: string;
  /** where to look while the thing is still hidden */
  hint: string;
}

export interface QuestionView {
  id: string;
  title: string;
  /** what is known so far, oldest first */
  known: string[];
  answered: boolean;
  answer: string | null;
  /** this version of the game does not tell the answer yet */
  untold: boolean;
  /** the crew, for the ship's question */
  crew: CrewRow[] | null;
  /** what the keeper left on the last walk, for the keeper's question */
  walk: WalkRow[] | null;
  /** thread things that can be read again from here */
  reads: { id: string; label: string }[];
}

type Told = Pick<SaveData, 'seed' | 'found' | 'made' | 'step'>;

const after = (stepId: string) => STEPS.findIndex((step) => step.id === stepId) + 1;
const told = (save: Told) => BELL.gives.every((id) => save.made.includes(id));

interface Question {
  id: string;
  title: string;
  appears(save: Told): boolean;
  known(save: Told): string[];
  answered(save: Told): boolean;
  answer: string;
  /** the answer when it depends on the save; `answer` otherwise */
  answerFor?(save: Told): string;
  /** until it is answered, it is marked as a question for a later thread to tell */
  untold?: boolean;
}

/**
 * What is still unexplained. The first is answered by the keeper's log itself, the second by this thread, the third
 * by the keeper's thread (keeper.ts), the fourth by the seal (follower.ts); the last is opened by the bell's answer,
 * the keeper's note or the seal's answer and is answered by the seal coat (cave.ts).
 */
export const QUESTIONS: Question[] = [
  {
    id: 'gifts',
    title: 'Who left the gifts on this island?',
    appears: () => true,
    known: (save) => [
      ...(save.step >= after('bottle') ? ['A bottle with a message was waiting on the beach where you woke up.'] : []),
      ...(save.step >= after('chest') ? ['Somebody left a sea chest in the village, and a word to open it.'] : []),
      ...(save.step >= after('lamp') ? ['The lighthouse lamp stopped on a low rock out in the sea.'] : []),
    ],
    answered: (save) => save.step >= after('shelter'),
    answer: 'An old sea captain, who lived alone on the rock off the village. He left every gift himself.',
  },
  {
    id: 'ship',
    title: "Who sailed on the captain's ship, and what sank her?",
    appears: (save) => crewFound(save) > 0 || told(save),
    known: (save) => CREW.filter((member) => save.found.includes(member.id)).map((member) => `${member.name} was ${member.job}. ${member.fate}`),
    answered: told,
    answer: `She was ${SHIP}, and her captain was ${CAPTAIN}. Her crew were ${CREW.slice(0, -1).map((member) => member.name).join(', ')} and ${CREW[CREW.length - 1].name}. The captain took a seal coat that was not his, and the sea took his ship for it. Everyone aboard came safe to shore.`,
  },
  {
    id: 'keeper',
    title: KEEPER_QUESTION.title,
    appears: (save) => linesKnown(save) > 0 || noteRead(save),
    known: (save) => [...(slateRead(save) ? [KEEPER_QUESTION.slateFact] : []), ...WALK_FINDS.filter((find) => save.found.includes(find.id)).map((find) => find.walk)],
    answered: noteRead,
    answer: KEEPER_QUESTION.answer,
  },
  {
    id: 'follower',
    title: FOLLOWER_QUESTION.title,
    appears: (save) => hasWhistle(save) || sealAnswered(save),
    known: (save) => [...(hasWhistle(save) ? [FOLLOWER_QUESTION.whistleFact] : []), ...FOLLOWER_QUESTION.halfFacts.filter((_, half) => hasWhistle(save) && tuneHalvesKnown(save)[half])],
    answered: sealAnswered,
    answer: FOLLOWER_QUESTION.answer,
  },
  {
    id: 'coat',
    title: 'Whose seal coat was it, and where is it now?',
    appears: (save) => told(save) || noteRead(save) || sealAnswered(save) || coatFound(save),
    known: (save) => [...(told(save) ? ['The captain hid it somewhere on this island.', 'He wrote that it must go back.'] : []), ...(noteRead(save) ? [KEEPER_QUESTION.coatFact] : []), ...(sealAnswered(save) ? [FOLLOWER_QUESTION.coatFact, COAT_QUESTION.caveFact] : [])],
    answered: coatFound,
    answer: COAT_QUESTION.answer,
    answerFor: (save) => (coatGiven(save) ? COAT_QUESTION.answerGiven : COAT_QUESTION.answer),
    untold: true,
  },
];

/** the questions page for a save: only the questions that have appeared */
export function questionsView(save: Told): QuestionView[] {
  const picked = pickSpots(save.seed);
  return QUESTIONS.filter((question) => question.appears(save)).map((question) => {
    const answered = question.answered(save);
    const ship = question.id === 'ship', keeper = question.id === 'keeper', follower = question.id === 'follower', coat = question.id === 'coat';
    const held = [...SLATE.gives, ...POST.gives].filter((id) => save.made.includes(id));
    return {
      id: question.id,
      title: question.title,
      known: question.known(save),
      answered,
      answer: answered ? (question.answerFor?.(save) ?? question.answer) : null,
      untold: !!question.untold && !answered,
      crew: ship ? CREW.map((member) => ({ id: member.id, found: save.found.includes(member.id), name: member.name, job: member.job, fate: member.fate, hint: picked.get(member.id)?.clue ?? '' })) : null,
      walk: keeper ? WALK_FINDS.map((find) => ({ id: find.id, found: save.found.includes(find.id), name: find.name, line: find.walk, hint: picked.get(find.id)?.clue ?? '' })) : null,
      reads: ship && answered ? BELL.gives.map((id) => ({ id, label: CONFESSION.title })) : keeper ? held.map((id) => ({ id, label: SLATE.gives.includes(id) ? "The keeper's tide table" : "The keeper's last note" }))
        : follower ? [...(hasWhistle(save) ? [{ id: WHISTLE, label: WHISTLE_PAGE.title }] : []), ...ROCK.gives.filter((id) => save.made.includes(id)).map((id) => ({ id, label: SEAL_ANSWER.title }))]
        : coat && answered ? CAVE.gives.map((id) => ({ id, label: COAT_PAGE.title })) : [],
    };
  });
}
