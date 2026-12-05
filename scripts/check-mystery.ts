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
import { actStep, collectItem, combine, helperPlace, nextStep, storyDone, type ActContext } from '../src/game/rules';
import {
  DIAL, KEY_HALVES, NOTE, PLACES, RESTS, SIGHT_BEARING, SIGNS, SKERRY_BEARING, STEPS, bearing, bearingToBeamAngle, compassPoint,
  decode, distance, entryText, headingToBearing, pictureClue, pointBearing, pointName, type V2,
} from '../src/game/story';
import { ISLETS, LIGHTHOUSE } from '../src/world/layout';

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

/** the context in which the waiting step succeeds */
function rightContext(save: SaveData): ActContext {
  return { night: NIGHT, facing: SIGHT_BEARING, pick: DIAL[save.difficulty].answer };
}

/** play the story to its end, combining whatever a step says is missing. Returns the saves along the way */
function playThrough(difficulty: Difficulty, problems: string[]) {
  let save = start(difficulty);
  const trail = [save];
  for (let guard = 0; guard < 100 && !storyDone(save); guard++) {
    const step = nextStep(save)!;
    // no other step can be taken now, early or out of turn
    for (const other of STEPS) {
      if (other.id !== step.id && actStep(save, other.id, rightContext(save)).save !== save) problems.push(`${difficulty}: step ${other.id} could be taken while waiting for ${step.id}`);
    }
    let outcome = step.kind === 'combine' ? combine(save, 'tornLeft', 'tornRight') : actStep(save, step.id, rightContext(save));
    if (!outcome.ok && outcome.message === 'needLens') outcome = { ...combine(save, 'ring', 'lens'), ok: false };
    else if (!outcome.ok && outcome.message === 'needKey') outcome = { ...combine(save, 'keyA', 'keyB'), ok: false };
    if (outcome.save === save) {
      problems.push(`${difficulty}: stuck at step ${step.id} (${outcome.message ?? 'no move'})`);
      break;
    }
    save = outcome.save;
    trail.push(save);
  }
  if (!storyDone(save)) problems.push(`${difficulty}: the story did not finish`);
  return trail;
}

// ---- S2: completable in order on both difficulties, nothing early, no dead end, every landmark visited
criterion('S2', (problems) => {
  for (const difficulty of ['easy', 'hard'] as const) playThrough(difficulty, problems);
  const visited = STEPS.map((step) => (step.place ? PLACES[step.place].name : 'the bag'));
  for (const needed of ['the spawn beach', 'the jungle trail', 'the waterfall pool', 'the top of the falls', 'the village', 'the north cliffs', 'the lighthouse', 'the skerry']) {
    if (!visited.includes(needed)) problems.push(`no step at ${needed}`);
  }
  return `both difficulties finish in ${STEPS.length} steps; places in order: ${visited.join(' > ')}`;
});

// ---- S3: every thing obtainable, every recipe makeable, a wrong pair changes nothing, places clear of hide spots
criterion('S3', (problems) => {
  const given = new Set(STEPS.flatMap((step) => step.gives));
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
    const easy = entryText(index, 'easy'), hard = entryText(index, 'hard');
    if ((easy.match(/[.!?](\s|$)/g) ?? []).length !== 1) problems.push(`${step.id}: the Easy page is not one sentence`);
    if (hard.length <= easy.length) problems.push(`${step.id}: the Hard page is not fuller than the Easy one`);
    if (/[{}]/.test(hard)) problems.push(`${step.id}: the Hard page has an unfilled blank`);
    const clue = pictureClue(index);
    // every page but the last leads somewhere, except the keeper's book: the dial it leads to is on the same shelf
    const nextIsHere = step.id === 'note';
    if (index < STEPS.length - 1 && !clue && !nextIsHere) problems.push(`${step.id}: no picture clue to the next place`);
    if (clue && nextIsHere) problems.push(`${step.id}: a picture clue that points from a place to itself`);
    if (clue && step.hard.includes('{lead}') && !hard.includes(`${clue.paces} paces`)) problems.push(`${step.id}: the Hard page does not give the pace count`);
  });
  const waiting: SaveData = { ...start('easy'), step: 1 };
  if (helperPlace(waiting) !== PLACES.stone1) problems.push('Easy: the helper does not point at the waiting step');
  if (helperPlace({ ...waiting, difficulty: 'hard' }) !== null) problems.push('Hard: the helper points at a story step');
  if (DIAL.easy.points !== 8 || DIAL.hard.points !== 16) problems.push('the dial does not offer 8 signs on Easy and 16 points on Hard');
  const atDial: SaveData = { ...start('hard'), step: STEPS.findIndex((step) => step.kind === 'dial'), made: ['signalLens'] };
  if (actStep(atDial, 'lamp', rightContext(atDial)).message !== 'needKey') problems.push('Hard: the dial works without the cipher key');
  if (!actStep({ ...atDial, difficulty: 'easy' }, 'lamp', rightContext({ ...atDial, difficulty: 'easy' })).ok) problems.push('Easy: the dial needs the cipher key');
  return `${STEPS.length} pages: Easy one sentence with a picture clue, Hard prose with paces; helper leads on Easy only; dial 8 signs / 16 points; Hard needs the key`;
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

process.exit(failed ? 1 : 0);
