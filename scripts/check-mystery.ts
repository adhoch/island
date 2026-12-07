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
import { actStep, bringRaft, collectItem, combine, nextStep, openChest, seeMark, storyDone, type ActContext } from '../src/game/rules';
import { PULSE_READY, RECHARGE_SECONDS, SHOW_SECONDS, nearestOnMap, pressPulse, pulseCharge, pulseRefusal, pulseWanted, stepPulse, type PulseState } from '../src/game/pulse';
import { CHEST, MARKS, MOORINGS, NIGHT_FOR_TORCH, RAFT_SPEED, isSea } from '../src/game/voyage';
import { TOUCH_BUTTONS } from '../src/player/Touch';
import {
  DIAL, KEY_HALVES, MESSAGES, NOTE, PLACES, RESTS, SIGHT_BEARING, SIGNS, SKERRY_BEARING, STEPS, bearing, bearingToBeamAngle, compassPoint,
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
  const given = new Set([...STEPS.flatMap((step) => step.gives), ...CHEST.gives]);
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
  if (DIAL.easy.points !== 8 || DIAL.hard.points !== 16) problems.push('the dial does not offer 8 signs on Easy and 16 points on Hard');
  const atDial: SaveData = { ...start('hard'), step: STEPS.findIndex((step) => step.kind === 'dial'), made: ['signalLens'] };
  if (actStep(atDial, 'lamp', rightContext(atDial)).message !== 'needKey') problems.push('Hard: the dial works without the cipher key');
  if (!actStep({ ...atDial, difficulty: 'easy' }, 'lamp', rightContext({ ...atDial, difficulty: 'easy' })).ok) problems.push('Easy: the dial needs the cipher key');
  return `${STEPS.length} pages: Easy one sentence with a picture clue, Hard prose with paces; dial 8 signs / 16 points; Hard needs the key`;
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
  const blank = start('easy');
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

// ---- S27: the chest opens after five marks and gives the sail
criterion('S27', (problems) => {
  let save = start('easy');
  const context = { scoped: true, torch: true, night: 1 };
  for (const mark of MARKS.slice(0, 4)) save = seeMark(save, mark.id, context).save;
  const early = openChest(save);
  if (early.save !== save || early.message !== 'chestLocked') problems.push('the chest did not refuse with four marks');
  save = seeMark(save, MARKS[4].id, context).save;
  const opened = openChest(save);
  if (!opened.ok || opened.gave.join() !== 'sail' || !has(opened.save).includes('sail')) problems.push('the chest did not give the sail after five marks');
  const again = openChest(opened.save);
  if (again.save !== opened.save || again.message !== 'chestEmpty') problems.push('the chest opened twice');
  if (!thing('sail')) problems.push('the sail is not a thing');
  if (RAFT_SPEED.plain !== 6 || RAFT_SPEED.sail !== 9) problems.push('raft speeds are not 6 and 9 m/s');
  return `with four marks the chest stays shut and says "${MESSAGES[early.message!]}"; with five it opens and gives the ${opened.gave.join()}; a second opening gives nothing ("${MESSAGES[again.message!]}"); raft speeds in the data ${RAFT_SPEED.plain} and ${RAFT_SPEED.sail} m/s`;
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

// ---- S40: the save keeps its shape; the helper switch's flag still loads
criterion('S40', (problems) => {
  const keys = Object.keys(freshSave()).sort().join();
  const at4eece43 = ['seed', 'found', 'equipped', 'finder', 'made', 'used', 'step', 'difficulty', 'raftAt', 'marks'].sort().join();
  if (keys !== at4eece43) problems.push(`a fresh save's keys are ${keys}`);
  const off = parseSave(JSON.parse(JSON.stringify({ ...freshSave(), finder: false })));
  if (off?.finder !== false) problems.push('a save with the helper switched off did not load with it off');
  if (off && pressPulse(PULSE_READY, pulseWanted(off).items.length > 0).phase !== 'showing') problems.push('a save with the helper switched off has no pulse');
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

process.exit(failed ? 1 : 0);
