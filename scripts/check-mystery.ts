/**
 * The Keeper's Log, checked without a browser: plays the story through on both difficulties over the real data and
 * rules (src/game/items.ts, story.ts, rules.ts, Save.ts) and checks the invariants a data edit could break.
 *
 *   pnpm check:mystery
 *
 * Prints one line per criterion, "PASS S<n> ..." or "FAIL S<n> ...", and exits 1 if any failed.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ITEMS, MADE, RECIPES, HIDDEN_WEAPONS, ORIGINAL_ITEMS, has, kindOf, pickSpots, thing } from '../src/game/items';
import { freshSave, parseSave, type Difficulty, type SaveData } from '../src/game/Save';
import { actStep, available, bringRaft, collectItem, combine, nextStep, seeMark, settle, storyDone, type ActContext } from '../src/game/rules';
import { PULSE_READY, RECHARGE_SECONDS, SHOW_SECONDS, missingParts, nearestOnMap, pressPulse, pulseCharge, pulseRefusal, pulseWanted, stepPulse, type PulseState } from '../src/game/pulse';
import { BERTH_NEAR, CHEST, MARKS, MOORINGS, NIGHT_FOR_TORCH, RAFT_SPEED, isSea, markOrder } from '../src/game/voyage';
import { TOUCH_BUTTONS } from '../src/player/Touch';
import {
  CODE_WORDS, DIAL, KEY_HALVES, MESSAGES, NOTE, PLACES, RESTS, SIGHT_BEARING, SIGNS, SKERRY_BEARING, STEPS, bearing, bearingToBeamAngle, compassPoint,
  chestCode, decode, distance, encode, entrySigns, entryText, headingToBearing, lockAnswer, lockChoices, pictureClue, pointBearing, pointName, type V2,
} from '../src/game/story';
import { ISLETS, LIGHTHOUSE } from '../src/world/layout';
import {
  CAVE, CAVE_BLOCKS, CAVE_LINES, CAVE_WATER, CHOICE, CHOICE_LINES, COAT_CHOICES, COAT_PAGE, COAT_QUESTION, COAT_SWIM, LAST_PAGE, WAIT_CHOICES, cavePage, choiceOffered, chooseCoat, coatFound, coatGiven, enterCave, holdsCoat, isCaveThing,
  isCoatMarker, swimFactor, wearsCoat,
} from '../src/game/cave';
import { loadHeightfield } from './lib/heightfield-node';
import { holdable } from '../src/game/items';
import { REST_UNTIL } from '../src/game/story';
import { POST, SLATE, WALK_FINDS } from '../src/game/keeper';
import {
  KEEPER_NOTE, KEEPER_QUESTION, LINE_HOLDERS, POST_LINES, TIDE_PARTS, isKeeperThing, keeperPage, linesKnown, lowWater, notePage, partAt, postLines, postReading, readPost, readSlate, slatePage,
  tideClue, tideLine, tideMark, tideMarks, walkFindPage,
} from '../src/game/keeper';
import {
  BELL, BELL_CHOICES, BELL_LINES, CAPTAIN, CONFESSION, CREW, QUESTIONS, SHIP, bellCode, bellCounts, bellLines, clueLine, crewClue, findPage, isThreadThing, needCrewLine,
  confessionPage, crewFound, questionsView, ringBell, threadPage, watchOrder,
} from '../src/game/thread';
import {
  FOLLOWER_QUESTION, HOLES, LANDING_MODES, ROCK, SEAL, SEAL_ANSWER, SEAL_CLIPS, LAND_IDLES, WHISTLE, WHISTLE_LINES, WHISTLE_PAGE, blowWhistle, followerPage, isFollowerThing, needTuneLine, sealDrawn, sealStart, sealStep,
  tune, tuneHalvesKnown, tuneLine, tuneSentence, whistleLines, type SealState,
} from '../src/game/follower';

const ROOT = join(import.meta.dirname, '..');
let failed = false;

/** run one criterion's checks; `problems` collects what is wrong, the return value is what to print on a pass */
function criterion(id: string, run: (problems: string[]) => string) {
  const problems: string[] = [];
  let detail = '';
  try {
    detail = run(problems);
  } catch (e) {
    problems.push(`threw: ${(e as Error).message}`);
  }
  if (problems.length) {
    failed = true;
    for (const problem of problems) console.log(`FAIL ${id} ${problem}`);
  } else console.log(`PASS ${id} ${detail}`);
}

const start = (difficulty: Difficulty): SaveData => ({ ...freshSave(), seed: 1, difficulty });
const NIGHT = 1, DAY = 0;

/** the context in which the waiting step succeeds: the right bearing, night, the dial's answer, the lock's code */
function rightContext(save: SaveData): ActContext {
  const lock = nextStep(save)?.lock;
  return { night: NIGHT, facing: SIGHT_BEARING, pick: DIAL[save.difficulty].answer, code: lock ? lockAnswer(save.seed, lock) : undefined };
}

/** the context in which a mark is seen */
const sees = (markId: string) => (MARKS.find((mark) => mark.id === markId)!.kind === 'far' ? { scoped: true, torch: false, night: DAY } : { scoped: false, torch: true, night: NIGHT });

/** find every hidden part of `thingId` and join them, as a player would: the thing ends in the bag */
function build(save: SaveData, thingId: string): SaveData {
  if (has(save).includes(thingId)) return save;
  if (ITEMS.some((item) => item.id === thingId)) return collectItem(save, thingId).save;
  const recipe = RECIPES.find((entry) => entry.output === thingId)!;
  for (const input of recipe.inputs) save = build(save, input);
  return combine(save, recipe.inputs[0], recipe.inputs[1]).save;
}

const SKERRY_BERTH = MOORINGS.find((mooring) => mooring.id === 'skerryMooring')!;

/** put what the waiting step needs where it has to be: in the bag, in the hand, or (the raft) at the skerry's berth */
function meetNeed(save: SaveData): SaveData {
  const need = nextStep(save)?.needs;
  if (!need) return save;
  save = build(save, need.thing);
  if (need.how === 'held') return { ...save, equipped: need.thing };
  if (need.how === 'berthed') return bringRaft(save, SKERRY_BERTH.id).save;
  return save;
}

/**
 * Play the story to its end. `equipped`: collect and build what each step needs on the way, as a player must; without
 * it the bag stays empty. Returns the saves along the way
 */
function playThrough(difficulty: Difficulty, problems: string[], equipped = true) {
  let save = start(difficulty);
  const trail = [save];
  for (let guard = 0; guard < 100 && !storyDone(save); guard++) {
    const step = nextStep(save)!;
    if (equipped) save = meetNeed(save);
    // no other step can be taken now, early or out of turn
    for (const other of STEPS) {
      if (other.id !== step.id && actStep(save, other.id, rightContext(save)).save !== save) problems.push(`${difficulty}: step ${other.id} could be taken while waiting for ${step.id}`);
    }
    let outcome = step.kind === 'combine' ? combine(save, 'tornLeft', 'tornRight') : actStep(save, step.id, rightContext(save));
    if (step.kind === 'marks') {
      if (outcome.save !== save) problems.push(`${difficulty}: the marks step could be taken with E`);
      // the marks themselves: the torch is still in the hand from the keeper's book
      const unseen = MARKS.find((mark) => !save.marks.includes(mark.id))!;
      outcome = seeMark(save, unseen.id, sees(unseen.id));
    } else if (!outcome.ok && outcome.message === 'needLens') outcome = { ...combine(save, 'ring', 'lens'), ok: false };
    else if (!outcome.ok && outcome.message === 'needKey') outcome = { ...combine(save, 'keyA', 'keyB'), ok: false };
    if (outcome.save === save) {
      if (equipped) problems.push(`${difficulty}: stuck at step ${step.id} (${outcome.message ?? 'no move'})`);
      break;
    }
    save = outcome.save;
    trail.push(save);
  }
  if (equipped && !storyDone(save)) problems.push(`${difficulty}: the story did not finish`);
  return trail;
}

// ---- S2: completable in order on both difficulties, nothing early, no dead end, every landmark visited
criterion('S2', (problems) => {
  for (const difficulty of ['easy', 'hard'] as const) playThrough(difficulty, problems);
  const visited = STEPS.map((step) => (step.place ? PLACES[step.place].name : 'the bag'));
  for (const needed of ['the spawn beach', 'the jungle trail', 'the waterfall pool', 'the top of the falls', 'the village', 'the north cliffs', 'the lighthouse', 'the skerry', 'the palm island']) {
    if (!visited.includes(needed)) problems.push(`no step at ${needed}`);
  }
  return `both difficulties finish in ${STEPS.length} steps, collecting and building what the steps need; places in order: ${visited.join(' > ')}`;
});

// ---- S3: every thing obtainable, every recipe makeable, a wrong pair changes nothing, places clear of hide spots
criterion('S3', (problems) => {
  const given = new Set([...STEPS.flatMap((step) => step.gives), ...CHEST.gives, ...BELL.gives, ...SLATE.gives, ...POST.gives, ...ROCK.gives, ...CAVE.gives, ...CHOICE.gives]);
  const outputs = new Set(RECIPES.map((recipe) => recipe.output));
  const hidden = new Set(ITEMS.map((item) => item.id));
  for (const made of MADE) if (!given.has(made.id) && !outputs.has(made.id)) problems.push(`${made.id} is neither given by a step nor made by a recipe`);
  for (const id of [...given, ...outputs]) if (!thing(id)) problems.push(`${id} is given or made but is not a thing`);
  for (const recipe of RECIPES) {
    for (const input of recipe.inputs) if (!hidden.has(input) && !given.has(input) && !outputs.has(input)) problems.push(`recipe input ${input} cannot be obtained`);
  }
  for (const item of ITEMS) if (!item.spots.length) problems.push(`${item.id} has no hide spot`);
  let save = start('easy');
  for (const id of ['stick', 'hook']) save = collectItem(save, id).save;
  const wrong = combine(save, 'stick', 'hook');
  if (wrong.save !== save || wrong.ok) problems.push('a wrong pairing changed the bag');
  let nearest = Infinity;
  const spots = ITEMS.flatMap((item) => item.spots.map((spot) => ({ id: item.id, at: spot.at as V2 })));
  const fixed = [...Object.entries(PLACES).filter(([, place]) => !('watchRoom' in place)).map(([id, place]) => ({ id, at: place.at as V2 })), ...RESTS];
  for (const place of fixed) {
    for (const spot of spots) {
      const d = distance(place.at, spot.at);
      nearest = Math.min(nearest, d);
      if (d < 6) problems.push(`${place.id} is ${d.toFixed(1)} m from a ${spot.id} hide spot (needs 6 m)`);
    }
  }
  const tinClear = Math.min(...ITEMS.find((item) => item.id === 'trident')!.spots.map((spot) => distance(PLACES.tin.at, spot.at as V2)));
  if (tinClear < 5) problems.push(`the tin is ${tinClear.toFixed(1)} m from a trident spot (needs 5 m)`);
  return `${MADE.length} made things and ${RECIPES.length} recipes resolve; wrong pair is a no-op; nearest place to a hide spot ${nearest.toFixed(1)} m; tin ${tinClear.toFixed(1)} m from the trident`;
});

// ---- S4: the note decodes to the accepted answer; the answer lays the beam on the skerry; one bearing convention
criterion('S4', (problems) => {
  // a sign is read on its own, so two signs that are one shape in two positions (or drawn end to start) are the same sign
  const shape = (sign: string) => {
    const points = [...sign].map((digit) => [Number(digit) % 3, Math.floor(Number(digit) / 3)]);
    const left = Math.min(...points.map((p) => p[0])), top = Math.min(...points.map((p) => p[1]));
    const moved = points.map((p) => `${p[0] - left},${p[1] - top}`);
    return [moved.join(' '), [...moved].reverse().join(' ')].sort()[0];
  };
  if (new Set(SIGNS.map(shape)).size !== 26 || SIGNS.length !== 26) problems.push('the 26 signs are not all different shapes');
  const fullKey = [...KEY_HALVES.keyA, ...KEY_HALVES.keyB];
  const words = decode(NOTE.hard, fullKey);
  const answer = pointName(DIAL.hard.answer, 16).replace(/-/g, ' ').toUpperCase();
  if (words !== answer) problems.push(`the note decodes to "${words}", the dial accepts "${answer}"`);
  if (!decode(NOTE.hard, KEY_HALVES.keyA).includes('?')) problems.push('half the key already reads the whole note');
  // independently of bearingToBeamAngle: the beam lies along (cos a, -sin a); the skerry lies along (dx, dz)
  const dx = ISLETS[4].c[0] - LIGHTHOUSE.p[0], dz = ISLETS[4].c[1] - LIGHTHOUSE.p[1];
  const a = bearingToBeamAngle(SKERRY_BEARING);
  const dot = (Math.cos(a) * dx + -Math.sin(a) * dz) / Math.hypot(dx, dz);
  const error = (Math.acos(Math.min(1, dot)) * 180) / Math.PI;
  if (!(error < 1)) problems.push(`the held beam is ${error.toFixed(2)} degrees off the skerry`);
  for (const points of [8, 16] as const) {
    for (let i = 0; i < points; i++) if (compassPoint(pointBearing(i, points), points) !== i) problems.push(`dial point ${i} of ${points} does not read back as itself`);
    if (Math.abs(((pointBearing(DIAL[points === 8 ? 'easy' : 'hard'].answer, points) - SKERRY_BEARING + 540) % 360) - 180) > 360 / points / 2) problems.push(`the ${points}-point answer is not the nearest point to the skerry`);
  }
  // a heading of h radians faces (sin h, -cos h): its compass reading must equal the bearing of that direction
  for (const h of [0, 1, 2.5, -1.2, 7.9]) {
    const off = Math.abs(((headingToBearing(h) - bearing([0, 0], [Math.sin(h), -Math.cos(h)]) + 540) % 360) - 180);
    if (off > 1e-6) problems.push(`heading ${h} reads ${headingToBearing(h)} on the compass but faces ${bearing([0, 0], [Math.sin(h), -Math.cos(h)])}`);
  }
  return `note reads "${words}"; skerry bears ${SKERRY_BEARING.toFixed(1)} degrees; held beam error ${error.toFixed(3)} degrees; dial points and compass agree`;
});

// ---- S6: old saves load; the original weapons hide where they always did; combining never un-finds anything
criterion('S6', (problems) => {
  const baselinePath = join(ROOT, '.claude/workplans/evidence/keepers-log-mystery/baseline-spots.json');
  if (!existsSync(baselinePath)) {
    problems.push(`baseline file missing: ${baselinePath}`);
    return '';
  }
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as { ids: string[]; spots: Record<string, Record<string, V2>> };
  if (ITEMS.slice(0, ORIGINAL_ITEMS).map((item) => item.id).join() !== baseline.ids.join()) problems.push('the original items are not first, in their original order');
  for (const [seed, spots] of Object.entries(baseline.spots)) {
    const picked = pickSpots(Number(seed));
    for (const [id, at] of Object.entries(spots)) if (picked.get(id)?.at.join() !== at.join()) problems.push(`seed ${seed}: ${id} moved from ${at} to ${picked.get(id)?.at}`);
  }
  const old = parseSave(JSON.parse(JSON.stringify({ seed: 123456789, found: baseline.ids, equipped: 'bow', finder: false })));
  if (!old) problems.push('a save in the old shape did not load');
  else {
    if (old.found.join() !== baseline.ids.join() || old.equipped !== 'bow' || old.finder !== false) problems.push('an old save lost its progress');
    if (old.step !== 0 || old.made.length || old.used.length || old.difficulty !== 'easy') problems.push('an old save did not get the new defaults');
    const foundWeapons = HIDDEN_WEAPONS.filter((weapon) => old.found.includes(weapon.id)).map((weapon) => weapon.id);
    if (foundWeapons.join() !== baseline.ids.join()) problems.push(`an old finished hunt counts ${foundWeapons.length} weapons, not its five`);
    // the bow joined to the quiver: still found, still counted, nothing re-hidden
    const withQuiver = collectItem(old, 'quiver').save;
    const joined = combine(withQuiver, 'bow', 'quiver').save;
    if (!joined.found.includes('bow') || !has(joined).includes('bowArrows') || has(joined).includes('bow')) problems.push('combining the bow did not leave it found and used');
    if (HIDDEN_WEAPONS.filter((weapon) => joined.found.includes(weapon.id)).length !== 5) problems.push('combining the bow changed the weapon count');
    if (joined.equipped !== 'bowArrows') problems.push('the bow in the hand did not become the bow and arrows');
    const again = parseSave(JSON.parse(JSON.stringify(joined)));
    if (JSON.stringify(again) !== JSON.stringify(joined)) problems.push('a save with made and used things did not round-trip');
  }
  if (parseSave({ found: [] }) !== null || parseSave('x') !== null) problems.push('a value that is not a save was accepted');
  return `old save keeps its five of ${HIDDEN_WEAPONS.length} weapons; ${Object.keys(baseline.spots).length} seeds x ${baseline.ids.length} original spots unchanged; bow + quiver leaves count and spots alone`;
});

// ---- S7 (data): Easy and Hard pages and hints differ as specified
criterion('S7', (problems) => {
  STEPS.forEach((step, index) => {
    const easy = entryText(index, 'easy', 1), hard = entryText(index, 'hard', 1);
    if ((easy.match(/[.!?](\s|$)/g) ?? []).length !== 1) problems.push(`${step.id}: the Easy page is not one sentence`);
    if (hard.length <= easy.length) problems.push(`${step.id}: the Hard page is not fuller than the Easy one`);
    if (/[{}]/.test(hard)) problems.push(`${step.id}: the Hard page has an unfilled blank`);
    const clue = pictureClue(index);
    // every page but the last leads somewhere, except the keeper's book (the dial it leads to is on the same shelf),
    // the captain's letter (it leads to five marks, not a place) and the marks' page (the fifth mark may be seen anywhere)
    const noClue = ['note', 'shelter', 'marks'].includes(step.id);
    if (index < STEPS.length - 1 && !clue && !noClue) problems.push(`${step.id}: no picture clue to the next place`);
    if (clue && noClue) problems.push(`${step.id}: a picture clue where the page has no next place to pace to`);
    if (clue && step.hard.includes('{lead}') && !hard.includes(`${clue.paces} paces`)) problems.push(`${step.id}: the Hard page does not give the pace count`);
  });
  if (DIAL.easy.points !== 8 || DIAL.hard.points !== 16) problems.push('the dial does not offer 8 signs on Easy and 16 points on Hard');
  const atDial: SaveData = { ...start('hard'), step: STEPS.findIndex((step) => step.kind === 'dial'), made: ['signalLens'] };
  if (actStep(atDial, 'lamp', rightContext(atDial)).message !== 'needKey') problems.push('Hard: the dial works without the cipher key');
  if (!actStep({ ...atDial, difficulty: 'easy' }, 'lamp', rightContext({ ...atDial, difficulty: 'easy' })).ok) problems.push('Easy: the dial needs the cipher key');
  return `${STEPS.length} pages: Easy one sentence (all ${STEPS.length} checked) with a picture clue, Hard prose with paces; no clue on note, shelter, marks and the last; dial 8 signs / 16 points; Hard needs the key`;
});

// ---- S9: enough new things, weapons and recipes
criterion('S9', (problems) => {
  const fresh = [...ITEMS.slice(ORIGINAL_ITEMS), ...MADE].filter((t) => kindOf(t) !== 'story');
  const weapons = fresh.filter((t) => kindOf(t) === 'weapon');
  if (fresh.length < 6) problems.push(`only ${fresh.length} new findable things (needs 6)`);
  if (weapons.length < 3) problems.push(`only ${weapons.length} new weapons (needs 3)`);
  if (RECIPES.length < 4) problems.push(`only ${RECIPES.length} recipes (needs 4)`);
  return `${fresh.length} new things beyond the story's own, ${weapons.length} of them weapons (${weapons.map((w) => w.id).join(', ')}), ${RECIPES.length} recipes`;
});

// ---- S10: every model named exists and is credited
criterion('S10', (problems) => {
  const credits = readFileSync(join(ROOT, 'CREDITS.md'), 'utf8').split('\n');
  const models = [...ITEMS, ...MADE].filter((t) => t.model).map((t) => t.model!);
  for (const model of new Set(models)) {
    if (model.startsWith('/')) problems.push(`${model} is not a relative path`);
    if (!existsSync(join(ROOT, 'public', model))) problems.push(`${model} does not exist under public/`);
    const file = model.split('/').pop()!;
    const row = credits.find((line) => line.startsWith('|') && line.includes(file));
    if (!row) problems.push(`${file} has no row in CREDITS.md`);
    else if (!/\]\(https?:\/\//.test(row) || !/CC0|CC[- ]BY/i.test(row) || row.split('|').length < 6) problems.push(`the CREDITS.md row for ${file} lacks an author, a source link or a licence`);
  }
  const count = new Set(models).size;
  return `${count} models checked${count === 0 ? ' (trivial pass: no model is named, so this says nothing about licences)' : ''}`;
});

// ---- S11: nothing can be failed
criterion('S11', (problems) => {
  const dialIndex = STEPS.findIndex((step) => step.kind === 'dial');
  const ready: SaveData = { ...start('easy'), step: dialIndex, made: ['signalLens', 'cipherKey'] };
  const wrongPick = (DIAL.easy.answer + 1) % DIAL.easy.points;
  const cases: [string, SaveData, () => ReturnType<typeof actStep>, string][] = [
    ['a wrong pairing', ready, () => combine(ready, 'signalLens', 'cipherKey'), 'noFit'],
    ['a wrong bearing', ready, () => actStep(ready, 'lamp', { night: NIGHT, facing: 0, pick: wrongPick }), 'wrongPoint'],
    ['the lens by day', ready, () => actStep(ready, 'lamp', { night: DAY, facing: 0, pick: DIAL.easy.answer }), 'needNight'],
    ['the dial without the lens', { ...ready, made: [] }, () => actStep({ ...ready, made: [] }, 'lamp', rightContext(ready)), 'needLens'],
  ];
  for (const [name, before, move, message] of cases) {
    const snapshot = JSON.stringify(before);
    const outcome = move();
    if (outcome.ok || JSON.stringify(outcome.save) !== snapshot) problems.push(`${name} changed progress or the bag`);
    if (outcome.message !== message) problems.push(`${name} says ${outcome.message}, expected ${message}`);
  }
  if (!actStep(ready, 'lamp', rightContext(ready)).ok) problems.push('after the wrong tries the right move no longer works');
  return `unchanged and retryable after: ${cases.map(([name]) => name).join('; ')}`;
});

const gameSources = readdirSync(join(ROOT, 'src/game')).filter((name) => name.endsWith('.ts')).map((name) => ({ name, text: readFileSync(join(ROOT, 'src/game', name), 'utf8') }));

// ---- S13: asset URLs stay relative, so the site works from a sub-path
criterion('S13', (problems) => {
  for (const source of gameSources) {
    const rooted = source.text.match(/['"`]\/(assets|world|loader|basis|og)\b[^'"`]*/g);
    if (rooted) problems.push(`${source.name} has a rooted asset path: ${rooted[0]}`);
  }
  const index = join(ROOT, 'dist/index.html');
  if (!existsSync(index)) {
    problems.push('dist/index.html is missing: run pnpm build first');
    return '';
  }
  const urls = [...readFileSync(index, 'utf8').matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
  for (const url of urls) if (!url.startsWith('./') && !url.startsWith('data:')) problems.push(`dist/index.html references ${url}`);
  return `${gameSources.length} game sources have no rooted asset path; ${urls.length} URLs in dist/index.html are ./ or data:`;
});

// ---- S14: every action is reachable by touch; nothing needs typing
criterion('S14', (problems) => {
  const codes = new Set(gameSources.flatMap((source) => [...source.text.matchAll(/input\.hit\('([A-Za-z0-9]+)'\)/g)].map((match) => match[1])));
  const touch = readFileSync(join(ROOT, 'src/player/Touch.ts'), 'utf8');
  const buttons = new Set([...touch.matchAll(/code: '([A-Za-z0-9]+)'/g)].map((match) => match[1]));
  if (codes.size === 0) problems.push('no key codes found in src/game');
  for (const code of codes) if (!buttons.has(code)) problems.push(`${code} has no touch button`);
  for (const source of gameSources) if (/createElement\(\s*['"](input|textarea)['"]/.test(source.text) || /<(input|textarea)\b/.test(source.text)) problems.push(`${source.name} creates a text field`);
  return `${codes.size} key codes compared (${[...codes].join(', ')}), each with a touch button; no text field in src/game`;
});

// ---- S21: a raft can be made from things found on the island; moorings and new spots keep their distances
criterion('S21', (problems) => {
  const hidden = new Set(ITEMS.map((item) => item.id));
  const outputs = new Map(RECIPES.map((recipe) => [recipe.output, recipe]));
  const uses = new Map<string, number>();
  for (const recipe of RECIPES) for (const input of recipe.inputs) uses.set(input, (uses.get(input) ?? 0) + 1);
  for (const [id, count] of uses) if (count > 1) problems.push(`${id} is an input of ${count} recipes`);
  if (RECIPES.filter((recipe) => recipe.output === 'raft').length !== 1) problems.push('there is not exactly one recipe for the raft');
  // what must be found to make the raft
  const needs = (id: string): string[] => {
    const recipe = outputs.get(id);
    if (recipe) return recipe.inputs.flatMap(needs);
    if (!hidden.has(id)) problems.push(`${id} is neither hidden nor made`);
    return [id];
  };
  const parts = needs('raft');
  let save = start('easy');
  for (const id of parts) save = collectItem(save, id).save;
  const order: string[] = [];
  for (let guard = 0; guard < 10 && !has(save).includes('raft'); guard++) {
    const recipe = RECIPES.find((entry) => entry.inputs.every((input) => has(save).includes(input)) && needs(entry.output).every((id) => parts.includes(id)));
    if (!recipe) break;
    save = combine(save, recipe.inputs[0], recipe.inputs[1]).save;
    order.push(recipe.output);
  }
  if (!has(save).includes('raft')) problems.push(`collecting ${parts.join(', ')} and combining did not make a raft`);
  if (save.step !== 0) problems.push('making the raft moved the story');
  if (parts.some((id) => has(save).includes(id))) problems.push('a raft part is still in the bag after the raft is made');
  // distances (C12)
  const spots = ITEMS.flatMap((item) => item.spots.map((spot) => ({ id: item.id, at: spot.at as V2 })));
  const fixed = [...Object.entries(PLACES).filter(([, place]) => !('watchRoom' in place)).map(([id, place]) => ({ id, at: place.at as V2 })), ...RESTS];
  let spotClear = Infinity;
  const places = Object.entries(PLACES).filter(([, place]) => !('watchRoom' in place)).map(([id, place]) => ({ id, at: place.at as V2 }));
  const others = [...MARKS.filter((mark) => mark.kind === 'near'), { id: 'the chest', at: CHEST.at }];
  const smallest = (group: { id: string; at: V2 }[], what: string) => {
    let least = Infinity;
    for (const mooring of MOORINGS) {
      for (const other of group) {
        const d = distance(mooring.at, other.at);
        least = Math.min(least, d);
        if (d < 6) problems.push(`${mooring.id} is ${d.toFixed(1)} m from ${what} ${other.id} (needs 6 m)`);
      }
    }
    return least;
  };
  const toSpot = smallest(spots, 'a hide spot of'), toPlace = smallest(places, 'the story place'), toBench = smallest(RESTS, 'the bench'), toOther = smallest(others, 'the near mark or chest');
  const added = ITEMS.slice(ITEMS.findIndex((item) => item.id === 'logs'));
  for (const item of added) {
    for (const spot of item.spots) {
      for (const other of [...spots.filter((entry) => entry.id !== item.id), ...fixed, { id: 'the chest', at: CHEST.at }]) {
        const d = distance(spot.at as V2, other.at);
        spotClear = Math.min(spotClear, d);
        if (d < 6) problems.push(`${item.id} spot ${spot.at} is ${d.toFixed(1)} m from ${other.id} (needs 6 m)`);
      }
    }
  }
  for (const spot of spots) if (distance(CHEST.at, spot.at) < 6) problems.push(`the chest is under 6 m from a ${spot.id} spot`);
  return `each raft part is hidden on the island (${parts.map((id) => `${id}: ${ITEMS.find((item) => item.id === id)!.spots.length} spots`).join(', ')}); no id is an input of two recipes; the recipes lead to exactly one raft (${order.join(' > ')}); smallest distance from a mooring to a hide spot ${toSpot.toFixed(1)} m, to a story place ${toPlace.toFixed(1)} m, to a bench ${toBench.toFixed(1)} m, to a near mark or the chest ${toOther.toFixed(1)} m (each needs 6 m); new hide spots at least ${spotClear.toFixed(1)} m from every other item's spot, story place and bench`;
});

// ---- S25: far marks need the spyglass, near marks the torch after dark
criterion('S25', (problems) => {
  // (the marks count once the captain's letter is read: step 11 waiting)
  const blank: SaveData = { ...start('easy'), step: STEPS.findIndex((step) => step.kind === 'marks') };
  const cases: string[] = [];
  for (const mark of MARKS) {
    const right = mark.kind === 'far' ? { scoped: true, torch: false, night: 0 } : { scoped: false, torch: true, night: NIGHT_FOR_TORCH };
    const wrong = mark.kind === 'far'
      ? [{ scoped: false, torch: true, night: 1 }, { scoped: false, torch: false, night: 0 }]
      : [{ scoped: true, torch: false, night: 1 }, { scoped: false, torch: true, night: 0 }, { scoped: false, torch: true, night: NIGHT_FOR_TORCH - 0.01 }, { scoped: false, torch: false, night: 1 }];
    for (const context of wrong) if (seeMark(blank, mark.id, context).save !== blank) problems.push(`${mark.id} was recorded with ${JSON.stringify(context)}`);
    const seen = seeMark(blank, mark.id, right);
    if (!seen.ok || seen.save.marks.join() !== mark.id) problems.push(`${mark.id} was not recorded with ${JSON.stringify(right)}`);
    else if (seeMark(seen.save, mark.id, right).save !== seen.save) problems.push(`${mark.id} was recorded twice`);
    if (!mark.hint) problems.push(`${mark.id} has no hint`);
    cases.push(mark.kind === 'far'
      ? `${mark.id} (far): recorded through the scope; not recorded unaided from the same place, with or without the torch`
      : `${mark.id} (near): recorded with the torch at night ${NIGHT_FOR_TORCH}; not recorded by day (night 0), without the torch (night 1), through the scope (night 1), or with the torch at night ${NIGHT_FOR_TORCH - 0.01}`);
  }
  if (seeMark(blank, 'nothing', { scoped: true, torch: true, night: 1 }).save !== blank) problems.push('an unknown mark was recorded');
  const kinds = MARKS.map((mark) => mark.kind);
  if (MARKS.length !== 5 || kinds.filter((kind) => kind === 'far').length !== 3) problems.push('there are not three far marks and two near marks');
  return `${cases.join('; ')}; the threshold: night exactly ${NIGHT_FOR_TORCH} records, night ${NIGHT_FOR_TORCH - 0.01} does not`;
});

// ---- S27: the chest opens after five marks, to their pictures in order, and gives the sail
criterion('S27', (problems) => {
  let save: SaveData = { ...start('easy'), step: STEPS.findIndex((step) => step.kind === 'marks') };
  for (const mark of MARKS.slice(0, 4)) save = seeMark(save, mark.id, sees(mark.id)).save;
  const code = lockAnswer(save.seed, 'marks');
  const early = actStep(save, 'captainChest', { night: DAY, facing: 0, code });
  if (early.save !== save) problems.push('the chest opened with four marks');
  save = seeMark(save, MARKS[4].id, sees(MARKS[4].id)).save;
  const opened = actStep(save, 'captainChest', { night: DAY, facing: 0, code });
  if (!opened.ok || opened.gave.join() !== 'sail' || !has(opened.save).includes('sail')) problems.push('the chest did not give the sail after five marks and the right order');
  const again = actStep(opened.save, 'captainChest', { night: DAY, facing: 0, code });
  if (again.save !== opened.save || again.message !== 'chestEmpty') problems.push('the chest opened twice');
  if (!thing('sail')) problems.push('the sail is not a thing');
  if (RAFT_SPEED.plain !== 6 || RAFT_SPEED.sail !== 9) problems.push('raft speeds are not 6 and 9 m/s');
  return `with four marks the chest cannot be opened (the story still waits for the marks); with five and their pictures in order it opens and gives the ${opened.gave.join()}; a second opening gives nothing ("${MESSAGES[again.message!]}"); raft speeds in the data ${RAFT_SPEED.plain} and ${RAFT_SPEED.sail} m/s`;
});

// ---- S29: every game key has a touch button, and the buttons fit a small landscape phone
criterion('S29', (problems) => {
  const codes = new Set(gameSources.flatMap((source) => [...source.text.matchAll(/input\.hit\('([A-Za-z0-9]+)'\)/g)].map((match) => match[1])));
  const buttons = new Map(TOUCH_BUTTONS.map((button) => [button.code, button]));
  for (const code of codes) if (!buttons.has(code)) problems.push(`${code} has no touch button`);
  if (!buttons.has('KeyR')) problems.push('there is no Look button');
  const WIDTH = 640, HEIGHT = 360;
  const boxes = TOUCH_BUTTONS.map((button) => ({ label: button.label, x: WIDTH - button.right, y: HEIGHT - button.bottom, r: button.size / 2 }));
  let gap = Infinity, left = Infinity;
  for (const b of boxes) {
    left = Math.min(left, b.x - b.r);
    if (b.x - b.r < WIDTH * 0.45 || b.x + b.r > WIDTH || b.y - b.r < 0 || b.y + b.r > HEIGHT) problems.push(`${b.label} does not lie inside the right part of a ${WIDTH}x${HEIGHT} screen`);
    for (const other of boxes) {
      if (other === b) continue;
      const d = Math.hypot(b.x - other.x, b.y - other.y) - b.r - other.r;
      gap = Math.min(gap, d);
      if (d < 0) problems.push(`${b.label} overlaps ${other.label} by ${(-d).toFixed(1)} px`);
    }
  }
  return `${codes.size} key codes read by the game, each with a touch button (${[...codes].map((code) => `${code} > ${buttons.get(code)?.label}`).join(', ')}), none unmapped; at ${WIDTH}x${HEIGHT} all ${boxes.length} buttons (${boxes.map((b) => b.label).join(', ')}) lie wholly inside the viewport, the leftmost edge at x ${left.toFixed(0)} px is right of the stick's 45% line at ${(WIDTH * 0.45).toFixed(0)} px, and no two overlap (smallest gap ${gap.toFixed(1)} px)`;
});

// ---- S35, S39: the Find pulse: what it points at, how long it shows, how it recharges, and what it says with nothing to point at
{
  /** the pulse's target for a save, standing at `from`: the candidates are the story place and the hidden things, at their places in the data */
  const targetOf = (save: SaveData, from: V2) => {
    const wanted = pulseWanted(save);
    const spots = pickSpots(save.seed);
    const candidates = wanted.items.map((id) => ({ id, at: spots.get(id)!.at as V2 }));
    if (wanted.place) candidates.push({ id: `place:${wanted.place}`, at: PLACES[wanted.place].at as V2 });
    return nearestOnMap(from, candidates);
  };
  const everything = ITEMS.map((item) => item.id);
  const mapStep = STEPS.findIndex((step) => step.id === 'map');
  /** run the pulse for `seconds` in 60 Hz steps */
  const run = (state: PulseState, seconds: number, hasTarget: boolean, difficulty: Difficulty) => {
    for (let i = 0; i < Math.round(seconds * 60); i++) state = stepPulse(state, 1 / 60, hasTarget, difficulty);
    return state;
  };
  criterion('S35', (problems) => {
    const waiting: SaveData = { ...start('hard'), step: 1 };
    const spots = pickSpots(waiting.seed);
    const stone = PLACES.stone1.at as V2;
    const firstItem = ITEMS[0].id, itemAt = spots.get(firstItem)!.at as V2;
    for (const difficulty of ['easy', 'hard'] as const) {
      const save = { ...waiting, difficulty };
      if (targetOf(save, [stone[0] + 1, stone[1]])?.id !== 'place:stone1') problems.push(`${difficulty}: beside the story place the pulse does not point at it`);
      if (targetOf(save, [itemAt[0] + 1, itemAt[1]])?.id !== firstItem) problems.push(`${difficulty}: beside a hidden thing the pulse does not point at it`);
    }
    const atMap: SaveData = { ...start('hard'), step: mapStep };
    if (nextStep(atMap)?.place !== null) problems.push('the map step has a place: the no-place cases test nothing');
    if (targetOf(atMap, stone)?.id.startsWith('place:') !== false) problems.push('a step with no place and things still hidden: the pulse does not point at a hidden thing');
    if (targetOf({ ...atMap, found: everything }, stone) !== null) problems.push('a step with no place and nothing hidden: the pulse has a target');
    if (targetOf({ ...start('hard'), step: STEPS.length, found: everything }, stone) !== null) problems.push('story finished and nothing hidden: the pulse has a target');

    // timing
    if (pressPulse(PULSE_READY, false) !== PULSE_READY) problems.push('a press with no target started something');
    let state = pressPulse(PULSE_READY, true);
    if (state.phase !== 'showing') problems.push('a press when ready, with a target, does not show');
    if (run(state, SHOW_SECONDS - 0.1, true, 'hard').phase !== 'showing' || run(state, SHOW_SECONDS + 0.1, true, 'hard').phase !== 'recharging') problems.push(`the showing does not last ${SHOW_SECONDS} s`);
    const mid = run(state, 2, true, 'hard');
    if (pressPulse(mid, true) !== mid) problems.push('a press while showing changed something');
    // the target goes mid-showing: with a successor the showing runs on to the same end; with none it ends ready, no recharge
    const carried = run(mid, SHOW_SECONDS - 2 - 0.1, true, 'hard'), over = run(mid, SHOW_SECONDS - 2 + 0.1, true, 'hard');
    if (carried.phase !== 'showing' || over.phase !== 'recharging') problems.push('a showing whose target changed does not end at the same time');
    const gone = stepPulse(mid, 1 / 60, false, 'hard');
    if (gone.phase !== 'ready' || pulseCharge(gone, 'hard') !== 1) problems.push('a showing with nothing left to point at does not end ready');
    state = run(state, SHOW_SECONDS + 0.01, true, 'hard');
    const recharging = run(state, 5, true, 'hard');
    if (pressPulse(recharging, true) !== recharging) problems.push('a press while recharging changed something');
    for (const difficulty of ['easy', 'hard'] as const) {
      const length = RECHARGE_SECONDS[difficulty];
      if (run(state, length - 0.2, true, difficulty).phase !== 'recharging' || run(state, length + 0.1, true, difficulty).phase !== 'ready') problems.push(`${difficulty}: the recharge does not take ${length} s`);
      const half = pulseCharge(run(state, length / 2, true, difficulty), difficulty);
      if (Math.abs(half - 0.5) > 0.02) problems.push(`${difficulty}: the charge at half the recharge is ${half.toFixed(2)}`);
    }
    // 12 s into a Hard recharge the difficulty is changed to Easy: 12 s is past Easy's length, so the pulse is ready at once
    const twelve = run(state, 12, true, 'hard');
    if (twelve.phase !== 'recharging' || stepPulse(twelve, 1 / 60, true, 'easy').phase !== 'ready') problems.push('a Hard recharge at 12 s is not ready at once on Easy');
    return `(target, same on Easy and Hard) beside the story place: that place; beside a hidden thing: that thing; a step with no place (the map) and things hidden: a hidden thing; no place and nothing hidden: none; story finished and nothing hidden: none. (timing) a press with a target shows for ${SHOW_SECONDS} s, then recharges ${RECHARGE_SECONDS.hard} s on Hard and ${RECHARGE_SECONDS.easy} s on Easy with the charge 0.5 at half way; a press while showing, while recharging, or with no target changes nothing; a target gone mid-showing with a successor ends at the same time, with none ends ready at once with charge 1; a Hard recharge at 12 s is ready at once when set to Easy`;
  });
  criterion('S39', (problems) => {
    const finished: SaveData = { ...start('easy'), step: STEPS.length, found: everything };
    const inBag: SaveData = { ...start('easy'), step: mapStep, found: everything };
    if (pulseRefusal(finished) !== 'findNothing') problems.push('story finished and nothing hidden: the wrong line');
    if (pulseRefusal(inBag) !== 'findInBag') problems.push('a step with no place and nothing hidden: the wrong line');
    for (const save of [finished, inBag]) {
      if (targetOf(save, [0, 0]) !== null) problems.push('a refusal case has a target');
      if (pressPulse(PULSE_READY, false).phase !== 'ready') problems.push('a refused press started a recharge');
    }
    if (!/bag/i.test(MESSAGES.findInBag) || !/nothing left to find/i.test(MESSAGES.findNothing)) problems.push('the lines do not say what they should');
    return `with nothing to point at a press starts nothing and says, story finished: "${MESSAGES.findNothing}"; story waiting on a step with no place: "${MESSAGES.findInBag}"`;
  });
}

// ---- S40: the save keeps its shape; the beeps switch's flag (once the helper's) still loads
criterion('S40', (problems) => {
  const keys = Object.keys(freshSave()).sort().join();
  const at4eece43 = ['seed', 'found', 'equipped', 'finder', 'made', 'used', 'step', 'difficulty', 'raftAt', 'marks'].sort().join();
  if (keys !== at4eece43) problems.push(`a fresh save's keys are ${keys}`);
  const off = parseSave(JSON.parse(JSON.stringify({ ...freshSave(), finder: false })));
  if (off?.finder !== false) problems.push('a save with finder false did not load with it false');
  if (off && pressPulse(PULSE_READY, pulseWanted(off).items.length > 0).phase !== 'showing') problems.push('a save with finder false has no pulse');
  return `a fresh save has exactly the ten keys of 4eece43 (${keys}); a save with finder false loads with it false and the pulse still starts (the two earlier shapes: S32)`;
});

// ---- S37: the Find control has a key and a touch button, and five buttons fit a small landscape phone
criterion('S37', (problems) => {
  const codes = new Set(gameSources.flatMap((source) => [...source.text.matchAll(/input\.hit\('([A-Za-z0-9]+)'\)/g)].map((match) => match[1])));
  const find = TOUCH_BUTTONS.find((button) => button.code === 'KeyG');
  if (!codes.has('KeyG')) problems.push('the game layer does not read KeyG');
  if (!find || find.label !== 'Find') problems.push('there is no touch button labelled Find for KeyG');
  for (const code of codes) if (!TOUCH_BUTTONS.some((button) => button.code === code)) problems.push(`${code} has no touch button`);
  if (TOUCH_BUTTONS.length !== 5) problems.push(`${TOUCH_BUTTONS.length} touch buttons, not five`);
  const WIDTH = 640, HEIGHT = 360;
  const boxes = TOUCH_BUTTONS.map((button) => ({ label: button.label, x: WIDTH - button.right, y: HEIGHT - button.bottom, r: button.size / 2 }));
  let gap = Infinity;
  for (const b of boxes) {
    if (b.x - b.r < WIDTH * 0.45 || b.x + b.r > WIDTH || b.y - b.r < 0 || b.y + b.r > HEIGHT) problems.push(`${b.label} does not lie inside the right part of a ${WIDTH}x${HEIGHT} screen`);
    for (const other of boxes) if (other !== b) gap = Math.min(gap, Math.hypot(b.x - other.x, b.y - other.y) - b.r - other.r);
  }
  if (gap < 0) problems.push(`two buttons overlap by ${(-gap).toFixed(1)} px`);
  const findBox = boxes.find((b) => b.label === 'Find');
  return `the game reads ${[...codes].join(', ')}, each with a touch button; KeyG's is labelled Find, centre (${findBox?.x}, ${findBox?.y}) radius ${findBox?.r} at ${WIDTH}x${HEIGHT}; all ${boxes.length} buttons lie right of x = ${WIDTH * 0.45} inside the screen, the smallest gap between two is ${gap.toFixed(1)} px`;
});

// ---- S47–S52: the story as the spine: thirteen steps, tool gates, two codes, the marks chapter, old saves, the pulse's leads
{
  const at = (id: string) => STEPS.findIndex((step) => step.id === id);
  const waitingAt = (id: string, difficulty: Difficulty = 'easy'): SaveData => ({ ...start(difficulty), step: at(id) });
  const everything = ITEMS.map((item) => item.id);
  const anyContext: ActContext[] = [{ night: 0, facing: 0 }, { night: 1, facing: SIGHT_BEARING, pick: 0, code: [0, 1, 2] }, { night: 1, facing: 0, code: [0, 1, 2, 3, 4] }];

  criterion('S47', (problems) => {
    const ids = STEPS.map((step) => step.id).join(' ');
    if (ids !== 'bottle stone1 tornLeft tin map sight chest lens note lamp shelter marks captainChest') problems.push(`the steps are ${ids}`);
    const marks = STEPS[at('marks')], chest = STEPS[at('captainChest')];
    if (marks.place !== null || marks.kind !== 'marks') problems.push('the marks step has a place or the wrong kind');
    if (chest.place !== 'captainChest' || distance(PLACES.captainChest.at, CHEST.at) > 0 || chest.gives.join() !== 'sail') problems.push("the captain's chest step is not at CHEST.at giving the sail");
    const stops: string[] = [];
    for (const difficulty of ['easy', 'hard'] as const) {
      const full = playThrough(difficulty, problems).at(-1)!;
      if (!storyDone(full) || full.step !== 13) problems.push(`${difficulty}: the equipped play ended at step ${full.step}`);
      const bare = playThrough(difficulty, [], false).at(-1)!;
      stops.push(`${difficulty} ${nextStep(bare)?.id}`);
      if (nextStep(bare)?.id !== 'tin') problems.push(`${difficulty}: the empty-bag play stopped at ${nextStep(bare)?.id}, not tin`);
    }
    const waiting: SaveData = { ...waitingAt('marks'), marks: MARKS.slice(0, 4).map((mark) => mark.id) };
    for (const context of anyContext) if (actStep(waiting, 'marks', context).save !== waiting) problems.push(`actStep took the marks step with ${JSON.stringify(context)}`);
    if (available(waiting).some((move) => move.startsWith('step:'))) problems.push('available() offers a step while the marks wait');
    return `${STEPS.length} steps (${ids}); marks has no place, captainChest is at CHEST.at and gives sail; on Easy and Hard the play that collects and builds finishes at step 13, the empty-bag play stops at: ${stops.join(', ')}; actStep refuses marks in ${anyContext.length} contexts and available() offers no step for it`;
  });

  criterion('S48', (problems) => {
    const said: string[] = [];
    const gate = (label: string, save: SaveData, stepId: string, message: string | null) => {
      const outcome = actStep(save, stepId, rightContext(save));
      if (outcome.save !== save || outcome.ok || outcome.message !== message) problems.push(`${label}: expected a refusal with ${message}, got ${outcome.ok ? 'done' : outcome.message}`);
    };
    const pass = (label: string, save: SaveData, stepId: string) => {
      if (!actStep(save, stepId, rightContext(save)).ok) problems.push(`${label}: refused`);
    };
    const tin = waitingAt('tin');
    gate('tin, empty bag', tin, 'tin', 'needRod');
    gate('tin, pole only', build(tin, 'pole'), 'tin', 'needRod');
    pass('tin, rod in the bag (not held)', { ...build(tin, 'rod'), equipped: null }, 'tin');
    said.push(`tin without the rod: needRod "${MESSAGES.needRod}"`);
    const note = waitingAt('note');
    gate('note, no torch', note, 'note', 'needTorch');
    gate('note, torch in the bag but not held', { ...build(note, 'torch'), equipped: null }, 'note', 'needTorch');
    gate('note, torch owned, spyglass held', { ...build(note, 'torch'), equipped: 'spyglass' }, 'note', 'needTorch');
    pass('note, torch held', { ...build(note, 'torch'), equipped: 'torch' }, 'note');
    said.push(`note without the torch in the hand: needTorch "${MESSAGES.needTorch}"`);
    const shelter = waitingAt('shelter'), withRaft = build(shelter, 'raft');
    const [sx, sz] = PLACES.shelter.at;
    gate('shelter, no raft', shelter, 'shelter', 'needRaft');
    gate('shelter, no raft but a raft position near', { ...shelter, raftAt: [sx, sz - 10, 0] }, 'shelter', 'needRaft');
    gate('shelter, raft never launched', withRaft, 'shelter', 'needRaft');
    gate('shelter, raft at the village', bringRaft(withRaft, 'villageMooring').save, 'shelter', 'needRaft');
    gate(`shelter, raft ${BERTH_NEAR + 1} m away`, { ...withRaft, raftAt: [sx, sz - BERTH_NEAR - 1, 0] }, 'shelter', 'needRaft');
    pass(`shelter, raft ${BERTH_NEAR - 1} m away`, { ...withRaft, raftAt: [sx, sz - BERTH_NEAR + 1, 0] }, 'shelter');
    const berthed = bringRaft(withRaft, SKERRY_BERTH.id).save;
    pass('shelter, raft at the skerry berth', berthed, 'shelter');
    said.push(`shelter with no raft, with a raft never launched, at the village, or ${BERTH_NEAR + 1} m away: needRaft "${MESSAGES.needRaft}" (it opens at ${BERTH_NEAR - 1} m and at the skerry berth, ${distance([berthed.raftAt![0], berthed.raftAt![1]], PLACES.shelter.at).toFixed(0)} m from the shelter, limit ${BERTH_NEAR} m; the no-raft case is refused even with a raft position saved near)`);
    // out of turn: no message, the same save
    for (const stepId of ['tin', 'note', 'shelter', 'chest', 'captainChest']) {
      const early = actStep(start('easy'), stepId, { night: 1, facing: 0, code: [0, 1, 2] });
      if (early.ok || early.message !== null) problems.push(`${stepId} out of turn answered ${early.message}`);
    }
    return `each gate refuses with the same save and its own line, and passes when met: ${said.join('; ')}; a step out of turn is refused with no line`;
  });

  criterion('S49', (problems) => {
    const words = CODE_WORDS.map((entry) => entry.word);
    if (words.length !== 12 || new Set(words).size !== 12) problems.push(`there are ${words.length} words`);
    for (const { word, riddle } of CODE_WORDS) {
      const signs = encode(word);
      if (signs.length !== 3 || new Set(signs).size !== 3 || signs.some((sign) => !KEY_HALVES.keyA.includes(sign))) problems.push(`${word} is not three different signs of the first stone`);
      if (!riddle || new RegExp(`\\b${word}`, 'i').test(riddle)) problems.push(`${word}: no riddle, or the riddle says the word`);
    }
    const seen = new Set<string>();
    for (let seed = 1; seed <= 200; seed++) seen.add(chestCode(seed).word);
    if (seen.size !== 12) problems.push(`seeds 1-200 give ${seen.size} of the 12 words`);
    for (let seed = 1; seed <= 20; seed++) {
      const answer = lockAnswer(seed, 'signs');
      for (const difficulty of ['easy', 'hard'] as const) {
        const choices = lockChoices(seed, 'signs', difficulty);
        if (choices.length !== (difficulty === 'easy' ? 6 : 13) || new Set(choices).size !== choices.length || answer.some((sign) => !choices.includes(sign))) problems.push(`seed ${seed} ${difficulty}: the choices are ${choices.join()}`);
        if (choices.filter((sign) => answer.includes(sign)).join() === answer.join()) problems.push(`seed ${seed} ${difficulty}: the choices are laid out in the answer's order`);
      }
      const stone = at('stone1'), code = chestCode(seed);
      if (entrySigns(stone, 'easy', seed)?.join() !== code.signs.join()) problems.push(`seed ${seed}: Easy's stone page does not carry the three signs`);
      if (entrySigns(stone, 'hard', seed) !== null) problems.push(`seed ${seed}: Hard's stone page carries signs`);
      const hard = entryText(stone, 'hard', seed);
      if (!hard.includes(code.riddle) || new RegExp(`\\b${code.word}\\b`, 'i').test(hard)) problems.push(`seed ${seed}: Hard's stone page lacks the riddle or says the word`);
    }
    const save = waitingAt('chest'), right = lockAnswer(save.seed, 'signs');
    const none = actStep(save, 'chest', { night: 0, facing: 0 });
    if (none.save !== save || none.message !== 'chooseLock') problems.push('no code: not chooseLock');
    for (const wrong of [[...right].reverse(), right.slice(0, 2), [...right, right[0]], [0, 0, 0]]) {
      const outcome = actStep(save, 'chest', { night: 0, facing: 0, code: wrong });
      if (outcome.save !== save || outcome.message !== 'wrongCode') problems.push(`the code ${wrong.join()} was not refused as wrong`);
    }
    const opened = actStep(save, 'chest', { night: 0, facing: 0, code: right });
    if (!opened.ok || opened.gave.join() !== 'keyB,ring' || opened.save.step !== save.step + 1) problems.push('the right code did not open the chest');
    let oneSentence = 0;
    STEPS.forEach((_, index) => {
      if ((entryText(index, 'easy', 7).match(/[.!?](\s|$)/g) ?? []).length === 1) oneSentence++;
    });
    if (oneSentence !== STEPS.length) problems.push(`${oneSentence} of ${STEPS.length} Easy pages are one sentence`);
    return `12 words (${words.join(' ')}), each three different signs within 0-12 with its own riddle that does not say it; seeds 1-200 give all ${seen.size}; no code: chooseLock, wrong: wrongCode (same save), right: keyB and ring; choices 6 on Easy and 13 on Hard, never in the answer's order for seeds 1-20; Easy's stone page carries the three signs, Hard's the riddle and never the word; ${oneSentence} of 13 Easy pages are one sentence`;
  });

  criterion('S50', (problems) => {
    for (const stepIndex of [0, at('shelter')]) {
      const early: SaveData = { ...start('easy'), step: stepIndex, equipped: 'torch', made: ['torch', 'spyglass'] };
      for (const mark of MARKS) if (seeMark(early, mark.id, sees(mark.id)).save !== early) problems.push(`${mark.id} was recorded at step ${stepIndex}`);
    }
    let save = waitingAt('marks');
    for (const mark of MARKS) {
      if (save.step !== at('marks')) problems.push('the marks step ended early');
      save = seeMark(save, mark.id, sees(mark.id)).save;
    }
    if (save.step !== at('captainChest') || save.marks.length !== 5) problems.push(`after the fifth mark the step is ${save.step}`);
    const right = lockAnswer(save.seed, 'marks');
    if (actStep(save, 'captainChest', { night: 0, facing: 0 }).message !== 'chooseLock') problems.push('no code: not chooseLock');
    const wrong = actStep(save, 'captainChest', { night: 0, facing: 0, code: [0, 1, 2, 3, 4] });
    if (wrong.save !== save || wrong.message !== 'wrongCode') problems.push('the listed order was not refused as wrong');
    const opened = actStep(save, 'captainChest', { night: 0, facing: 0, code: right });
    if (!opened.ok || opened.gave.join() !== 'sail' || opened.save.step !== 13) problems.push('the right order did not give the sail and step 13');
    const again = actStep(opened.save, 'captainChest', { night: 0, facing: 0, code: right });
    if (again.save !== opened.save || again.message !== 'chestEmpty') problems.push('opened again: not chestEmpty');
    const orders = new Set<string>();
    for (let seed = 1; seed <= 200; seed++) orders.add(markOrder(seed).join(''));
    if (orders.size < 20) problems.push(`seeds 1-200 give ${orders.size} orders`);
    const fullKey = [...KEY_HALVES.keyA, ...KEY_HALVES.keyB], letter = at('shelter');
    for (let seed = 1; seed <= 20; seed++) {
      const order = markOrder(seed);
      if ([...order].sort().join() !== '0,1,2,3,4') problems.push(`seed ${seed}: the order is ${order.join()}`);
      if (lockChoices(seed, 'marks', 'easy').join() === order.join() || lockChoices(seed, 'marks', 'hard').join() === order.join()) problems.push(`seed ${seed}: the buttons are in the answer's order`);
      const easy = entryText(letter, 'easy', seed);
      const positions = order.map((mark) => easy.indexOf(MARKS[mark].place));
      if (positions.some((position, i) => position < 0 || (i > 0 && position <= positions[i - 1]))) problems.push(`seed ${seed}: Easy's letter does not name the places in the answer's order`);
      const signs = entrySigns(letter, 'hard', seed);
      if (!signs || decode(signs, fullKey).toLowerCase() !== order.map((mark) => MARKS[mark].name).join(' ')) problems.push(`seed ${seed}: Hard's letter does not read as the names in order`);
      if (entrySigns(letter, 'easy', seed) !== null) problems.push(`seed ${seed}: Easy's letter carries signs`);
    }
    const pictures = MARKS.map((mark) => mark.picture.join(''));
    const lit = pictures.map((picture) => [...picture].filter((cell) => cell === '#').length);
    if (new Set(pictures).size !== 5 || MARKS.some((mark) => mark.picture.length !== 5 || mark.picture.some((row) => row.length !== 5))) problems.push('the five pictures are not five different 5 x 5 grids');
    if (lit.some((count) => count < 7) || MARKS.some((mark) => mark.picture[2][2] !== '#')) problems.push(`a picture has under 7 lit cells or an unlit centre (${lit.join()})`);
    const names = MARKS.map((mark) => mark.name);
    if (new Set(names).size !== 5 || names.some((name) => !/^[a-z]+$/.test(name))) problems.push(`the names are ${names.join()}`);
    for (const id of ['shelter', 'marks']) {
      if (pictureClue(at(id)) !== null || /paces/.test(entryText(at(id), 'hard', 1))) problems.push(`the ${id} page has a picture clue or paces`);
    }
    return `nothing is recorded at step 0 or with the shelter waiting; at step 11 the fifth mark makes step 12; the chest: no code chooseLock, the listed order wrongCode, the seed's order gives the sail and step 13, again chestEmpty; seeds 1-200 give ${orders.size} orders (at least 20), never the buttons' order for seeds 1-20; five different pictures with ${lit.join(', ')} lit cells of 25 (each at least 7, centre lit); names ${names.join(' ')}; for seeds 1-20 Easy's letter names the places in the answer's order and Hard's signs read, with the whole key, as the names in order; no paces or picture clue on the shelter and marks pages`;
  });

  criterion('S51', (problems) => {
    const three = MARKS.slice(0, 3).map((mark) => mark.id), five = MARKS.map((mark) => mark.id);
    const old = (more: Partial<SaveData>): SaveData => ({ ...start('easy'), step: 11, made: ['spyglass', 'cutlass', 'torch'], ...more });
    const waits = old({ marks: three });
    if (settle(waits) !== waits || nextStep(waits)?.id !== 'marks') problems.push('step 11 with three marks does not wait at marks, untouched');
    const twelve = settle(old({ marks: five }));
    if (twelve.step !== 12 || twelve.marks.length !== 5) problems.push(`step 11 with five marks settles to ${twelve.step}`);
    const done = settle(old({ marks: five, made: ['spyglass', 'cutlass', 'torch', 'sail'] }));
    if (done.step !== 13 || !storyDone(done)) problems.push(`step 11 with five marks and the sail settles to ${done.step}`);
    // a made-up save: the shelter waiting, five marks and the sail already there
    let ten: SaveData = { ...waitingAt('shelter'), marks: five, made: ['raft', 'sail'] };
    ten = bringRaft(ten, SKERRY_BERTH.id).save;
    const through = actStep(ten, 'shelter', rightContext(ten));
    if (!through.ok || through.save.step !== 13) problems.push(`the made-up step-10 save lands on ${through.save.step}`);
    const sails = through.save.made.filter((id) => id === 'sail').length;
    if (sails !== 1 || done.made.filter((id) => id === 'sail').length !== 1) problems.push(`settling left ${sails} sails in made`);
    // a stored old save goes through parseSave and settle to the same things
    const loaded = parseSave(JSON.parse(JSON.stringify(old({ marks: five, found: ['sword', 'stick'] }))));
    if (!loaded || settle(loaded).step !== 12 || settle(loaded).found.join() !== 'sword,stick') problems.push('a stored finished save does not load and settle to step 12 with its things');
    const keys = Object.keys(freshSave()).sort().join(' ');
    if (keys !== 'difficulty equipped finder found made marks raftAt seed step used') problems.push(`a fresh save has the keys ${keys}`);
    return `step 11 and three marks waits at marks with the three kept (settle returns the same save); step 11 and five marks -> 12; with the sail too -> 13; a made-up step-10 save with five marks and the sail, played through the shelter, lands on ${through.save.step}; sail is in made exactly ${sails} time; a stored finished save loads, settles to 12 and keeps what was found; a fresh save has exactly the ten keys`;
  });

  criterion('S52', (problems) => {
    const cases: string[] = [];
    const wanted = (save: SaveData) => {
      const w = pulseWanted(save);
      return `${w.place ?? 'no place'} | ${[...w.items].sort().join(',') || 'no items'} | ${w.marks.join(',') || 'no marks'}`;
    };
    const expect = (label: string, save: SaveData, value: string) => {
      if (wanted(save) !== value) problems.push(`${label}: wanted ${wanted(save)}, expected ${value}`);
      else cases.push(`${label}: ${value}`);
    };
    const others = (save: SaveData) => ITEMS.filter((item) => !save.found.includes(item.id)).map((item) => item.id).sort().join(',') || 'no items';
    const tin = waitingAt('tin');
    expect('tin, no rod', tin, 'no place | cord,hook,stick | no marks');
    expect('tin, stick found', collectItem(tin, 'stick').save, 'no place | cord,hook | no marks');
    expect('tin, pole made', build(tin, 'pole'), 'no place | hook | no marks');
    const allParts = collectItem(build(tin, 'pole'), 'hook').save;
    expect('tin, every part found but not joined', allParts, 'no place | no items | no marks');
    if (pulseRefusal(allParts) !== 'findInBag') problems.push('every rod part found but not joined: the refusal is not findInBag');
    const rod = build(tin, 'rod');
    expect('tin, rod owned', rod, `tin | ${others(rod)} | no marks`);
    const note = waitingAt('note');
    expect('note, no torch', note, 'no place | driftwood,rag | no marks');
    const torch = { ...build(note, 'torch'), equipped: null };
    expect('note, torch owned but not held', torch, `logStand | ${others(torch)} | no marks`);
    const shelter = waitingAt('shelter');
    expect('shelter, no raft', shelter, 'no place | handle,logs,plank,rope | no marks');
    expect('shelter, hull made', build(shelter, 'hull'), 'no place | handle,plank | no marks');
    const raft = build(shelter, 'raft');
    expect('shelter, raft owned but not berthed there', raft, `shelter | ${others(raft)} | no marks`);
    const marks: SaveData = { ...waitingAt('marks'), marks: ['stackMark', 'jettyMark'] };
    expect('marks waiting, two seen', marks, 'no place | no items | isletMark,towerMark,houseMark');
    expect('marks waiting, nothing hidden', { ...marks, found: everything }, 'no place | no items | isletMark,towerMark,houseMark');
    if (missingParts(tin, 'raft').sort().join() !== 'handle,logs,plank,rope') problems.push('missingParts(raft) is wrong');
    return `(place | hidden things | marks) ${cases.join('; ')}; every part found but not joined refuses with findInBag ("${MESSAGES.findInBag}")`;
  });
}

// ---- S32: saves from before the raft load with no raft and no marks
{
  const fresh = freshSave();
  criterion('S32', (problems) => {
    const stored = { seed: 5, found: ['sword'], equipped: 'sword', finder: false };
    const loaded = parseSave(JSON.parse(JSON.stringify(stored)));
    if (!loaded) problems.push('the first-hunt shape did not load');
    else {
      if (loaded.raftAt !== null || loaded.marks.length) problems.push('the first-hunt shape loaded with a raft or marks');
      if (loaded.seed !== 5 || loaded.found.join() !== 'sword' || loaded.equipped !== 'sword' || loaded.finder !== false) problems.push('the first-hunt shape lost a field');
    }
    return '(the shape before the keeper\'s log: seed, found, equipped, finder) loads with raftAt null and marks empty; seed, found, equipped and finder compare equal to what was stored';
  });
  criterion('S32', (problems) => {
    const stored = { seed: 6, found: ['sword', 'stick'], equipped: null, finder: true, made: ['map', 'tornLeft'], used: ['tornLeft'], step: 5, difficulty: 'hard' };
    const loaded = parseSave(JSON.parse(JSON.stringify(stored)));
    if (!loaded) problems.push('the keeper\'s-log shape did not load');
    else {
      if (loaded.raftAt !== null || loaded.marks.length) problems.push('the keeper\'s-log shape loaded with a raft or marks');
      const { raftAt: _raftAt, marks: _marks, ...rest } = loaded;
      if (JSON.stringify(rest) !== JSON.stringify(stored)) problems.push(`the keeper's-log shape changed: ${JSON.stringify(rest)}`);
    }
    return '(the shape at 69a77b9: seed, found, equipped, finder, made, used, step, difficulty) loads with raftAt null and marks empty; all eight other fields compare equal to what was stored';
  });
  criterion('S32', (problems) => {
    if (fresh.raftAt !== null || fresh.marks.length || has(fresh).length || has(fresh).includes('raft') || has(fresh).includes('sail')) problems.push('a fresh save is not empty');
    const kept = parseSave(JSON.parse(JSON.stringify({ ...fresh, raftAt: [1, 2, 3], marks: ['stackMark'] })));
    if (kept?.raftAt?.join() !== '1,2,3' || kept.marks.join() !== 'stackMark') problems.push('a raft position and marks did not survive a save and load');
    const bad = parseSave(JSON.parse(JSON.stringify({ ...fresh, raftAt: [1, 'x'], marks: 'no' })));
    if (bad?.raftAt !== null || bad.marks.length) problems.push('a damaged raft position or marks list was kept');
    const none = bringRaft(fresh, MOORINGS[0].id);
    if (none.save !== fresh || none.message !== 'noRaft') problems.push('a mooring gave a raft to a player without one');
    const withRaft = bringRaft({ ...fresh, made: ['raft'] }, MOORINGS[0].id);
    if (withRaft.save.raftAt?.join() !== MOORINGS[0].berth.join()) problems.push('a mooring did not bring the raft to its berth');
    if (isSea(-2, 0, 0, 0) !== true || isSea(-0.5, 0, 0, 0) || isSea(-2, 38, 0, 0) || isSea(-2, 0, 1001, 0)) problems.push('isSea is wrong at an edge');
    if (RECIPES.some((recipe) => recipe.inputs.includes('spyglass'))) problems.push('a recipe uses up the spyglass');
    return '(a fresh save) has no raft, no sail and no marks (raftAt null, marks empty, an empty bag); a raft position and marks survive a save and load, a damaged value falls back to none; a mooring gives nothing to a player with no raft; no recipe takes the spyglass';
  });
}

// ---- the ship's thread (src/game/thread.ts): the crew's things, the bell's code, the bell's rules, the questions page
{
  const crewItems = ITEMS.filter((item) => CREW.some((member) => member.id === item.id));
  const withCrew = (save: SaveData, count = CREW.length): SaveData => CREW.slice(0, count).reduce((next, member) => collectItem(next, member.id).save, save);
  const orders: number[][] = [];
  for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) for (let c = 0; c < 4; c++) for (let d = 0; d < 4; d++) if (new Set([a, b, c, d]).size === 4) orders.push([a, b, c, d]);
  /** words no thread's text may hold */
  const FRIGHTENING = ['dead', 'died', 'die', 'death', 'drown', 'drowned', 'blood', 'kill', 'killed', 'ghost', 'corpse', 'grave', 'murder', 'scream', 'monster', 'bones', 'skeleton'];
  /** every line of text the thread can show, for the checks on wording */
  const threadText = (seed: number) => [
    ...CREW.flatMap((member, index) => [member.name, member.job, member.fate, member.mark, clueLine(seed, index, 'easy'), clueLine(seed, index, 'hard'), findPage(seed, member.id, 'easy')!.text, findPage(seed, member.id, 'hard')!.text]),
    ...crewItems.flatMap((item) => [item.name, item.blurb, ...item.spots.map((spot) => spot.clue)]),
    CONFESSION.heading, CONFESSION.title, CONFESSION.text, ...Object.values(BELL_LINES), ...[0, 1, 2, 3].map(needCrewLine),
    ...QUESTIONS.flatMap((question) => [question.title, question.answer]),
  ];
  /** play the keeper's log on from `save` to its end, as playThrough does from a fresh one */
  const finishLog = (save: SaveData, problems: string[], label: string) => {
    for (let guard = 0; guard < 100 && !storyDone(save); guard++) {
      const step = nextStep(save)!;
      save = meetNeed(save);
      let outcome = step.kind === 'combine' ? combine(save, 'tornLeft', 'tornRight') : actStep(save, step.id, rightContext(save));
      if (step.kind === 'marks') outcome = seeMark(save, MARKS.find((mark) => !save.marks.includes(mark.id))!.id, sees(MARKS.find((mark) => !save.marks.includes(mark.id))!.id));
      else if (!outcome.ok && outcome.message === 'needLens') outcome = { ...combine(save, 'ring', 'lens'), ok: false };
      else if (!outcome.ok && outcome.message === 'needKey') outcome = { ...combine(save, 'keyA', 'keyB'), ok: false };
      if (outcome.save === save) {
        problems.push(`${label}: the log is stuck at step ${step.id} (${outcome.message ?? 'no move'})`);
        break;
      }
      save = outcome.save;
    }
    if (!storyDone(save)) problems.push(`${label}: the log did not finish`);
    return save;
  };

  // ---- S62: the crew are data, one to a quarter, clear of everything else, and move nothing that was there before
  criterion('S62', (problems) => {
    const EARLIER = 17, SPOT_CLEAR = 8, AXIS_CLEAR = 8, PLACE_CLEAR = 6, BELL_NEAR = 40;
    if (CREW.length !== 4 || ITEMS.length !== 25 || ITEMS.slice(EARLIER).map((item) => item.id).join() !== [...CREW.map((member) => member.id), ...WALK_FINDS.map((find) => find.id), WHISTLE].join()) problems.push('the hidden things after the first seventeen are not the four crew finds and then the three walk finds, in order');
    const baselinePath = join(ROOT, '.claude/workplans/evidence/ship-thread/baseline-spots-17.json');
    if (!existsSync(baselinePath)) {
      problems.push(`baseline file missing: ${baselinePath}`);
      return '';
    }
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as { ids: string[]; spots: Record<string, Record<string, V2>> };
    if (ITEMS.slice(0, EARLIER).map((item) => item.id).join() !== baseline.ids.join()) problems.push('the first seventeen hidden things are not the baseline\'s, in order');
    const seeds = Object.keys(baseline.spots);
    if (seeds.length !== 200) problems.push(`the baseline holds ${seeds.length} seeds, not 200`);
    for (const seed of seeds) {
      const picked = pickSpots(Number(seed));
      for (const [id, at] of Object.entries(baseline.spots[seed])) if (picked.get(id)?.at.join() !== at.join()) problems.push(`seed ${seed}: ${id} moved from ${at} to ${picked.get(id)?.at}`);
    }
    const quarters = new Set<string>();
    const fixed: { id: string; at: V2 }[] = [
      ...Object.entries(PLACES).map(([id, place]) => ({ id, at: place.at as V2 })), ...RESTS, ...MOORINGS.map((mooring) => ({ id: mooring.id, at: mooring.at })),
      ...MARKS.filter((mark) => mark.kind === 'near').map((mark) => ({ id: mark.id, at: mark.at })), { id: 'the chest', at: CHEST.at }, { id: 'the bell', at: BELL.at },
    ];
    let spotClear = Infinity, placeClear = Infinity, axisClear = Infinity, spotCount = 0;
    for (const member of CREW) {
      const item = ITEMS.find((entry) => entry.id === member.id);
      if (!member.name || !member.job || !member.fate) problems.push(`${member.id} lacks a name, a job or a fate`);
      if (!item) {
        problems.push(`${member.id} is not a hidden thing`);
        continue;
      }
      if (kindOf(item) !== 'story' || holdable(item)) problems.push(`${item.id} is not a story thing, or can be held`);
      if (RECIPES.some((recipe) => recipe.inputs.includes(item.id) || recipe.output === item.id)) problems.push(`${item.id} is in a recipe`);
      if (!isThreadThing(item.id)) problems.push(`${item.id} is not marked as a thread thing`);
      if (item.spots.length < 2) problems.push(`${item.id} has ${item.spots.length} spots (needs 2)`);
      const own = new Set(item.spots.map((spot) => `${Math.sign(spot.at[0])},${Math.sign(spot.at[1])}`));
      if (own.size !== 1) problems.push(`${item.id}'s spots are not all in one quarter`);
      for (const quarter of own) quarters.add(quarter);
      for (const spot of item.spots) {
        spotCount++;
        const axis = Math.min(Math.abs(spot.at[0]), Math.abs(spot.at[1]));
        axisClear = Math.min(axisClear, axis);
        if (axis < AXIS_CLEAR) problems.push(`${item.id} spot ${spot.at} is ${axis} m from an axis (needs ${AXIS_CLEAR} m)`);
        for (const other of ITEMS.filter((entry) => entry.id !== item.id)) {
          for (const otherSpot of other.spots) {
            const d = distance(spot.at as V2, otherSpot.at as V2);
            spotClear = Math.min(spotClear, d);
            if (d < SPOT_CLEAR) problems.push(`${item.id} spot ${spot.at} is ${d.toFixed(1)} m from a ${other.id} spot (needs ${SPOT_CLEAR} m)`);
          }
        }
        for (const place of fixed) {
          const d = distance(spot.at as V2, place.at);
          placeClear = Math.min(placeClear, d);
          if (d < PLACE_CLEAR) problems.push(`${item.id} spot ${spot.at} is ${d.toFixed(1)} m from ${place.id} (needs ${PLACE_CLEAR} m)`);
        }
      }
      const collected = collectItem({ ...start('easy'), equipped: 'sword', found: ['sword'] }, item.id).save;
      if (collected.equipped !== 'sword') problems.push(`picking up ${item.id} changed what is in the hand`);
    }
    if (quarters.size !== 4) problems.push(`the crew's things lie in ${quarters.size} quarters of the island, not four`);
    for (const item of ITEMS) for (const spot of item.spots) if (distance(BELL.at, spot.at as V2) < PLACE_CLEAR) problems.push(`the bell is under ${PLACE_CLEAR} m from a ${item.id} spot`);
    const bellFromStand = distance(BELL.at, PLACES.signalStand.at);
    if (bellFromStand > BELL_NEAR || bellFromStand < PLACE_CLEAR) problems.push(`the bell is ${bellFromStand.toFixed(1)} m from the signal stand (needs ${PLACE_CLEAR} to ${BELL_NEAR} m)`);
    const confession = thing('confession');
    if (!confession || kindOf(confession) !== 'story' || holdable(confession) || !isThreadThing('confession') || RECIPES.some((recipe) => recipe.inputs.includes('confession') || recipe.output === 'confession')) problems.push('the confession is not a story thing that cannot be held or joined');
    if (HIDDEN_WEAPONS.length !== 7) problems.push(`${HIDDEN_WEAPONS.length} hidden weapons, not 7`);
    // the walk's hand-over check (S36) picks up the hidden thing farthest from the first stone on seed 1: a crew find
    // there would open its page over the arrow, so something else must lie strictly farther
    const first = pickSpots(1);
    const far = (id: string) => distance(PLACES.stone1.at, first.get(id)!.at as V2);
    const farthestCrew = Math.max(...CREW.map((member) => far(member.id)));
    const farthestOther = Math.max(...ITEMS.slice(0, EARLIER).map((item) => far(item.id)));
    if (farthestOther <= farthestCrew) problems.push(`seed 1: a crew find is the hidden thing farthest from the first stone (${farthestCrew.toFixed(0)} m against ${farthestOther.toFixed(0)} m)`);
    return `${CREW.length} crew finds appended after ${EARLIER} things (kind story, not holdable, in no recipe), ${spotCount} spots, one quarter each and ${quarters.size} quarters; nearest other thing's spot ${spotClear.toFixed(1)} m (needs ${SPOT_CLEAR}), nearest fixed place ${placeClear.toFixed(1)} m (needs ${PLACE_CLEAR}), nearest axis ${axisClear} m (needs ${AXIS_CLEAR}); the bell is ${bellFromStand.toFixed(1)} m from the signal stand (at most ${BELL_NEAR}); the first ${EARLIER} things' spots equal the baseline for ${seeds.length} seeds; ${HIDDEN_WEAPONS.length} weapons; seed 1: farthest crew find ${farthestCrew.toFixed(0)} m from the first stone, farthest other thing ${farthestOther.toFixed(0)} m`;
  });

  // ---- S63: the bell's code is fair on every seed, and each difficulty's clues give it
  criterion('S63', (problems) => {
    const SEEDS = 200, MIN_CODES = 20;
    const codes = new Set<string>();
    let mostSentences = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const order = watchOrder(seed), counts = bellCounts(seed), code = bellCode(seed);
      if ([...order].sort().join() !== '0,1,2,3') problems.push(`seed ${seed}: the watch order ${order} is not the four crew`);
      if ([...counts].sort().join() !== '1,2,3,4') problems.push(`seed ${seed}: the bell counts ${counts} are not 1 to 4, each once`);
      if (code.join() !== order.map((member) => counts[member]).join()) problems.push(`seed ${seed}: the code is not the counts in watch order`);
      if (code.join() === '1,2,3,4') problems.push(`seed ${seed}: the code is 1-2-3-4`);
      if ([...code].sort().join() !== [...BELL_CHOICES].sort().join()) problems.push(`seed ${seed}: the code cannot be set with the bell's buttons`);
      codes.add(code.join(''));
      // Hard: three name whom they woke and one woke nobody; exactly one of the 24 orders fits, and it is the dealt one
      const clues = CREW.map((_, member) => crewClue(seed, member));
      if (clues.filter((clue) => clue.woke === null).length !== 1) problems.push(`seed ${seed}: not exactly one clue ends at morning`);
      const fitting = orders.filter((candidate) => candidate.every((member, watch) => clues[member].woke === (candidate[watch + 1] ?? null)));
      if (fitting.length !== 1 || fitting[0].join() !== order.join()) problems.push(`seed ${seed}: ${fitting.length} of ${orders.length} orders fit Hard's clues`);
      else if (fitting[0].map((member) => clues[member].bells).join() !== code.join()) problems.push(`seed ${seed}: Hard's clues do not give the code`);
      CREW.forEach((member, index) => {
        const clue = clues[index];
        const easy = clueLine(seed, index, 'easy'), hard = clueLine(seed, index, 'hard');
        const ordinal = ['first', 'second', 'third', 'fourth'][clue.watch - 1];
        if (!easy.includes(`${ordinal} watch`) || !new RegExp(`\\b${clue.bells} bells?\\b`).test(easy)) problems.push(`seed ${seed}: ${member.id}'s Easy clue does not state its watch and bells: ${easy}`);
        if (!new RegExp(`\\b${clue.bells} bells?\\b`).test(hard) || /watch/.test(hard) || !hard.includes(clue.woke === null ? 'morning' : CREW[clue.woke].name)) problems.push(`seed ${seed}: ${member.id}'s Hard clue is wrong: ${hard}`);
        for (const difficulty of ['easy', 'hard'] as const) {
          const page = findPage(seed, member.id, difficulty)!;
          if (!page.text.includes(clueLine(seed, index, difficulty).slice(0, -1)) || !page.text.includes(member.name) || !page.title || !page.heading) problems.push(`seed ${seed}: ${member.id}'s ${difficulty} page lacks its clue, name or title`);
        }
        const sentences = (findPage(seed, member.id, 'easy')!.text.match(/[.!?]"?(\s|$)/g) ?? []).length;
        mostSentences = Math.max(mostSentences, sentences);
        if (sentences > 2) problems.push(`seed ${seed}: ${member.id}'s Easy page is ${sentences} sentences`);
      });
      const easyLines = bellLines({ ...withCrew(start('easy')), seed }), hardLines = bellLines({ ...withCrew(start('hard')), seed });
      if (easyLines.length !== 4 || easyLines.some((line, watch) => !line.includes(CREW[order[watch]].name) || !new RegExp(`\\b${code[watch]} bells?\\b`).test(line))) problems.push(`seed ${seed}: Easy's bell page does not show the order to copy`);
      if (hardLines.length !== 4 || hardLines.some((line, index) => !line.includes(clueLine(seed, index, 'hard').slice(0, -1)))) problems.push(`seed ${seed}: Hard's bell page does not show the four clues`);
    }
    if (codes.size < MIN_CODES) problems.push(`only ${codes.size} different codes over ${SEEDS} seeds (needs ${MIN_CODES})`);
    const frightening = threadText(1).filter((text) => FRIGHTENING.some((word) => new RegExp(`\\b${word}\\b`, 'i').test(text)));
    for (const text of frightening) problems.push(`a frightening word in: ${text}`);
    return `${SEEDS} seeds: the watch order is a permutation of the ${CREW.length} crew, the bell counts are 1 to 4 each once, no code is 1-2-3-4, ${codes.size} different codes (needs ${MIN_CODES}); Hard's clues (three woke someone, one woke nobody) fit exactly 1 of ${orders.length} orders, the dealt one, on every seed; Easy's clue states its watch and bells; Easy find pages are at most ${mostSentences} sentences (limit 2); none of ${threadText(1).length} lines of thread text holds one of ${FRIGHTENING.length} frightening words`;
  });

  // ---- S64: the bell refuses without loss, gives the confession once, and never touches the keeper's log
  criterion('S64', (problems) => {
    const lines: string[] = [];
    for (const difficulty of ['easy', 'hard'] as const) {
      const fresh = start(difficulty);
      const code = bellCode(fresh.seed);
      for (let known = 0; known < CREW.length; known++) {
        const save = withCrew(fresh, known);
        for (const attempt of [undefined, code]) {
          const outcome = ringBell(save, attempt);
          if (outcome.save !== save || outcome.ok || outcome.choose || outcome.line !== needCrewLine(known) || outcome.gave.length) problems.push(`${difficulty}: with ${known} finds the bell did not refuse with its line`);
        }
        if (known && !needCrewLine(known).includes(`${known} of the 4`)) problems.push(`the line for ${known} finds does not say how many are known`);
      }
      if (new Set([0, 1, 2, 3].map(needCrewLine)).size !== 4) problems.push('the lines for 0 to 3 finds are not all different');
      const ready = withCrew(fresh);
      const ask = ringBell(ready);
      if (ask.save !== ready || ask.ok || !ask.choose || ask.line !== BELL_LINES.choose) problems.push(`${difficulty}: with four finds the bell did not ask for the watches`);
      let wrongs = 0;
      for (const candidate of orders) {
        const attempt = candidate.map((value) => value + 1);
        if (attempt.join() === code.join()) continue;
        wrongs++;
        const outcome = ringBell(ready, attempt);
        if (outcome.save !== ready || outcome.ok || outcome.choose || outcome.line !== BELL_LINES.wrong) problems.push(`${difficulty}: the wrong order ${attempt} was not refused with its own line`);
      }
      for (const attempt of [[], code.slice(0, 3), [...code, 1]]) if (ringBell(ready, attempt).save !== ready) problems.push(`${difficulty}: a code of ${attempt.length} bells changed the save`);
      const rung = ringBell(ready, code);
      if (!rung.ok || rung.gave.join() !== 'confession' || rung.save.made.filter((id) => id === 'confession').length !== 1 || rung.save.step !== ready.step) problems.push(`${difficulty}: the right order did not give the confession once and leave the step alone`);
      const { made: _made, ...restBefore } = ready;
      const { made: _madeAfter, ...restAfter } = rung.save;
      if (JSON.stringify(restBefore) !== JSON.stringify(restAfter)) problems.push(`${difficulty}: ringing the right order changed more than the bag`);
      for (const attempt of [undefined, code]) {
        const again = ringBell(rung.save, attempt);
        if (again.save !== rung.save || again.ok || again.line !== BELL_LINES.toldAll) problems.push(`${difficulty}: a second ring gave something or did not say the bell has told all`);
      }
      if (!has(rung.save).includes('confession') || has(rung.save).filter((id) => holdable(thing(id)!)).length) problems.push(`${difficulty}: the confession is not in the bag, or something can be held`);
      // the log, played to its end: with the thread untouched (S2 does this too), with it finished first, and finished last
      const untouched = finishLog(fresh, problems, `${difficulty}, thread untouched`);
      if (crewFound(untouched) || untouched.made.includes('confession')) problems.push(`${difficulty}: the log gave a thread thing`);
      const first = finishLog(rung.save, problems, `${difficulty}, thread finished first`);
      if (first.step !== untouched.step || !first.made.includes('confession')) problems.push(`${difficulty}: the log ends differently with the thread finished first`);
      const last = ringBell(withCrew(untouched), bellCode(untouched.seed));
      if (!last.ok || last.save.step !== untouched.step) problems.push(`${difficulty}: the thread cannot be finished after the log`);
      // every thread page the player has can be read again; none before it is had
      if (threadPage(ready, 'confession') || threadPage(fresh, CREW[0].id) || threadPage(rung.save, 'confession')?.text !== confessionPage(rung.save.seed, difficulty).text || !confessionPage(rung.save.seed, difficulty).text.startsWith(CONFESSION.text) || CREW.some((member) => !threadPage(rung.save, member.id))) problems.push(`${difficulty}: a thread page is readable too early, or not readable once had`);
      lines.push(`${difficulty}: 0 to 3 finds refuse with the same save and a line saying how many are known; four finds ask for the watches; all ${wrongs} wrong orders refuse with the same save and "${BELL_LINES.wrong}"; the right order (${code.join('-')}) adds the confession once, step unchanged; a second ring gives nothing ("${BELL_LINES.toldAll}"); the log finishes at step ${untouched.step} with the thread untouched, finished first, and finished after`);
    }
    return lines.join('. ');
  });

  // ---- S65: the questions page is data: what is asked, what is known so far, what is answered
  criterion('S65', (problems) => {
    if (QUESTIONS.length !== 5 || QUESTIONS.map((question) => question.id).join() !== 'gifts,ship,keeper,follower,coat') problems.push(`the questions are ${QUESTIONS.map((question) => question.id)}, not gifts, ship, keeper, follower, coat`);
    const fresh = start('easy');
    const atStart = questionsView(fresh);
    if (atStart.length !== 1 || atStart[0].id !== 'gifts' || atStart[0].answered || atStart[0].answer !== null) problems.push('a fresh save does not show one open question, the gifts');
    // the first question, along the whole log
    const trail = playThrough('easy', problems);
    const shelterDone = STEPS.findIndex((step) => step.id === 'shelter') + 1;
    let facts = 0;
    for (const save of trail) {
      const view = questionsView(save);
      const gifts = view.find((question) => question.id === 'gifts')!;
      if (view.length !== 1 || !gifts) problems.push(`step ${save.step}: the log alone shows ${view.length} questions`);
      if (gifts.answered !== save.step >= shelterDone || (gifts.answer !== null) !== gifts.answered) problems.push(`step ${save.step}: the gifts question is ${gifts.answered ? '' : 'not '}answered`);
      if (gifts.known.length < facts) problems.push(`step ${save.step}: a known fact was lost`);
      facts = gifts.known.length;
    }
    if (facts < 2) problems.push(`the log adds only ${facts} facts to the first question`);
    // the ship's question: one fact for each find, in any order of finding
    for (let known = 1; known <= CREW.length; known++) {
      const found = [...CREW].reverse().slice(0, known);
      const save = found.reduce((next, member) => collectItem(next, member.id).save, fresh);
      const ship = questionsView(save).find((question) => question.id === 'ship');
      if (!ship || ship.answered || ship.answer !== null || ship.known.length !== known) problems.push(`${known} finds: the ship's question does not show ${known} facts, unanswered`);
      else {
        if (ship.crew?.filter((row) => row.found).length !== known || ship.crew.length !== CREW.length) problems.push(`${known} finds: the crew rows do not show ${known} of ${CREW.length}`);
        if (found.some((member) => !ship.known.some((fact) => fact.includes(member.name) && fact.includes(member.fate)))) problems.push(`${known} finds: a found sailor's fate is not told`);
        if (ship.crew?.some((row) => !row.found && !row.hint)) problems.push(`${known} finds: a sailor still hidden has no hint`);
        if (ship.reads.length) problems.push(`${known} finds: the confession is offered before the bell`);
      }
      if (questionsView(save).some((question) => question.id === 'coat')) problems.push(`${known} finds: the third question shows before the bell`);
    }
    const told = ringBell(withCrew(fresh), bellCode(fresh.seed)).save;
    const everything = finishLog(told, problems, 'questions');
    for (const [label, save] of [['after the bell', told], ['with the log finished too', everything], ['a hand-made save with the confession and no finds', { ...fresh, made: ['confession'] }]] as [string, SaveData][]) {
      const view = questionsView(save);
      const ship = view.find((question) => question.id === 'ship'), coat = view.find((question) => question.id === 'coat');
      if (!ship?.answered || !ship.answer) problems.push(`${label}: the ship's question is not answered`);
      else {
        for (const name of [CAPTAIN, SHIP.replace(/^the /, ''), 'seal coat', ...CREW.map((member) => member.name)]) if (!ship.answer.includes(name)) problems.push(`${label}: the answer does not name ${name}`);
        if (ship.reads.map((read) => read.id).join() !== 'confession') problems.push(`${label}: the confession cannot be read again`);
      }
      if (!coat || coat.answered || coat.answer !== null || !coat.untold) problems.push(`${label}: the third question is not open and marked as not yet told`);
    }
    if (!CONFESSION.text.includes(CAPTAIN) || !CONFESSION.text.includes(SHIP) || !CONFESSION.text.includes('seal coat') || !/must go back/.test(CONFESSION.text)) problems.push('the confession does not name the captain, the ship and the coat, or say it must go back');
    // nothing on the page gives a code away: no figure and no word for a watch or a count
    const NUMBER_WORDS = /\d|\b(one|two|three|four|first|second|third|fourth|once|twice)\b/i;
    const shown = [...QUESTIONS.flatMap((question) => [question.title, question.answer, ...question.known(everything)]), ...CREW.map((member) => member.fate), ...CREW.map((member) => member.job)];
    for (const text of shown) if (NUMBER_WORDS.test(text)) problems.push(`a number in the questions page's text: ${text}`);
    return `${QUESTIONS.length} questions (${QUESTIONS.map((question) => question.id).join(', ')}); a fresh save shows one, open; the first gains ${facts} facts along the log and is answered once the shelter step (${shelterDone}) is done; each crew find adds one fact to the ship's question (1 to ${CREW.length} checked); the bell's answer names ${CAPTAIN}, ${SHIP}, the seal coat and all ${CREW.length} crew (five names) and lets the confession be read again; the third question opens then, is never answered and is marked as not yet told, also on a hand-made save with the confession and no finds; ${shown.length} lines of question and fate text hold no figure and no number word`;
  });

  // ================= the keeper's thread (S73 to S76)
  const walkItems = ITEMS.filter((item) => WALK_FINDS.some((find) => find.id === item.id));
  const withWalk = (save: SaveData, count = WALK_FINDS.length): SaveData => WALK_FINDS.slice(0, count).reduce((next, find) => collectItem(next, find.id).save, save);
  const withTable = (save: SaveData): SaveData => readSlate(withWalk(save)).save;
  const sentencesIn = (text: string) => (text.match(/[.!?]"?(\s|$)/g) ?? []).length;
  /** every line of text the keeper's thread can show, for the checks on wording */
  const keeperText = (seed: number) => [
    ...WALK_FINDS.flatMap((find) => [find.name, find.walk, find.look, find.page, walkFindPage(seed, find.id, 'easy')!.text, walkFindPage(seed, find.id, 'hard')!.text]),
    ...walkItems.flatMap((item) => [item.name, item.blurb, ...item.spots.map((spot) => spot.clue)]),
    ...LINE_HOLDERS.flatMap((_, holder) => [tideLine(seed, holder, 'easy'), tideLine(seed, holder, 'hard')]),
    slatePage(seed, 'easy').text, slatePage(seed, 'hard').text, KEEPER_NOTE.heading, KEEPER_NOTE.title, KEEPER_NOTE.text, ...Object.values(POST_LINES), ...Object.values(KEEPER_QUESTION),
  ];

  // ---- S73: the keeper's last walk is data, in order from the lighthouse to the post, clear of everything, and moves nothing older
  criterion('S73', (problems) => {
    const EARLIER = 21, SPOT_CLEAR = 8, PLACE_CLEAR = 6, USE_CLEAR = 5.5, LAST_NEAR = 60, SLATE_NEAR = 20, WEST = -740;
    const ids = [...ITEMS.map((item) => item.id), ...MADE.map((made) => made.id)];
    if (new Set(ids).size !== ids.length) problems.push('two things share an id');
    if (WALK_FINDS.length !== 3 || ITEMS.length !== 25 || ITEMS.slice(EARLIER, EARLIER + WALK_FINDS.length).map((item) => item.id).join() !== WALK_FINDS.map((find) => find.id).join()) problems.push('the three walk finds are not hidden things 21 to 23, in walk order');
    const baselinePath = join(ROOT, 'scripts/baselines/spots-21.json');
    if (!existsSync(baselinePath)) {
      problems.push(`baseline file missing: ${baselinePath}`);
      return '';
    }
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as { ids: string[]; spots: Record<string, Record<string, V2>> };
    if (ITEMS.slice(0, EARLIER).map((item) => item.id).join() !== baseline.ids.join()) problems.push('the first 21 hidden things are not the baseline\'s, in order');
    const seeds = Object.keys(baseline.spots);
    if (seeds.length !== 200) problems.push(`the baseline holds ${seeds.length} seeds, not 200`);
    for (const seed of seeds) {
      const picked = pickSpots(Number(seed));
      if (Object.keys(baseline.spots[seed]).length !== baseline.ids.length) problems.push(`seed ${seed}: the baseline holds ${Object.keys(baseline.spots[seed]).length} things, not ${baseline.ids.length}`);
      for (const [id, at] of Object.entries(baseline.spots[seed])) if (picked.get(id)?.at.join() !== at.join()) problems.push(`seed ${seed}: ${id} moved from ${at} to ${picked.get(id)?.at}`);
    }
    // every place a player uses: nothing new may crowd one
    const used: { id: string; at: V2 }[] = [
      ...Object.entries(PLACES).map(([id, place]) => ({ id, at: place.at as V2 })), ...RESTS, ...MOORINGS.map((mooring) => ({ id: mooring.id, at: mooring.at })),
      ...MARKS.map((mark) => ({ id: mark.id, at: mark.at })), { id: 'the chest', at: CHEST.at }, { id: 'the bell', at: BELL.at }, { id: 'the slate', at: SLATE.at }, { id: 'the post', at: POST.at },
    ];
    const lighthouse = LIGHTHOUSE.p as V2;
    let spotClear = Infinity, placeClear = Infinity, fewestSpots = Infinity, lastFar = 0;
    WALK_FINDS.forEach((find, index) => {
      const item = ITEMS.find((entry) => entry.id === find.id);
      if (!find.name || !find.walk || !find.look || !find.page) problems.push(`${find.id} lacks a name or its lines`);
      if (!item) {
        problems.push(`${find.id} is not a hidden thing`);
        return;
      }
      if (kindOf(item) !== 'story' || holdable(item)) problems.push(`${item.id} is not a story thing, or can be held`);
      if (RECIPES.some((recipe) => recipe.inputs.includes(item.id) || recipe.output === item.id)) problems.push(`${item.id} is in a recipe`);
      if (!isThreadThing(item.id) || !isKeeperThing(item.id)) problems.push(`${item.id} is not marked as a thread thing`);
      fewestSpots = Math.min(fewestSpots, item.spots.length);
      if (item.spots.length < 2) problems.push(`${item.id} has ${item.spots.length} spots (needs 2)`);
      const before = index ? ITEMS.find((entry) => entry.id === WALK_FINDS[index - 1].id) : undefined;
      for (const spot of item.spots) {
        const at = spot.at as V2;
        for (const earlier of before?.spots ?? []) {
          if (distance(at, lighthouse) <= distance(earlier.at as V2, lighthouse)) problems.push(`${item.id} spot ${at} is no farther from the lighthouse than ${before!.id} spot ${earlier.at}`);
          if (distance(at, POST.at) >= distance(earlier.at as V2, POST.at)) problems.push(`${item.id} spot ${at} is no nearer the post than ${before!.id} spot ${earlier.at}`);
        }
        if (index === WALK_FINDS.length - 1) {
          lastFar = Math.max(lastFar, distance(at, POST.at));
          if (distance(at, POST.at) > LAST_NEAR) problems.push(`${item.id} spot ${at} is ${distance(at, POST.at).toFixed(0)} m from the post (at most ${LAST_NEAR} m)`);
        }
        for (const other of ITEMS.filter((entry) => entry.id !== item.id)) {
          for (const otherSpot of other.spots) {
            const d = distance(at, otherSpot.at as V2);
            spotClear = Math.min(spotClear, d);
            if (d < SPOT_CLEAR) problems.push(`${item.id} spot ${at} is ${d.toFixed(1)} m from a ${other.id} spot (needs ${SPOT_CLEAR} m)`);
          }
        }
        for (const place of used) {
          const d = distance(at, place.at);
          placeClear = Math.min(placeClear, d);
          if (d < PLACE_CLEAR) problems.push(`${item.id} spot ${at} is ${d.toFixed(1)} m from ${place.id} (needs ${PLACE_CLEAR} m)`);
        }
      }
      const collected = collectItem({ ...start('easy'), equipped: 'sword', found: ['sword'] }, item.id).save;
      if (collected.equipped !== 'sword') problems.push(`picking up ${item.id} changed what is in the hand`);
    });
    for (const id of [...SLATE.gives, ...POST.gives]) {
      const made = thing(id);
      if (!made || kindOf(made) !== 'story' || holdable(made) || !isThreadThing(id) || RECIPES.some((recipe) => recipe.inputs.includes(id) || recipe.output === id)) problems.push(`${id} is not a story thing that cannot be held or joined`);
    }
    if (HIDDEN_WEAPONS.length !== 7) problems.push(`${HIDDEN_WEAPONS.length} hidden weapons, not 7`);
    const bench = RESTS.find((rest) => rest.id === 'keeperBench')!;
    const slateFromBench = distance(SLATE.at, bench.at);
    if (slateFromBench > SLATE_NEAR) problems.push(`the slate is ${slateFromBench.toFixed(1)} m from the keeper's bench (at most ${SLATE_NEAR} m)`);
    if (!(POST.at[0] < WEST)) problems.push(`the post at x ${POST.at[0]} is not west of ${WEST}`);
    let useClear = Infinity;
    for (const [name, at] of [['the slate', SLATE.at], ['the post', POST.at]] as [string, V2][]) {
      for (const place of used.filter((entry) => entry.id !== name)) {
        const d = distance(at, place.at);
        useClear = Math.min(useClear, d);
        if (d < USE_CLEAR) problems.push(`${name} is ${d.toFixed(1)} m from ${place.id} (needs ${USE_CLEAR} m)`);
      }
      for (const item of ITEMS) for (const spot of item.spots) if (distance(at, spot.at as V2) < PLACE_CLEAR) problems.push(`${name} is under ${PLACE_CLEAR} m from a ${item.id} spot`);
    }
    for (const difficulty of ['easy', 'hard'] as const) if (!/\bpost\b/.test(slatePage(1, difficulty).text) || !/\bwest beach\b/.test(slatePage(1, difficulty).text)) problems.push(`the slate's ${difficulty} page does not say the post is on the west beach`);
    return `${WALK_FINDS.length} walk finds as hidden things ${EARLIER} to ${EARLIER + WALK_FINDS.length - 1} of ${ITEMS.length} (kind story, not holdable, in no recipe), fewest spots ${fewestSpots} (needs 2), each later find farther from the lighthouse and nearer the post; the last find's farthest spot is ${lastFar.toFixed(1)} m from the post (at most ${LAST_NEAR}); nearest other thing's spot ${spotClear.toFixed(1)} m (needs ${SPOT_CLEAR}), nearest use place ${placeClear.toFixed(1)} m (needs ${PLACE_CLEAR}); the first ${EARLIER} things lie where the tracked baseline has them for ${seeds.length} seeds; the slate is ${slateFromBench.toFixed(1)} m from the keeper's bench (at most ${SLATE_NEAR}), the post at x ${POST.at[0]} (west of ${WEST}), slate and post at least ${useClear.toFixed(1)} m from every other use place (needs ${USE_CLEAR}); the slate's page names the post on the west beach on both difficulties; ${HIDDEN_WEAPONS.length} weapons`;
  });

  // ---- S74: the tide is fair, and its table can be worked out
  criterion('S74', (problems) => {
    const SEEDS = 200, MIN_EACH = 20, MIN_TABLES = 20, NOTE_SENTENCES = 8;
    // the parts cover the day once
    for (let quarter = 0; quarter < 96; quarter++) {
      const hour = quarter / 4;
      const inside = TIDE_PARTS.filter((part) => (part.from < part.to ? hour >= part.from && hour < part.to : hour >= part.from || hour < part.to));
      if (inside.length !== 1 || TIDE_PARTS[partAt(hour)] !== inside[0]) problems.push(`hour ${hour} is in ${inside.length} parts of the day`);
    }
    if (partAt(24) !== partAt(0)) problems.push('hour 24 is not hour 0');
    TIDE_PARTS.forEach((part, index) => {
      if (partAt(part.wait) !== index) problems.push(`${part.id}'s wait hour ${part.wait} is not inside it`);
    });
    if (TIDE_PARTS[0].wait !== REST_UNTIL.morning || TIDE_PARTS[3].wait !== REST_UNTIL.night) problems.push('morning and night are not waited for as a rest waits for them');
    const lowIn = [0, 0, 0, 0], tables = new Set<string>();
    let mostSentences = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const marks = tideMarks(seed);
      if ([...marks].sort().join() !== '1,2,3,4') problems.push(`seed ${seed}: the marks are ${marks}`);
      tables.add(marks.join());
      lowIn[marks.indexOf(1)]++;
      for (let quarter = 0; quarter <= 96; quarter++) {
        const hour = quarter / 4;
        if (tideMark(seed, hour) !== marks[partAt(hour)]) problems.push(`seed ${seed}: hour ${hour} shows mark ${tideMark(seed, hour)}`);
        if (lowWater(seed, hour) !== (tideMark(seed, hour) === 1)) problems.push(`seed ${seed}: low water is wrong at hour ${hour}`);
      }
      // Hard: no line states a mark; the three steps fit one table only, the dealt one
      const steps = [1, 2, 3].map((holder) => tideClue(seed, holder, 'hard'));
      const slate = tideClue(seed, 0, 'hard');
      if (slate.mark !== null || slate.step !== null || steps.some((clue, index) => clue.mark !== null || clue.step === null || clue.part !== index + 1)) problems.push(`seed ${seed}: a Hard line states a mark, or a find's line has no step`);
      const fits = orders.map((order) => order.map((value) => value + 1)).filter((table) => steps.every((clue) => table[clue.part] - table[clue.part - 1] === clue.step));
      if (fits.length !== 1 || fits[0].join() !== marks.join()) problems.push(`seed ${seed}: Hard's steps fit ${fits.length} tables`);
      LINE_HOLDERS.forEach((_, holder) => {
        const easy = tideClue(seed, holder, 'easy'), easyLine = tideLine(seed, holder, 'easy'), hardLine = tideLine(seed, holder, 'hard');
        if (easy.part !== holder || easy.mark !== marks[holder] || !easyLine.includes(TIDE_PARTS[holder].name) || !new RegExp(`\\bmark ${marks[holder]}\\b`).test(easyLine)) problems.push(`seed ${seed}: the Easy line ${holder} does not state its part and mark: ${easyLine}`);
        if (holder && /\bmark \d/.test(hardLine)) problems.push(`seed ${seed}: the Hard line ${holder} states a mark: ${hardLine}`);
        if (holder && !new RegExp(`\\b${Math.abs(marks[holder] - marks[holder - 1])} marks?\\b`).test(hardLine)) problems.push(`seed ${seed}: the Hard line ${holder} does not state its step: ${hardLine}`);
        if (holder && !new RegExp(`\\b${marks[holder] > marks[holder - 1] ? 'rises' : 'falls'}\\b`).test(hardLine)) problems.push(`seed ${seed}: the Hard line ${holder} does not say which way the water goes: ${hardLine}`);
      });
      WALK_FINDS.forEach((find, index) => {
        for (const difficulty of ['easy', 'hard'] as const) {
          const page = walkFindPage(seed, find.id, difficulty)!;
          if (!page.text.includes(tideLine(seed, index + 1, difficulty).slice(0, -1)) || !page.title || !page.heading) problems.push(`seed ${seed}: ${find.id}'s ${difficulty} page lacks its line or title`);
        }
        const sentences = sentencesIn(walkFindPage(seed, find.id, 'easy')!.text);
        mostSentences = Math.max(mostSentences, sentences);
        if (sentences > 2) problems.push(`seed ${seed}: ${find.id}'s Easy page is ${sentences} sentences`);
      });
      for (const difficulty of ['easy', 'hard'] as const) {
        const lines = postLines({ ...withTable(start(difficulty)), seed });
        if (lines.length !== 4) problems.push(`seed ${seed}: the post's ${difficulty} page shows ${lines.length} lines`);
        if (difficulty === 'easy' && (lines.filter((line) => /lowest/.test(line)).length !== 1 || !/lowest/.test(lines[marks.indexOf(1)]) || lines.some((line, part) => !line.includes(`mark ${marks[part]}`)))) problems.push(`seed ${seed}: the post's Easy page does not show the table and its lowest part`);
        if (difficulty === 'hard' && lines.some((line, holder) => !line.includes(tideLine(seed, holder, 'hard').slice(0, -1)))) problems.push(`seed ${seed}: the post's Hard page does not show the four lines`);
      }
    }
    if (Math.min(...lowIn) < MIN_EACH) problems.push(`low water falls in the parts ${lowIn} times (each needs ${MIN_EACH})`);
    if (tables.size < MIN_TABLES) problems.push(`only ${tables.size} different tables (needs ${MIN_TABLES})`);
    const noteSentences = sentencesIn(KEEPER_NOTE.text);
    if (!KEEPER_NOTE.text.includes('seal coat') || !/\brocks\b/.test(KEEPER_NOTE.text) || !/did not get back/.test(KEEPER_NOTE.text) || noteSentences > NOTE_SENTENCES) problems.push('the note does not name the seal coat and the rocks, say the keeper did not get back, or is too long');
    const frightening = keeperText(1).filter((text) => FRIGHTENING.some((word) => new RegExp(`\\b${word}\\b`, 'i').test(text)));
    if (frightening.length) problems.push(`frightening words in: ${frightening.join(' | ')}`);
    return `${SEEDS} seeds: the marks are 1 to 4 each once; every quarter hour of the day lies in exactly 1 of ${TIDE_PARTS.length} parts and shows that part's mark; each wait hour is inside its part; low water falls in the parts ${lowIn.join(', ')} times (smallest ${Math.min(...lowIn)}, needs ${MIN_EACH}); ${tables.size} different tables (needs ${MIN_TABLES}); Hard's lines state no mark and their three steps fit exactly 1 of ${orders.length} tables, the dealt one, on every seed; Easy lines state part and mark; the longest Easy find page is ${mostSentences} sentences (at most 2); the note is ${noteSentences} sentences (at most ${NOTE_SENTENCES}) and names the seal coat and the rocks; no frightening word in ${keeperText(1).length} texts`;
  });

  // ---- S75: the slate and the post refuse without loss, give once, and never touch the log or the bell
  criterion('S75', (problems) => {
    const lines: string[] = [];
    for (const difficulty of ['easy', 'hard'] as const) {
      const fresh = start(difficulty);
      const marks = tideMarks(fresh.seed), low = marks.indexOf(1);
      const hours = [0, 3.75, 6.5, 12, 17.5, 20.5, 23.75];
      // fewer than four lines: the reading, how many are known, the way to the slate, and no wait
      for (let known = 0; known < LINE_HOLDERS.length; known++) {
        const save = known === 0 ? fresh : readSlate(withWalk(fresh, known - 1)).save;
        if (linesKnown(save) !== known) problems.push(`${difficulty}: a save meant to know ${known} lines knows ${linesKnown(save)}`);
        for (const hour of hours) {
          for (const wait of [undefined, low]) {
            const outcome = readPost(save, hour, wait);
            if (outcome.save !== save || outcome.ok || outcome.choose || outcome.gave.length || outcome.hour !== null) problems.push(`${difficulty}: with ${known} lines the post did not just tell its reading`);
            if (!outcome.line.startsWith(postReading(save.seed, hour)) || !outcome.line.includes(`${known} of the 4`) || !outcome.line.includes(POST_LINES.slate)) problems.push(`${difficulty}: with ${known} lines the post's line lacks the reading, the count or the way to the slate: ${outcome.line}`);
          }
        }
      }
      for (const hour of hours) if (!postReading(fresh.seed, hour).includes(TIDE_PARTS[partAt(hour)].id) || !postReading(fresh.seed, hour).includes(`mark ${tideMark(fresh.seed, hour)}`)) problems.push(`${difficulty}: the reading at hour ${hour} does not name the part and its mark`);
      // finds alone, without the slate, are three lines
      if (linesKnown(withWalk(fresh)) !== 3 || readPost(withWalk(fresh), 12).choose) problems.push(`${difficulty}: the finds without the slate open the post's page`);
      // the slate
      const slate = readSlate(fresh);
      if (slate.gave.join() !== 'tideTable' || slate.save.made.filter((id) => id === 'tideTable').length !== 1 || slate.save.step !== fresh.step || slate.save.found !== fresh.found) problems.push(`${difficulty}: the slate did not give its table once`);
      const slateAgain = readSlate(slate.save);
      if (slateAgain.save !== slate.save || slateAgain.gave.length || slateAgain.page.text !== slate.page.text) problems.push(`${difficulty}: a second read of the slate changed the save or the page`);
      // four lines
      const ready = withTable(fresh);
      const ask = readPost(ready, 12);
      if (ask.save !== ready || ask.ok || !ask.choose || ask.hour !== null || ask.line !== postReading(ready.seed, 12)) problems.push(`${difficulty}: with four lines the post did not ask which part to wait for`);
      let wrongs = 0;
      TIDE_PARTS.forEach((part, index) => {
        if (index === low) return;
        wrongs++;
        const outcome = readPost(ready, 12, index);
        if (outcome.save !== ready || outcome.ok || outcome.choose || outcome.gave.length || outcome.hour !== part.wait || !outcome.line.includes(POST_LINES.wrong) || !outcome.line.includes(`mark ${marks[index]}`)) problems.push(`${difficulty}: a wait until ${part.id} was not refused with the same save, its hour and its own line`);
      });
      for (const wait of [-1, 4, 1.5]) if (readPost(ready, 12, wait).save !== ready || readPost(ready, 12, wait).hour !== null) problems.push(`${difficulty}: a wait for part ${wait} changed something`);
      // low water, also when the hour is already in that part
      for (const hour of [12, (TIDE_PARTS[low].from + 0.25) % 24]) {
        const opened = readPost(ready, hour, low);
        if (!opened.ok || opened.gave.join() !== 'keeperNote' || opened.save.made.filter((id) => id === 'keeperNote').length !== 1 || opened.hour !== TIDE_PARTS[low].wait) problems.push(`${difficulty}: waiting for low water from hour ${hour} did not give the note once and set the hour`);
      }
      const opened = readPost(ready, 12, low);
      const { made: _made, ...restBefore } = ready;
      const { made: _madeAfter, ...restAfter } = opened.save;
      if (JSON.stringify(restBefore) !== JSON.stringify(restAfter)) problems.push(`${difficulty}: the post changed more than the bag`);
      for (const wait of [undefined, low, (low + 1) % 4]) {
        const again = readPost(opened.save, 12, wait);
        if (again.save !== opened.save || again.ok || again.choose || again.hour !== null || !again.line.includes(POST_LINES.empty)) problems.push(`${difficulty}: after the note the post gave something, moved the clock or did not say the box is empty`);
      }
      if (has(opened.save).filter((id) => holdable(thing(id)!)).length || !has(opened.save).includes('keeperNote') || !has(opened.save).includes('tideTable')) problems.push(`${difficulty}: the note and the table are not in the bag, or something can be held`);
      // pages: none before the thing is had, each after
      if (keeperPage(fresh, 'tideTable') || keeperPage(ready, 'keeperNote') || keeperPage(fresh, WALK_FINDS[0].id) || keeperPage(opened.save, 'keeperNote')?.text !== notePage(opened.save.seed, difficulty).text || !notePage(opened.save.seed, difficulty).text.startsWith(KEEPER_NOTE.text) || !keeperPage(opened.save, 'tideTable') || WALK_FINDS.some((find) => !keeperPage(opened.save, find.id))) problems.push(`${difficulty}: a keeper page is readable too early, or not readable when held`);
      // the bell is as it was: nothing in this thread counts as a crew find or rings it
      if (crewFound(opened.save) || opened.save.made.includes('confession') || ringBell(opened.save).line !== ringBell(fresh).line) problems.push(`${difficulty}: the keeper's thread changed the bell`);
      // the log, played to its end: with this thread untouched, finished first, and with both threads finished first
      const untouched = finishLog(fresh, problems, `${difficulty}, keeper thread untouched`);
      if (linesKnown(untouched) || untouched.made.includes('keeperNote')) problems.push(`${difficulty}: the log gave a keeper thing`);
      const first = finishLog(opened.save, problems, `${difficulty}, keeper thread finished first`);
      if (first.step !== untouched.step || !first.made.includes('keeperNote')) problems.push(`${difficulty}: the log ends differently with the keeper's thread finished first`);
      const both = finishLog(ringBell(withCrew(opened.save), bellCode(opened.save.seed)).save, problems, `${difficulty}, both threads finished first`);
      if (both.step !== untouched.step || !both.made.includes('keeperNote') || !both.made.includes('confession')) problems.push(`${difficulty}: the log ends differently with both threads finished first`);
      const last = readPost(withTable(untouched), 12, low);
      if (!last.ok || last.save.step !== untouched.step) problems.push(`${difficulty}: the keeper's thread cannot be finished after the log`);
      lines.push(`${difficulty}: 0 to 3 lines give the reading, "n of the 4" and the way to the slate with the same save at ${hours.length} hours; the slate gives its table once; four lines ask for a wait; all ${wrongs} waits that are not low water keep the save, set their hour and say "${POST_LINES.wrong}"; waiting until ${TIDE_PARTS[low].id} (mark 1) gives the note once and nothing else changes; afterwards the box is empty; the log ends at step ${untouched.step} with the thread untouched, finished first and with the ship's thread`);
    }
    return lines.join('. ');
  });

  // ---- S76: the keeper's question grows with what is found, and the coat's facts follow who told them
  criterion('S76', (problems) => {
    const fresh = start('easy');
    const ids = (save: SaveData) => questionsView(save).map((question) => question.id).join();
    const keeperOf = (save: SaveData) => questionsView(save).find((question) => question.id === 'keeper');
    const coatOf = (save: SaveData) => questionsView(save).find((question) => question.id === 'coat');
    if (QUESTIONS.map((question) => question.id).join() !== 'gifts,ship,keeper,follower,coat') problems.push(`the questions are ${QUESTIONS.map((question) => question.id)}`);
    if (keeperOf(fresh)) problems.push('a fresh save shows the keeper\'s question');
    for (const save of playThrough('easy', problems)) if (keeperOf(save) || coatOf(save)) problems.push(`step ${save.step}: the log alone shows the keeper's question or the coat's`);
    // the slate alone
    const slateOnly = readSlate(fresh).save;
    const bySlate = keeperOf(slateOnly);
    if (!bySlate || bySlate.answered || bySlate.answer !== null || bySlate.known.length !== 1 || !/\bwest beach\b/.test(bySlate.known[0]) || bySlate.reads.map((read) => read.id).join() !== 'tideTable') problems.push('the slate alone does not open the keeper\'s question with one fact naming the west beach, and the slate to read again');
    // each find alone, and the finds in any order
    for (const find of WALK_FINDS) {
      const alone = keeperOf(collectItem(fresh, find.id).save);
      if (!alone || alone.answered || alone.known.join() !== find.walk || alone.reads.length) problems.push(`${find.id} alone does not open the keeper's question with its one fact`);
    }
    for (let known = 1; known <= WALK_FINDS.length; known++) {
      const found = [...WALK_FINDS].reverse().slice(0, known);
      const save = found.reduce((next, find) => collectItem(next, find.id).save, slateOnly);
      const keeper = keeperOf(save);
      if (!keeper || keeper.answered || keeper.answer !== null || keeper.known.length !== known + 1) problems.push(`${known} finds and the slate: the keeper's question does not show ${known + 1} facts, unanswered`);
      else {
        if (keeper.walk?.length !== WALK_FINDS.length || keeper.walk.filter((row) => row.found).length !== known) problems.push(`${known} finds: the rows do not show ${known} of ${WALK_FINDS.length}`);
        if (found.some((find) => !keeper.known.includes(find.walk))) problems.push(`${known} finds: a found thing's fact is not told`);
        if (keeper.walk?.some((row) => !row.found && !row.hint)) problems.push(`${known} finds: a thing still hidden has no hint`);
        if (keeper.walk?.some((row) => walkFindPage(save.seed, row.id, 'easy')!.text.includes(row.line) || walkFindPage(save.seed, row.id, 'hard')!.text.includes(row.line))) problems.push(`${known} finds: a row's fact is the find's page text`);
      }
      if (coatOf(save)) problems.push(`${known} finds: the coat's question shows before the bell or the note`);
    }
    // the note: answers it; a hand-made save with the note alone shows it answered
    const low = tideMarks(fresh.seed).indexOf(1);
    const noted = readPost(withTable(fresh), 12, low).save;
    for (const [label, save] of [['after the note', noted], ['a hand-made save with the note alone', { ...fresh, made: ['keeperNote'] }]] as [string, SaveData][]) {
      const keeper = keeperOf(save);
      if (!keeper?.answered || keeper.answer !== KEEPER_QUESTION.answer) problems.push(`${label}: the keeper's question is not answered`);
      else if (!keeper.reads.some((read) => read.id === 'keeperNote') || keeper.reads.some((read) => !save.made.includes(read.id))) problems.push(`${label}: the note cannot be read again, or something not held can`);
    }
    if (keeperOf(noted)?.reads.map((read) => read.id).join() !== 'tideTable,keeperNote') problems.push('after the note the slate and the note are not both offered');
    if (keeperOf(withTable(fresh))?.answered) problems.push('four lines answer the keeper\'s question without the note');
    // the coat's question, by who told of it
    const belled = ringBell(withCrew(fresh), bellCode(fresh.seed)).save;
    const bothTold = ringBell(withCrew(noted), bellCode(noted.seed)).save;
    const bellFacts = coatOf(belled)?.known ?? [];
    const coatCases: [string, SaveData, string[]][] = [['the bell only', belled, bellFacts], ['the note only', noted, [KEEPER_QUESTION.coatFact]], ['both', bothTold, [...bellFacts, KEEPER_QUESTION.coatFact]]];
    if (bellFacts.length !== 2 || bellFacts.includes(KEEPER_QUESTION.coatFact)) problems.push(`after the bell only the coat's question holds ${bellFacts.length} facts`);
    for (const [label, save, facts] of coatCases) {
      const coat = coatOf(save);
      if (!coat || coat.answered || coat.answer !== null || !coat.untold || coat.known.join('|') !== facts.join('|')) problems.push(`${label}: the coat's question does not show its ${facts.length} facts, open and not yet told`);
      if (questionsView(save).filter((question) => question.id === 'coat').length !== 1) problems.push(`${label}: the coat's question shows more than once`);
    }
    // the ship's question does not change with this thread
    const shipOf = (save: SaveData) => JSON.stringify(questionsView(save).find((question) => question.id === 'ship'));
    if (shipOf(belled) !== shipOf(bothTold) || shipOf(withCrew(fresh, 2)) !== shipOf(withCrew(noted, 2)) || questionsView(noted).some((question) => question.id === 'ship')) problems.push('the ship\'s question changes with the keeper\'s thread');
    if (ids(bothTold) !== 'gifts,ship,keeper,coat') problems.push(`with both threads finished the page shows ${ids(bothTold)}`);
    // nothing on the page gives the table away
    const NUMBER_WORDS = /\d|\b(one|two|three|four|first|second|third|fourth|once|twice)\b/i;
    const TABLE_WORDS = /\b(morning|midday|evening|night|mark|marks|low|high)\b/i;
    const keeperQuestion = QUESTIONS.find((question) => question.id === 'keeper')!, coatQuestion = QUESTIONS.find((question) => question.id === 'coat')!;
    const rows = keeperOf(slateOnly)!.walk!.flatMap((row) => [row.name, row.line, row.hint]);
    const factsAndRows = [...keeperQuestion.known(bothTold), ...rows, ...walkItems.flatMap((item) => item.spots.map((spot) => spot.clue))];
    const shown = [keeperQuestion.title, keeperQuestion.answer, ...coatQuestion.known(bothTold), ...factsAndRows, ...keeperOf(noted)!.reads.map((read) => read.label)];
    for (const text of shown) if (NUMBER_WORDS.test(text)) problems.push(`a number in the questions page's text: ${text}`);
    for (const text of factsAndRows) if (TABLE_WORDS.test(text)) problems.push(`a word of the tide table in a keeper fact or row: ${text}`);
    return `${QUESTIONS.length} questions (${QUESTIONS.map((question) => question.id).join(', ')}); the keeper's is absent on a fresh save and through the log, opens with the slate alone (1 fact, the west beach), with any 1 of ${WALK_FINDS.length} finds alone and with the note alone (answered); 1 fact per find in any order (up to ${WALK_FINDS.length + 1} with the slate), rows with hints; only the note answers it, and then the slate and the note can be read again; the coat's question shows ${coatCases.map(([label, , facts]) => `${facts.length} facts after ${label}`).join(', ')}, never answered; the ship's question is the same with and without the keeper's things; no figure or number word in ${shown.length} texts, no part of the day, mark, low or high in ${factsAndRows.length} facts and rows`;
  });
}

// ---- the follower's thread, first part (S83-S87): the tune, the whistle's rules, the data, the seal as a rule, her model file
{
  const FRIGHTENING = ['dead', 'died', 'die', 'death', 'drown', 'drowned', 'blood', 'kill', 'killed', 'ghost', 'corpse', 'grave', 'murder', 'scream', 'monster', 'bones', 'skeleton'];
  const withWhistle = (save: SaveData): SaveData => collectItem(save, WHISTLE).save;
  const withLetters = (save: SaveData, ids = ['confession', 'keeperNote']): SaveData => ({ ...save, made: [...save.made, ...ids] });
  const ORDERS: number[][] = [];
  for (const a of HOLES) for (const b of HOLES) for (const c of HOLES) for (const d of HOLES) if (new Set([a, b, c, d]).size === 4) ORDERS.push([a, b, c, d]);

  // ---- S83: the tune is fair
  criterion('S83', (problems) => {
    const SEEDS = 600, MIN_TUNES = 12;
    const tunes = new Set<string>();
    const stepsIn = (text: string) => [...text.matchAll(/(\d) holes? (higher|lower)/g)].map((match) => Number(match[1]) * (match[2] === 'higher' ? 1 : -1));
    for (let seed = 1; seed <= SEEDS; seed++) {
      const notes = tune(seed);
      tunes.add(notes.join());
      if ([...notes].sort().join() !== HOLES.join()) problems.push(`seed ${seed}: the tune ${notes} is not the four holes each once`);
      const easy = [tuneLine(seed, 0, 'easy'), tuneLine(seed, 1, 'easy')].map((line) => [...line.matchAll(/hole (\d)/g)].map((match) => Number(match[1])));
      if (easy[0].join() !== notes.slice(0, 2).join() || easy[1].join() !== notes.slice(2).join()) problems.push(`seed ${seed}: Easy's lines name ${easy.join(' and ')}, the tune is ${notes}`);
      const hard = [tuneLine(seed, 0, 'hard'), tuneLine(seed, 1, 'hard')];
      const steps = hard.map(stepsIn);
      if (steps[0].length !== 1 || steps[1].length !== 2) problems.push(`seed ${seed}: Hard's lines give ${steps[0].length} and ${steps[1].length} steps, not 1 and 2`);
      if (hard.some((line) => /hole \d/.test(line))) problems.push(`seed ${seed}: a Hard line names a hole`);
      const all = steps.flat();
      const fits = ORDERS.filter((order) => all.every((step, index) => order[index + 1] - order[index] === step));
      if (fits.length !== 1 || fits[0].join() !== notes.join()) problems.push(`seed ${seed}: ${fits.length} orders fit Hard's steps ${all}`);
      for (const difficulty of ['easy', 'hard'] as Difficulty[]) for (const half of [0, 1]) if (!tuneSentence(seed, half, difficulty).endsWith(tuneLine(seed, half, difficulty))) problems.push(`seed ${seed}: a letter's sentence does not end with its line`);
    }
    if (tunes.size < MIN_TUNES) problems.push(`${tunes.size} different tunes over ${SEEDS} seeds, needs ${MIN_TUNES}`);
    // a line is known only with its letter
    for (const difficulty of ['easy', 'hard'] as Difficulty[]) {
      const bare = withWhistle(start(difficulty));
      const cases: [string[], boolean[]][] = [[[], [false, false]], [['confession'], [true, false]], [['keeperNote'], [false, true]], [['confession', 'keeperNote'], [true, true]]];
      for (const [ids, expected] of cases) {
        const save = withLetters(bare, ids);
        const lines = whistleLines(save);
        if (tuneHalvesKnown(save).join() !== expected.join() || lines.length !== expected.filter(Boolean).length) problems.push(`${difficulty}: with ${ids.join('+') || 'no letter'} the halves known are ${tuneHalvesKnown(save)} and ${lines.length} lines show`);
        expected.forEach((known, half) => {
          const line = tuneLine(save.seed, half, difficulty).replace(/\.$/, '');
          if (lines.some((shown) => shown.includes(line)) !== known) problems.push(`${difficulty}: with ${ids.join('+') || 'no letter'} half ${half} is ${known ? 'not shown' : 'shown'}`);
        });
      }
      if (!confessionPage(1, difficulty).text.includes(tuneLine(1, 0, difficulty)) || !notePage(1, difficulty).text.includes(tuneLine(1, 1, difficulty))) problems.push(`${difficulty}: a letter does not hold its half`);
      if (confessionPage(1, difficulty).text.includes(tuneLine(1, 1, difficulty)) || notePage(1, difficulty).text.includes(tuneLine(1, 0, difficulty))) problems.push(`${difficulty}: a letter holds the other's half`);
    }
    return `${SEEDS} seeds: the tune is holes 1 to 4 each once, ${tunes.size} different tunes (needs ${MIN_TUNES}); Easy's lines name its first two and last two notes; Hard's give 1 step (captain) and 2 (keeper), no hole named, and exactly 1 of ${ORDERS.length} orders fits; each half shows only with its letter, in the letter and on the rock's page; e.g. seed 1 ${tune(1).join('-')}: "${tuneLine(1, 0, 'hard')}" "${tuneLine(1, 1, 'hard')}"`;
  });

  // ---- S84: the whistle's rules
  criterion('S84', (problems) => {
    let refusals = 0;
    for (const difficulty of ['easy', 'hard'] as Difficulty[]) {
      const fresh = start(difficulty);
      const right = tune(fresh.seed), wrong = [...right].reverse();
      const same = (label: string, save: SaveData, notes: number[] | undefined, wants: { choose?: boolean; says?: string }) => {
        const before = JSON.stringify(save);
        const outcome = blowWhistle(save, notes);
        refusals++;
        if (outcome.save !== save || JSON.stringify(save) !== before || outcome.ok || outcome.gave.length || !outcome.line) problems.push(`${difficulty}, ${label}: not the same save and a line`);
        if (!!wants.choose !== outcome.choose) problems.push(`${difficulty}, ${label}: choose is ${outcome.choose}`);
        if (wants.says && !outcome.line.includes(wants.says)) problems.push(`${difficulty}, ${label}: the line "${outcome.line}" lacks "${wants.says}"`);
      };
      same('no whistle', fresh, undefined, { says: WHISTLE_LINES.none });
      same('no whistle, the right tune, both letters', withLetters(fresh), right, { says: WHISTLE_LINES.none });
      const bare = withWhistle(fresh);
      same('whistle, no notes', bare, undefined, { choose: true });
      for (const notes of [right, wrong]) {
        same('no letter', bare, notes, { says: "the captain's confession and the keeper's last note hold" });
        same('the confession only', withLetters(bare, ['confession']), notes, { says: "the keeper's last note holds" });
        same('the note only', withLetters(bare, ['keeperNote']), notes, { says: "the captain's confession holds" });
      }
      if (needTuneLine([true, false]).includes('confession') || needTuneLine([false, true]).includes('note')) problems.push('a line names a letter already held');
      const ready = withLetters(bare);
      for (const order of ORDERS) if (order.join() !== right.join()) same(`wrong tune ${order.join('')}`, ready, order, { says: WHISTLE_LINES.wrong });
      for (const notes of [[], right.slice(0, 3), [...right, 1]]) same(`${notes.length} notes`, ready, notes, { says: WHISTLE_LINES.wrong });
      const first = blowWhistle(ready, right);
      if (!first.ok || first.gave.join() !== ROCK.gives.join() || first.save === ready || first.save.made.filter((id) => id === 'sealAnswer').length !== 1 || first.save.made.length !== ready.made.length + 1) problems.push(`${difficulty}: the right tune does not add sealAnswer once`);
      if (JSON.stringify({ ...first.save, made: ready.made }) !== JSON.stringify(ready)) problems.push(`${difficulty}: the right tune changes more than made`);
      const again = blowWhistle(first.save, right);
      if (again.save !== first.save || !again.ok || again.gave.length || again.line !== WHISTLE_LINES.comes) problems.push(`${difficulty}: the right tune again does not give the same save and say she comes`);
      same('answered, a wrong tune', first.save, wrong, { says: WHISTLE_LINES.wrong });
      // edge case 8: her answer without the whistle (a save edited by hand)
      const handMade: SaveData = { ...fresh, made: ['sealAnswer'] };
      same('answer held without the whistle', handMade, right, { says: WHISTLE_LINES.none });
      if (!followerPage(handMade, 'sealAnswer') || followerPage(handMade, WHISTLE)) problems.push(`${difficulty}: a hand-made save's pages are wrong`);
    }
    return `both difficulties: ${refusals} refusals (no whistle; no notes asks for four; a letter missing names the letter still needed, for the right tune and a wrong one; all ${ORDERS.length - 1} wrong orders and 3 wrong lengths with both letters) each return the same save object unchanged with a line; the right tune adds sealAnswer once and nothing else; again it returns the same save and "${WHISTLE_LINES.comes}"`;
  });

  // ---- S85: the data
  criterion('S85', (problems) => {
    const EARLIER = 24;
    const item = ITEMS[ITEMS.length - 1];
    if (ITEMS.length !== 25 || item.id !== WHISTLE || kindOf(item) !== 'story' || holdable(item) || item.spots.length !== 3) problems.push('the whistle is not the last of 25 hidden things, a story thing with three spots');
    if (RECIPES.some((recipe) => recipe.inputs.includes(WHISTLE) || recipe.output === WHISTLE || recipe.inputs.includes('sealAnswer'))) problems.push('a follower thing is in a recipe');
    const answerThing = MADE[MADE.length - 1 - CAVE.gives.length - CHOICE.gives.length];
    if (answerThing.id !== 'sealAnswer' || kindOf(answerThing) !== 'story' || !isFollowerThing('sealAnswer') || !isFollowerThing(WHISTLE) || !isThreadThing(WHISTLE) || !isThreadThing('sealAnswer') || isFollowerThing('confession')) problems.push('sealAnswer is not the last made thing, or the follower things are not thread things');
    const baselinePath = join(ROOT, 'scripts/baselines/spots-24.json');
    if (!existsSync(baselinePath)) {
      problems.push(`baseline file missing: ${baselinePath}`);
      return '';
    }
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as { ids: string[]; spots: Record<string, Record<string, V2>> };
    if (baseline.ids.length !== EARLIER || ITEMS.slice(0, EARLIER).map((entry) => entry.id).join() !== baseline.ids.join()) problems.push('the first 24 hidden things are not the baseline\'s, in order');
    const seeds = Object.keys(baseline.spots);
    if (seeds.length !== 200) problems.push(`the baseline holds ${seeds.length} seeds, not 200`);
    const used = new Set<string>();
    for (const seed of seeds) {
      const picked = pickSpots(Number(seed));
      if (Object.keys(baseline.spots[seed]).length !== baseline.ids.length) problems.push(`seed ${seed}: the baseline holds ${Object.keys(baseline.spots[seed]).length} things, not ${baseline.ids.length}`);
      for (const [id, at] of Object.entries(baseline.spots[seed])) if (picked.get(id)?.at.join() !== at.join()) problems.push(`seed ${seed}: ${id} moved from ${at} to ${picked.get(id)?.at}`);
      const spot = picked.get(WHISTLE);
      if (!spot || !item.spots.some((entry) => entry.at.join() === spot.at.join())) problems.push(`seed ${seed}: the whistle is at none of its spots`);
      else used.add(spot.at.join());
    }
    if (used.size !== item.spots.length) problems.push(`the seeds use ${used.size} of the whistle's ${item.spots.length} spots`);
    // the questions
    const ids = (save: SaveData) => questionsView(save).map((question) => question.id).join();
    const followerOf = (save: SaveData) => questionsView(save).find((question) => question.id === 'follower');
    if (QUESTIONS.length !== 5 || QUESTIONS.map((question) => question.id).join() !== 'gifts,ship,keeper,follower,coat') problems.push(`the questions are ${QUESTIONS.map((question) => question.id)}`);
    const fresh = start('easy');
    if (followerOf(fresh) || followerOf(withLetters(fresh))) problems.push('the follower\'s question shows without the whistle');
    for (const save of playThrough('easy', problems)) if (followerOf(save)) problems.push(`step ${save.step}: the log alone shows the follower's question`);
    const bare = withWhistle(fresh);
    const factCases: [string, SaveData, string[]][] = [
      ['the whistle only', bare, [FOLLOWER_QUESTION.whistleFact]],
      ['then the confession', withLetters(bare, ['confession']), [FOLLOWER_QUESTION.whistleFact, FOLLOWER_QUESTION.halfFacts[0]]],
      ['then the note', withLetters(bare, ['keeperNote']), [FOLLOWER_QUESTION.whistleFact, FOLLOWER_QUESTION.halfFacts[1]]],
      ['the letters first, then the whistle', withWhistle(withLetters(fresh)), [FOLLOWER_QUESTION.whistleFact, ...FOLLOWER_QUESTION.halfFacts]],
    ];
    for (const [label, save, facts] of factCases) {
      const question = followerOf(save);
      if (!question || question.answered || question.answer !== null || question.untold || question.known.join('|') !== facts.join('|')) problems.push(`${label}: the follower's question holds ${question?.known.length} facts or is answered`);
      if (question?.reads.map((read) => read.id).join() !== WHISTLE) problems.push(`${label}: the question's Read buttons are ${question?.reads.map((read) => read.id)}`);
    }
    const done = blowWhistle(withLetters(bare), tune(bare.seed)).save;
    const answeredQuestion = followerOf(done);
    if (!answeredQuestion?.answered || answeredQuestion.answer !== FOLLOWER_QUESTION.answer || answeredQuestion.reads.map((read) => read.id).join() !== `${WHISTLE},sealAnswer`) problems.push('sealAnswer does not answer the follower\'s question with both Read buttons');
    const coat = questionsView(done).find((question) => question.id === 'coat');
    if (!coat || coat.answered || !coat.untold || !coat.known.includes(FOLLOWER_QUESTION.coatFact) || questionsView(withLetters(bare)).find((question) => question.id === 'coat')?.known.includes(FOLLOWER_QUESTION.coatFact)) problems.push('the coat\'s question does not gain its fact with her answer only');
    if (ids(done).split(',').slice(-2).join() !== 'follower,coat') problems.push(`with her answer the page ends ${ids(done)}`);
    // edge case 8: her answer without the whistle
    const handMade: SaveData = { ...fresh, made: ['sealAnswer'] };
    if (!followerOf(handMade)?.answered || followerOf(handMade)?.reads.map((read) => read.id).join() !== 'sealAnswer') problems.push('a save with her answer and no whistle does not show the question answered');
    // pages are readable only when had
    if (threadPage(fresh, WHISTLE) || threadPage(bare, 'sealAnswer') || threadPage(bare, WHISTLE) !== WHISTLE_PAGE || threadPage(done, 'sealAnswer') !== SEAL_ANSWER) problems.push('a follower page is readable too early, or not readable once had');
    // nothing frightening, and the ten keys
    const texts = [
      item.name, item.blurb, ...item.spots.map((spot) => spot.clue), answerThing.name, answerThing.blurb, WHISTLE_PAGE.heading, WHISTLE_PAGE.title, WHISTLE_PAGE.text, SEAL_ANSWER.heading, SEAL_ANSWER.title, SEAL_ANSWER.text,
      ...Object.values(WHISTLE_LINES), needTuneLine([false, false]), needTuneLine([true, false]), needTuneLine([false, true]), FOLLOWER_QUESTION.title, FOLLOWER_QUESTION.whistleFact, ...FOLLOWER_QUESTION.halfFacts, FOLLOWER_QUESTION.answer, FOLLOWER_QUESTION.coatFact,
      ...(['easy', 'hard'] as Difficulty[]).flatMap((difficulty) => [tuneSentence(1, 0, difficulty), tuneSentence(1, 1, difficulty), ...whistleLines(withLetters({ ...bare, difficulty }))]),
    ];
    const frightening = texts.filter((text) => FRIGHTENING.some((word) => new RegExp(`\\b${word}\\b`, 'i').test(text)));
    if (frightening.length) problems.push(`frightening words in: ${frightening.join(' | ')}`);
    if (texts.some((text) => !text)) problems.push('a follower text is empty');
    const keys = Object.keys(done).sort().join();
    if (keys !== Object.keys(freshSave()).sort().join() || Object.keys(done).length !== 10) problems.push(`the save's keys are ${keys}`);
    return `${ITEMS.length} hidden things, the whistle last (kind story, not holdable, in no recipe, ${item.spots.length} spots, all ${used.size} used over ${seeds.length} seeds); ${seeds.length} seeds x ${baseline.ids.length} earlier spots equal spots-24.json; ${QUESTIONS.length} questions (${QUESTIONS.map((question) => question.id).join(', ')}); the follower's is absent on a fresh save, through the log and with the letters alone, appears with the whistle, gains a fact per letter in either order, and is answered by sealAnswer (also without the whistle); the coat's gains one fact; ${texts.length} texts hold none of ${FRIGHTENING.length} frightening words; ${Object.keys(done).length} save keys`;
  });

  // ---- S86: the seal as a rule, on a test sea
  criterion('S86', (problems) => {
    const SEEDS = 50, MINUTES = 20, DT = 1 / 30;
    // a round island whose west shore is the game's west beach, with a headland in the north, a shallow lagoon 90 m wide on the east shore and a pool inland. The pool reads as no sea, as the game's depth does for water that is not the sea
    const CENTRE: V2 = [SEAL.landing[0] + 400, SEAL.landing[1]], SLOPE = 0.11, SHELF = 5;
    const LAND: { at: V2; radius: number }[] = [{ at: CENTRE, radius: 400 }, { at: [CENTRE[0], CENTRE[1] - 460], radius: 80 }];
    const LAGOON = { at: [CENTRE[0] + 445, CENTRE[1]] as V2, radius: 45, depth: 1.2 }, POOL = { at: [CENTRE[0] + 100, CENTRE[1] + 100] as V2, radius: 15 };
    let lagoonReads = 0;
    const depth = (x: number, z: number) => {
      let value = 30;
      for (const land of LAND) value = Math.min(value, (Math.hypot(x - land.at[0], z - land.at[1]) - land.radius - SHELF) * SLOPE);
      if (Math.hypot(x - LAGOON.at[0], z - LAGOON.at[1]) < LAGOON.radius && value > LAGOON.depth) {
        lagoonReads++;
        return LAGOON.depth;
      }
      return value;
    };
    const inPool = (x: number, z: number) => Math.hypot(x - POOL.at[0], z - POOL.at[1]) < POOL.radius;
    const SHORES: V2[] = [[CENTRE[0] + 402, CENTRE[1]], [CENTRE[0], CENTRE[1] - 542], [CENTRE[0] + 30, CENTRE[1] + 402], [ROCK.at[0], ROCK.at[1]]];
    const INLAND: V2 = [POOL.at[0] + 20, POOL.at[1]];
    if (depth(SEAL.home[0], SEAL.home[1]) < SEAL.floatDepth || depth(SEAL.landing[0], SEAL.landing[1]) > 0 || depth(SHORES[0][0], SHORES[0][1]) > 0.5) problems.push('the test sea is not as described');
    const gap = (state: SealState, at: V2) => Math.hypot(state.x - at[0], state.z - at[1]);
    let worstDepth = Infinity, longestNear = 0, slowestLanding = 0, shortestStay = Infinity, longestStay = 0, landings = 0, leaves = 0, stillChecks = 0, farthestStill = 0, jumps = 0, fastest = 0;
    const modes = new Set<string>();
    const run = (seed: number, record: boolean) => {
      let state = sealStart(seed);
      let player: V2 = [ROCK.at[0] + 6, ROCK.at[1]];
      let answered = false, nearFor = 0, stillSince = 0, calledAt = -1, ashoreAt = -1, leftAt = -1, shore = -1, calls = 0;
      let a = seed * 7919;
      const rand = () => (a = (a * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const total = Math.round((MINUTES * 60) / DT);
      for (let frame = 0; frame < total; frame++) {
        const t = frame * DT;
        let called = false;
        if (t < 240) {
          // before the answer: stand, then walk and swim straight at her for a minute, then stand again
          if (t > 40 && t < 100 && sealDrawn(state)) {
            const distance = gap(state, player);
            if (distance > 0.5) player = [player[0] + ((state.x - player[0]) / distance) * 4 * DT, player[1] + ((state.z - player[1]) / distance) * 4 * DT];
          } else if (t >= 100 && shore === -1) {
            player = [ROCK.at[0] + 2, ROCK.at[1]];
            shore = -2;
          }
        } else if (calls === 0 || (t >= 700 && calls === 1)) {
          // the answer: the right tune at the rock; and once more later from the rock, wherever she then is
          player = [ROCK.at[0] + 2, ROCK.at[1]];
          answered = true;
          called = true;
          calls++;
          calledAt = t;
          ashoreAt = -1;
          leftAt = -1;
          stillSince = t;
          shore = -3;
        } else if (t >= 1000 && t < 1100) {
          // a walk along the shore from the west beach, at 3 m/s: she keeps up by swimming
          const angle = Math.PI + ((t - 1000) * 3) / 402;
          player = [CENTRE[0] + Math.cos(angle) * 402, CENTRE[1] + Math.sin(angle) * 402];
          shore = -4;
          if (t > 1030 && (!sealDrawn(state) || gap(state, player) > 150) && state.mode !== 'hidden') problems.push(`seed ${seed}, ${t.toFixed(1)} s: she fell ${gap(state, player).toFixed(0)} m behind a walking player`);
        } else if ((t >= 360 && t < 700) || t >= 820) {
          // jumps across the map: a place every 50 s, a shore or now and then inland
          const slot = Math.floor(t / 50);
          if (slot !== shore) {
            shore = slot;
            jumps++;
            player = slot % 5 === 4 ? INLAND : SHORES[Math.floor(rand() * SHORES.length)];
            stillSince = t;
          }
        }
        const before = state;
        state = sealStep(state, { player, answered, called, depth }, DT);
        if (!record) continue;
        modes.add(state.mode);
        const moved = Math.hypot(state.x - before.x, state.z - before.z);
        if (before.mode !== 'hidden') {
          fastest = Math.max(fastest, moved / DT);
          if (moved > SEAL.swim * DT + 1e-6) problems.push(`seed ${seed}, ${t.toFixed(1)} s: she moved ${moved.toFixed(2)} m in a frame while ${before.mode}`);
          if (state.mode === 'hidden' && before.mode !== 'dive') problems.push(`seed ${seed}, ${t.toFixed(1)} s: she went from ${before.mode} without a dive`);
        }
        if (sealDrawn(state)) {
          const here = depth(state.x, state.z);
          if (!LANDING_MODES.includes(state.mode)) {
            worstDepth = Math.min(worstDepth, here);
            if (here < SEAL.floatDepth) problems.push(`seed ${seed}, ${t.toFixed(1)} s: ${state.mode} in ${here.toFixed(2)} m of sea`);
          }
          if (inPool(state.x, state.z)) problems.push(`seed ${seed}, ${t.toFixed(1)} s: she is in the pool`);
        }
        if (!answered) {
          nearFor = sealDrawn(state) && gap(state, player) < SEAL.shy ? nearFor + DT : 0;
          longestNear = Math.max(longestNear, nearFor);
          if (LANDING_MODES.includes(state.mode)) problems.push(`seed ${seed}: she lands before the answer`);
        }
        if (calledAt >= 0 && t - calledAt < 115) {
          if (state.mode === 'ashore' && ashoreAt < 0) {
            ashoreAt = t;
            landings++;
            slowestLanding = Math.max(slowestLanding, t - calledAt);
            if (gap(state, ROCK.at) > 8) problems.push(`seed ${seed}: she rests ${gap(state, ROCK.at).toFixed(1)} m from the rock`);
          }
          if (ashoreAt >= 0 && leftAt < 0 && state.mode !== 'ashore') {
            leftAt = t;
            leaves++;
            shortestStay = Math.min(shortestStay, t - ashoreAt);
            longestStay = Math.max(longestStay, t - ashoreAt);
          }
          if (ashoreAt < 0 && Math.abs(t - calledAt - SEAL.landWithin) < DT / 2) problems.push(`seed ${seed}, ${t.toFixed(1)} s: not ashore ${SEAL.landWithin} s after the call`);
        }
        // after the answer, a player who has stood still for 30 s on a shore has her near; inland she is not drawn
        if (shore >= 0 && player !== INLAND && Math.abs(t - stillSince - 30) < DT / 2) {
          stillChecks++;
          if (!sealDrawn(state) || gap(state, player) > 150) problems.push(`seed ${seed}, ${t.toFixed(1)} s: 30 s after the player stopped she is ${sealDrawn(state) ? `${gap(state, player).toFixed(0)} m away` : 'parked'}`);
          else farthestStill = Math.max(farthestStill, gap(state, player));
        }
        if (shore >= 0 && player === INLAND && t - stillSince > 5 && sealDrawn(state)) problems.push(`seed ${seed}, ${t.toFixed(1)} s: drawn with the player inland`);
      }
      return JSON.stringify(state);
    };
    for (let seed = 1; seed <= SEEDS; seed++) {
      const first = run(seed, true);
      if (seed <= 5 && run(seed, false) !== first) problems.push(`seed ${seed}: the same inputs gave another state`);
    }
    // the tune blown again while she is going back to the sea turns her round
    let turnedBack = 0;
    for (const leaving of ['walkDown', 'swimOut'] as const) {
      const beside: V2 = [ROCK.at[0] + 2, ROCK.at[1]], away: V2 = [ROCK.at[0] + 60, ROCK.at[1]];
      let state = sealStart(1), player = beside, called = true, calledAgain = -1, back = -1;
      for (let t = 0; t < 240 && back < 0; t += DT) {
        state = sealStep(state, { player, answered: true, called, depth }, DT);
        called = false;
        if (calledAgain < 0) {
          if (state.mode === 'ashore') player = away;
          if (state.mode === leaving) {
            player = beside;
            called = true;
            calledAgain = t;
          }
        } else if (state.mode === 'ashore') back = t - calledAgain;
        else if (!LANDING_MODES.includes(state.mode)) break;
      }
      if (calledAgain < 0) problems.push(`she was never ${leaving} in the turn-back case`);
      else if (back < 0 || back > SEAL.landWithin) problems.push(`called while ${leaving}, she is ${state.mode} and not ashore again within ${SEAL.landWithin} s`);
      else turnedBack++;
    }
    if (landings !== SEEDS * 2) problems.push(`${landings} landings, not ${SEEDS * 2}`);
    if (leaves !== landings) problems.push(`she left ${leaves} times after ${landings} landings`);
    if (!stillChecks) problems.push('no player ever stood still on a shore for 30 s');
    if (shortestStay < 20 || longestStay > 60) problems.push(`she stays ashore ${shortestStay.toFixed(1)} to ${longestStay.toFixed(1)} s`);
    if (longestNear > 2) problems.push(`before the answer she was within ${SEAL.shy} m of the player for ${longestNear.toFixed(2)} s`);
    if (!lagoonReads) problems.push('the lagoon was never looked at');
    for (const mode of Object.keys(SEAL_CLIPS)) if (!modes.has(mode)) problems.push(`she was never ${mode}`);
    const again = `called again while walking down or swimming out she turned back ${turnedBack} times of 2; `;
    return `${again}${SEEDS} seeds x ${MINUTES} simulated minutes at ${Math.round(1 / DT)} steps a second on a test sea (a headland, a lagoon ${LAGOON.radius * 2} m wide and ${LAGOON.depth} m deep read ${lagoonReads} times, a pool inland that reads as no sea): outside the landing states the shallowest sea under her is ${worstDepth.toFixed(2)} m (needs ${SEAL.floatDepth}), never in the pool; before the answer the longest spell within ${SEAL.shy} m of a player swimming at her is ${longestNear.toFixed(2)} s (limit 2); ${landings} calls: ashore within ${slowestLanding.toFixed(1)} s at most (limit ${SEAL.landWithin}), within 8 m of the rock, staying ${shortestStay.toFixed(1)} to ${longestStay.toFixed(1)} s with the player beside her (needs 20 to 60); ${stillChecks} checks 30 s after a jump to a shore: drawn, ${farthestStill.toFixed(0)} m away at most (limit 150); never drawn 5 s after a jump inland; ${jumps} jumps: her fastest move outside a dive is ${fastest.toFixed(2)} m/s (her speed ${SEAL.swim}); all ${modes.size} modes seen; 5 seeds run twice give the same state`;
  });

  // ---- S87: the model file
  criterion('S87', (problems) => {
    const path = join(ROOT, 'public/assets/life/seal.glb');
    const MAX_BYTES = 2.5 * 1024 * 1024, MAX_TRIANGLES = 10000, JOINTS = 25;
    const CLIPS = ['Idle_on_land_1', 'Idle_on_land_2', 'Idle_on_land_3', 'Swim_F_Down_IP', 'Swim_F_IP', 'Swim_F_UP_IP', 'Swim_Hor_To_Ver', 'Swim_idle_horisontal', 'Swim_Idle_Vertical', 'Swim_Slow_F_IP', 'Swim_Ver_To_Hor', 'Walk_F_IP'];
    if (!existsSync(path)) {
      problems.push(`missing: ${path}`);
      return '';
    }
    const bytes = readFileSync(path);
    if (bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(16) !== 0x4e4f534a) problems.push('not a GLB with a JSON chunk first');
    const gltf = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8')) as {
      meshes: { primitives: { indices: number }[] }[]; accessors: { count: number }[]; skins?: { joints: number[] }[]; animations?: { name: string }[];
      images?: { mimeType?: string; uri?: string }[]; nodes: { mesh?: number; skin?: number }[];
    };
    const triangles = gltf.meshes.flatMap((mesh) => mesh.primitives).reduce((sum, primitive) => sum + gltf.accessors[primitive.indices].count / 3, 0);
    const skinned = gltf.nodes.filter((node) => node.mesh !== undefined && node.skin !== undefined).length;
    const clips = (gltf.animations ?? []).map((clip) => clip.name.replace(/^Seal\|/, '')).sort();
    const images = gltf.images ?? [];
    if (bytes.length > MAX_BYTES) problems.push(`${bytes.length} bytes, over ${MAX_BYTES}`);
    if (gltf.meshes.length !== 1 || skinned !== 1 || gltf.nodes.filter((node) => node.mesh !== undefined).length !== 1) problems.push(`${gltf.meshes.length} meshes, ${skinned} skinned`);
    if (triangles > MAX_TRIANGLES) problems.push(`${triangles} triangles`);
    if (gltf.skins?.length !== 1 || gltf.skins[0].joints.length !== JOINTS) problems.push(`${gltf.skins?.length} skins, ${gltf.skins?.[0]?.joints.length} joints`);
    if (clips.join() !== [...CLIPS].sort().join()) problems.push(`the clips are ${clips}`);
    if (!images.length || images.some((image) => image.mimeType !== 'image/ktx2' || image.uri)) problems.push(`images: ${images.map((image) => image.mimeType ?? image.uri)}`);
    // every clip a mode plays is in the file, and the file holds no other
    const played = new Set([...Object.values(SEAL_CLIPS).filter((clip): clip is string => !!clip), ...LAND_IDLES]);
    for (const clip of played) if (!clips.includes(clip)) problems.push(`a mode plays ${clip}, which the file lacks`);
    for (const clip of clips) if (!played.has(clip)) problems.push(`the file holds ${clip}, which no mode plays`);
    return `seal.glb: ${bytes.length} bytes (${(bytes.length / 1048576).toFixed(2)} MiB, limit 2.5), 1 skinned mesh of ${triangles} triangles (limit ${MAX_TRIANGLES}), ${gltf.skins?.[0]?.joints.length} joints, ${clips.length} clips (the twelve named, each played by a mode), ${images.length} images all KTX2`;
  });
}

// ---- the sea cave and the choice (cave.ts)
{
  const field = await loadHeightfield();

  // ---- S100: the real cliff takes the cave's mouth
  criterion('S100', (problems) => {
    const CLIFF = 8, DEEP = 1.5, CLEAR = 40;
    const [x, z] = CAVE.at, sx = Math.sin(CAVE.out), sz = Math.cos(CAVE.out);
    let cliff = -Infinity, shallowest = Infinity;
    for (let back = 1; back <= 12; back++) cliff = Math.max(cliff, field.height(x - sx * back, z - sz * back));
    for (let front = 3; front <= 12; front++) shallowest = Math.min(shallowest, field.waterLevel(x + sx * front, z + sz * front) - field.height(x + sx * front, z + sz * front));
    if (cliff < CLIFF) problems.push(`the ground behind the mouth rises only ${cliff.toFixed(1)} m`);
    if (shallowest < DEEP) problems.push(`the sea in front is only ${shallowest.toFixed(1)} m deep`);
    if (Math.abs(field.height(x, z)) > 1) problems.push(`the mouth stands ${field.height(x, z).toFixed(1)} m from the sea's height`);
    const used: { id: string; at: V2 }[] = [
      ...Object.entries(PLACES).map(([id, place]) => ({ id, at: place.at as V2 })), ...RESTS, ...MOORINGS.map((mooring) => ({ id: mooring.id, at: mooring.at })),
      ...MARKS.map((mark) => ({ id: mark.id, at: mark.at })), { id: 'the chest', at: CHEST.at }, { id: 'the bell', at: BELL.at }, { id: 'the slate', at: SLATE.at }, { id: 'the post', at: POST.at },
      { id: 'the flat rock', at: ROCK.at }, ...ITEMS.flatMap((item) => item.spots.map((spot) => ({ id: item.id, at: spot.at as V2 }))),
    ];
    const nearest = used.map((place) => ({ id: place.id, gap: Math.hypot(place.at[0] - x, place.at[1] - z) })).sort((a, b) => a.gap - b.gap)[0];
    if (nearest.gap < CLEAR) problems.push(`${nearest.id} is ${nearest.gap.toFixed(0)} m from the mouth`);
    // the cave's own pieces: none can be stepped onto, and together they close the mouth to a walker
    const WALKER = 0.8;
    const steppable = CAVE_BLOCKS.filter((block) => block.top > -1 && block.top <= 2);
    if (steppable.length) problems.push(`${steppable.length} of the cave's blocks have a top a rider could step onto`);
    const walls = CAVE_BLOCKS.filter((block) => block.bottom <= 0.2 && block.top > 2).map((block) => [block.across - block.width / 2, block.across + block.width / 2]).sort((a, b) => a[0] - b[0]);
    let widestGap = 0, reached = walls[0]?.[0] ?? 0;
    for (const [from, to] of walls) {
      widestGap = Math.max(widestGap, from - reached);
      reached = Math.max(reached, to);
    }
    const span = walls.length ? reached - walls[0][0] : 0;
    if (walls.length < 3 || widestGap > WALKER || span < CAVE_WATER.width) problems.push(`the cave's blocks leave a gap ${widestGap.toFixed(2)} m wide across a mouth of ${span.toFixed(1)} m`);
    const tops = CAVE_BLOCKS.map((block) => block.top);
    return `the cave's ${CAVE_BLOCKS.length} blocks have tops from ${Math.min(...tops)} to ${Math.max(...tops)} m, none between -1 and 2 m; across ${span.toFixed(1)} m of mouth the widest gap between them is ${widestGap.toFixed(2)} m (a walker needs ${WALKER}); the mouth at ${x},${z}: the cliff behind rises ${cliff.toFixed(1)} m within 12 m (needs ${CLIFF}); the sea 3 to 12 m in front is ${shallowest.toFixed(1)} m deep at its shallowest (needs ${DEEP}); of ${used.length} moorings, landmarks and hide spots the nearest is ${nearest.id}, ${nearest.gap.toFixed(0)} m off (needs ${CLEAR})`;
  });

  const withMade = (save: SaveData, ...ids: string[]): SaveData => ({ ...save, made: [...save.made, ...ids] });
  const sameBut = (before: SaveData, after: SaveData, added: string[]) => {
    const rest = (save: SaveData) => JSON.stringify({ ...save, made: null });
    return after !== before && rest(before) === rest(after) && after.made.join() === [...before.made, ...added].join();
  };
  const [KEPT, GIVEN] = CHOICE.gives;
  const COAT = CAVE.gives[0];

  // ---- S95: the cave's rules
  criterion('S95', (problems) => {
    const SEEDS = 200;
    let waits = 0, finds = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      for (const difficulty of ['easy', 'hard'] as Difficulty[]) {
        const base: SaveData = { ...freshSave(), seed, difficulty };
        const noted = withMade(base, ...POST.gives);
        const lowParts = TIDE_PARTS.filter((part) => lowWater(seed, part.wait));
        if (lowParts.length !== 1 || tideMarks(seed).filter((mark) => mark === 1).length !== 1) problems.push(`seed ${seed}: ${lowParts.length} parts of the day are low water`);
        const low = lowParts[0];
        const onFoot = enterCave(base, { riding: false, hour: low.wait });
        if (onFoot.save !== base || onFoot.ok || !onFoot.line || onFoot.offerWait) problems.push(`seed ${seed}: someone not riding got in`);
        for (const part of TIDE_PARTS.filter((entry) => entry !== low)) {
          const shut = enterCave(base, { riding: true, hour: part.wait });
          if (shut.save !== base || shut.ok || !shut.line || shut.offerWait || shut.hour !== null) problems.push(`seed ${seed}, ${part.id}: high water without the note did not keep the save and say why`);
          const offered = enterCave(noted, { riding: true, hour: part.wait });
          if (offered.save !== noted || offered.ok || !offered.offerWait || offered.hour !== null) problems.push(`seed ${seed}, ${part.id}: the note did not bring the offer of a wait`);
          const waited = enterCave(noted, { riding: true, hour: part.wait }, true);
          if (waited.save !== noted || waited.ok || waited.hour === null || !lowWater(seed, waited.hour) || waited.hour !== low.wait) problems.push(`seed ${seed}, ${part.id}: the wait went to hour ${waited.hour}`);
          else waits++;
        }
        const found = enterCave(base, { riding: true, hour: low.wait });
        if (!found.ok || found.gave.join() !== COAT || !sameBut(base, found.save, [COAT])) problems.push(`seed ${seed}: low water did not give the coat and nothing else`);
        else finds++;
        const again = enterCave(found.save, { riding: true, hour: low.wait });
        if (again.save !== found.save || again.ok || again.gave.length) problems.push(`seed ${seed}: the cave gave the coat again`);
        const handMade = withMade(base, GIVEN);
        if (enterCave(handMade, { riding: true, hour: low.wait }).save !== handMade) problems.push(`seed ${seed}: a save with the coat given and no coat got the coat again`);
      }
    }
    return `${SEEDS} seeds x 2 difficulties: exactly 1 part of the day is low water for each; not riding, and riding at each of the 3 other marks without the keeper's note, keep the save and say why with no wait offered; with the note a wait is offered and goes to low water (${waits} waits); riding at low water adds ${COAT} and nothing else (${finds} times), and again keeps the save; a hand-made save with ${GIVEN} and no coat keeps its save`;
  });

  // ---- S96: the choice's rules, and the data
  criterion('S96', (problems) => {
    const base: SaveData = { ...freshSave(), seed: 3, difficulty: 'easy' };
    const coat = withMade(base, 'sealAnswer', COAT);
    if (choiceOffered(base, true) || choiceOffered(coat, false) || !choiceOffered(coat, true)) problems.push('the choice is not offered only with the coat held as she lands');
    if (!choiceOffered(withMade(base, COAT), true)) problems.push('a hand-made save with the coat and no answer is not offered the choice');
    const none = chooseCoat(base, 'give');
    if (none.save !== base || none.given || !none.line) problems.push('giving with no coat changed the save');
    const kept = chooseCoat(coat, 'keep');
    if (kept.given || kept.gave.join() !== KEPT || !sameBut(coat, kept.save, [KEPT]) || !kept.line) problems.push('keeping did not add its marker and nothing else');
    const keptAgain = chooseCoat(kept.save, 'keep');
    if (keptAgain.save !== kept.save || keptAgain.gave.length || !keptAgain.line) problems.push('keeping again changed the save');
    if (!choiceOffered(kept.save, true)) problems.push('after keeping, the choice is not offered again');
    for (const [label, from] of [['straight away', coat], ['after keeping', kept.save]] as const) {
      const given = chooseCoat(from, 'give');
      if (!given.given || given.gave.join() !== GIVEN || !sameBut(from, given.save, [GIVEN])) problems.push(`giving ${label} did not add its marker and nothing else`);
      if (choiceOffered(given.save, true) || holdsCoat(given.save) || wearsCoat(given.save) || !coatGiven(given.save) || !coatFound(given.save)) problems.push(`giving ${label}: the coat is still held or the choice still offered`);
      if (chooseCoat(given.save, 'give').save !== given.save || chooseCoat(given.save, 'keep').save !== given.save) problems.push(`giving ${label}: a second choice changed the save`);
      // the rock after she has gone home: the right tune keeps the save and says so
      const piper: SaveData = { ...collectItem(given.save, WHISTLE).save, made: [...given.save.made, 'confession', 'keeperNote'] };
      const blown = blowWhistle(piper, tune(piper.seed));
      if (blown.save !== piper || blown.ok || blown.gave.length || blown.line !== WHISTLE_LINES.home) problems.push(`giving ${label}: the tune afterwards said "${blown.line}"`);
    }
    for (const id of [COAT, KEPT, GIVEN]) {
      if (!isCaveThing(id) || !isThreadThing(id)) problems.push(`${id} is not a thread thing`);
      if (!MADE.some((made) => made.id === id && kindOf(made) === 'story')) problems.push(`${id} is not a made story thing`);
    }
    if (isCoatMarker(COAT) || !isCoatMarker(KEPT) || !isCoatMarker(GIVEN)) problems.push('the markers are not the two choice things');
    if (MADE.slice(-3).map((made) => made.id).join() !== [COAT, KEPT, GIVEN].join()) problems.push(`the last made things are ${MADE.slice(-3).map((made) => made.id)}`);
    if (COAT_CHOICES.length !== 2 || WAIT_CHOICES.length !== 2) problems.push('a page has other than two buttons');
    const keys = Object.keys(freshSave()).length;
    if (keys !== 10) problems.push(`the save has ${keys} keys`);
    if (ITEMS.length !== 25) problems.push(`${ITEMS.length} hidden things`);
    return `the choice is offered only with the coat held as she lands (also to a hand-made save with the coat and no answer); keep adds ${KEPT} once and nothing else, and again keeps the save; give adds ${GIVEN} once and nothing else, straight away or after keeping; after it no choice is offered and the right tune keeps the save and says she has gone home; the 3 new made things are thread things, 2 of them markers; the save has ${keys} keys; ${ITEMS.length} hidden things`;
  });

  // ---- S97: the coat's question, its page, and the words
  criterion('S97', (problems) => {
    const base: SaveData = { ...freshSave(), seed: 5, difficulty: 'easy' };
    const coatOf = (save: SaveData) => questionsView(save).find((question) => question.id === 'coat');
    const letter = coatOf(withMade(base, 'confession'));
    if (!letter || letter.answered || !letter.untold || letter.known.includes(COAT_QUESTION.caveFact)) problems.push('with the confession alone the coat question is not open, untold and without the cave');
    const seal = coatOf(withMade(base, 'confession', 'sealAnswer'));
    if (!seal || seal.answered || !seal.known.includes(COAT_QUESTION.caveFact) || seal.reads.length) problems.push("after the seal's answer the coat question does not show the cave, or is answered");
    const held = withMade(base, 'confession', 'sealAnswer', COAT);
    const found = coatOf(held);
    if (!found || !found.answered || found.untold || found.answer !== COAT_QUESTION.answer) problems.push('with the coat the question is not answered, or is still marked untold');
    if (found && (found.reads.length !== 1 || found.reads[0].id !== COAT || found.reads[0].label !== COAT_PAGE.title)) problems.push(`the coat question's Read entries are ${found.reads.map((read) => read.id)}`);
    const page = threadPage(held, COAT);
    if (!page || page.title !== COAT_PAGE.title || page.text !== COAT_PAGE.text || cavePage(held, COAT) !== COAT_PAGE) problems.push("the coat's page read again is not the page the cave opened");
    if (threadPage(base, COAT) !== null) problems.push('the coat has a page before it is found');
    const marked = withMade(held, KEPT, GIVEN);
    for (const id of CHOICE.gives) if (threadPage(marked, id) !== null || coatOf(marked)?.reads.some((read) => read.id === id)) problems.push(`${id} has a page or a Read entry`);
    const given = coatOf(marked);
    if (!given?.answered || given.answer !== COAT_QUESTION.answerGiven || given.answer === found?.answer) problems.push('the answer does not change when the coat is given back');
    if (!coatOf(withMade(base, COAT))?.answered) problems.push('the coat found before any letter does not show its question answered');
    // the words: none empty, none frightening, and the questions page holds no number
    const FRIGHTENING = ['dead', 'died', 'die', 'death', 'drown', 'drowned', 'blood', 'kill', 'killed', 'ghost', 'corpse', 'grave', 'murder', 'scream', 'monster', 'bones', 'skeleton'];
    const NUMBER_WORDS = /\d|\b(one|two|three|four|first|second|third|fourth|once|twice)\b/i;
    const waited = enterCave(withMade(base, ...POST.gives), { riding: true, hour: TIDE_PARTS.find((part) => !lowWater(base.seed, part.wait))!.wait }, true).line;
    const asked = Object.values(COAT_QUESTION);
    const texts = [
      ...Object.values(CAVE_LINES), ...Object.values(CHOICE_LINES), ...WAIT_CHOICES, ...COAT_CHOICES, COAT_PAGE.heading, COAT_PAGE.title, COAT_PAGE.text, LAST_PAGE.heading, LAST_PAGE.title, LAST_PAGE.text,
      WHISTLE_LINES.home, waited, ...asked, ...MADE.slice(-3).flatMap((made) => [made.name, made.blurb]),
    ];
    if (texts.some((text) => !text)) problems.push('a cave text is empty');
    for (const text of texts) if (FRIGHTENING.some((word) => new RegExp(`\\b${word}\\b`, 'i').test(text))) problems.push(`a frightening word in: ${text}`);
    for (const text of asked) if (NUMBER_WORDS.test(text)) problems.push(`a number in the questions page's text: ${text}`);
    if (texts.some((text) => /cloak|\bskin\b/i.test(text))) problems.push('the coat is called something other than a seal coat');
    return `the coat question shows the cave only after the seal's answer; the coat answers it and it is then not marked untold, with 1 Read entry whose page is the page the cave opened; the 2 markers have no page and no Read entry; the answer changes when the coat is given back; ${texts.length} texts, none empty, none with a frightening word; the questions page's ${asked.length} new texts hold no number`;
  });

  // ---- S98: the seal who has gone home, on a test sea
  criterion('S98', (problems) => {
    const SEEDS = 50, MINUTES = 10, DT = 1 / 30;
    // S86's island without its lagoon and pool: round, the west shore the game's west beach, a headland in the north
    const CENTRE: V2 = [SEAL.landing[0] + 400, SEAL.landing[1]], SLOPE = 0.11, SHELF = 5;
    const LAND: { at: V2; radius: number }[] = [{ at: CENTRE, radius: 400 }, { at: [CENTRE[0], CENTRE[1] - 460], radius: 80 }];
    const depth = (x: number, z: number) => Math.min(30, ...LAND.map((land) => (Math.hypot(x - land.at[0], z - land.at[1]) - land.radius - SHELF) * SLOPE));
    const BEACH: V2 = [ROCK.at[0] + 2, ROCK.at[1]];
    const SHORES: V2[] = [[CENTRE[0] + 402, CENTRE[1]], [CENTRE[0], CENTRE[1] - 542], [CENTRE[0] + 30, CENTRE[1] + 402], BEACH];
    const fromHome = (state: SealState) => Math.hypot(state.x - SEAL.home[0], state.z - SEAL.home[1]);
    const LEAVING = ['walkDown', 'swimOut'];
    let farthest = 0, fastest = 0, shallowest = Infinity, dayFrames = 0, drawnByDay = 0, turnedBack = 0, cases = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      // the coat is given at a different moment for each seed: ashore, walking up, swimming in, or afloat far away
      const giveIn = (['ashore', 'walkUp', 'swimIn', 'watch'] as const)[seed % 4];
      let state = sealStart(seed);
      let player = BEACH, gone = false, called = true, leftBeach = false, landingsAtGift = 0, nightSince = -1;
      let a = seed * 104729;
      const rand = () => (a = (a * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const total = Math.round((MINUTES * 60) / DT);
      for (let frame = 0; frame < total; frame++) {
        const t = frame * DT;
        if (!gone && giveIn === 'watch' && state.landings > 0 && !LANDING_MODES.includes(state.mode)) player = SHORES[0];
        if (!gone && state.mode === giveIn && (giveIn !== 'watch' || Math.hypot(state.x - player[0], state.z - player[1]) < 150)) {
          gone = true;
          landingsAtGift = state.landings;
          cases++;
        }
        // after the gift: the player jumps between shores every 40 s, calls her every 25 s, and nights fall
        const night = gone && Math.floor(t / 90) % 3 === 2;
        if (gone && frame % Math.round(40 / DT) === 0) player = SHORES[Math.floor(rand() * SHORES.length)];
        if (gone && frame % Math.round(25 / DT) === 0) called = true;
        nightSince = night ? (nightSince < 0 ? t : nightSince) : -1;
        const before = state;
        state = sealStep(state, { player, answered: true, called, depth, gone, night }, DT);
        called = false;
        if (!gone) continue;
        const moved = Math.hypot(state.x - before.x, state.z - before.z);
        if (before.mode !== 'hidden') {
          fastest = Math.max(fastest, moved / DT);
          if (moved > SEAL.swim * DT + 1e-6) problems.push(`seed ${seed}, ${t.toFixed(1)} s: she moved ${moved.toFixed(2)} m in a frame while ${before.mode}`);
          if (state.mode === 'hidden' && before.mode !== 'dive') problems.push(`seed ${seed}, ${t.toFixed(1)} s: she went from ${before.mode} without a dive`);
        }
        if (state.landings !== landingsAtGift) problems.push(`seed ${seed}, ${t.toFixed(1)} s: she landed after the coat was given`);
        const landing = LANDING_MODES.includes(state.mode);
        if (landing && !LEAVING.includes(state.mode)) problems.push(`seed ${seed}, ${t.toFixed(1)} s: she is ${state.mode} after the coat was given`);
        if (landing && leftBeach) problems.push(`seed ${seed}, ${t.toFixed(1)} s: she came back to the beach (${state.mode})`);
        if (!landing) leftBeach = true;
        if (!landing && before.mode !== state.mode && LANDING_MODES.includes(before.mode) && giveIn !== 'ashore') turnedBack++;
        if (!sealDrawn(state)) continue;
        if (!landing) {
          const here = depth(state.x, state.z);
          shallowest = Math.min(shallowest, here);
          if (here < SEAL.floatDepth) problems.push(`seed ${seed}, ${t.toFixed(1)} s: ${state.mode} in ${here.toFixed(2)} m of sea`);
          if (state.mode !== 'dive') farthest = Math.max(farthest, fromHome(state));
        }
        if (fromHome(state) > SEAL.homeWater && !landing && state.mode !== 'dive') problems.push(`seed ${seed}, ${t.toFixed(1)} s: ${state.mode} ${fromHome(state).toFixed(0)} m from her home water`);
        if (night && t - nightSince > 5) problems.push(`seed ${seed}, ${t.toFixed(1)} s: drawn ${(t - nightSince).toFixed(1)} s into the night`);
        if (!night) drawnByDay++;
      }
      if (!gone) problems.push(`seed ${seed}: she was never ${giveIn}, so the coat was never given`);
      dayFrames += total;
    }
    if (!drawnByDay) problems.push('she was never drawn by day after the coat was given');
    return `${SEEDS} seeds x ${MINUTES} simulated minutes at ${Math.round(1 / DT)} steps a second, the coat given while she was ashore, walking up, swimming in or afloat far off (${cases} cases), then the player jumping between 4 shores with a call every 25 s: her landing count never rises and she never returns to the beach; outside the beach and a dive she is never drawn farther than ${farthest.toFixed(1)} m from her home water (limit ${SEAL.homeWater} m); she is never drawn more than 5 s into a night; her fastest move is ${fastest.toFixed(2)} m/s (her speed ${SEAL.swim}) and the shallowest sea under her ${shallowest.toFixed(2)} m (needs ${SEAL.floatDepth}); drawn on ${drawnByDay} day frames`;
  });

  // ---- S99: the swimmer's speed
  criterion('S99', (problems) => {
    const base: SaveData = { ...freshSave(), seed: 1, difficulty: 'easy' };
    const cases: [string, SaveData, number][] = [
      ['no coat', base, 1], ['the coat found', withMade(base, COAT), 1], ['the coat kept', withMade(base, COAT, KEPT), COAT_SWIM],
      ['kept, then given', withMade(base, COAT, KEPT, GIVEN), 1], ['given straight away', withMade(base, COAT, GIVEN), 1], ['a hand-made save with the keeping marker and no coat', withMade(base, KEPT), 1],
    ];
    for (const [label, save, factor] of cases) if (swimFactor(save) !== factor) problems.push(`${label}: the factor is ${swimFactor(save)}, not ${factor}`);
    if (COAT_SWIM !== 1.6) problems.push(`the coat's factor is ${COAT_SWIM}`);
    return `the swim factor is ${COAT_SWIM} with the coat kept and not given, and exactly 1 in the ${cases.length - 1} other cases (no coat; the coat found; kept then given; given straight away; the keeping marker alone)`;
  });
}

process.exit(failed ? 1 : 0);
