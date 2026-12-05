/**
 * The Keeper's Log, checked in the running game: drives the preview build in headless Chrome through window.__island.
 *
 *   pnpm build && pnpm walk:mystery --out <dir> [--smoke]
 *
 * --out is required: screenshots and measurements go there (nothing is written anywhere else).
 * --smoke only boots the game, waits for it to be ready and fails on any page error.
 * Prints one line per criterion, "PASS S<n> ..." or "FAIL S<n> ...", and exits 1 if any failed.
 * Set ISLAND_DISPLAY=headless to keep the window off the screen (a ~/.island-display file overrides it).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { argv, ensureServer, launch } from './lib/browser';

const a = argv();
const out = a.get('out', '');
if (!out) {
  console.error('mystery-walk: --out <dir> is required');
  process.exit(2);
}
mkdirSync(out, { recursive: true });

let failed = false;
const pass = (id: string, text: string) => console.log(`PASS ${id} ${text}`);
const fail = (id: string, text: string) => {
  failed = true;
  console.log(`FAIL ${id} ${text}`);
};

const server = await ensureServer('preview');
// (no persistent profile: the default one lives on a drive this machine may not have)
const L = await launch({ width: 1280, height: 720 });
const page = L.page;
const pageErrors = () => L.console.filter((line) => line.startsWith('[pageerror]'));

/** load the game and wait until it is ready; `query` is added to the automated-run flags */
async function boot(query: string) {
  await page.goto(`${server.url}?test=1&mute=1&freeze=1&weather=clear&${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const w = window as unknown as { __island?: { error?: string; ready?: unknown } };
    return !!w.__island && (!!w.__island.error || typeof w.__island.ready === 'function');
  }, null, { timeout: 180000 });
  const error = await page.evaluate(() => (window as unknown as { __island?: { error?: string } }).__island?.error ?? null);
  if (error) throw new Error(error);
  await page.evaluate(() => (window as unknown as { __island: { ready: () => Promise<boolean> } }).__island.ready());
}

/** evaluate a source string in the page with `api` (window.__island), `ctx` and `game` in scope */
const ev = <T>(source: string) => page.evaluate(`(async () => { const api = window.__island; const ctx = api.ctx; const game = ctx.game; ${source} })()`) as Promise<T>;

const SAVE_KEY = 'island-hunt-v1';
const wait = (ms: number) => page.waitForTimeout(ms);
const key = async (code: string) => {
  await page.keyboard.press(code);
  await wait(250);
};
interface PlayerState { pos: [number, number, number]; heading: number; state: string; waterDepth: number }
interface GameState {
  found: string[]; bag: string[]; step: number; next: string | null; done: boolean; difficulty: string; beamHeld: boolean;
  hidden: { id: string; x: number; y: number; z: number }[];
  places: Record<string, { x: number; y: number; z: number }>;
  rests: Record<string, { x: number; y: number; z: number }>;
}
const game = () => ev<GameState>('return game.state()');
const player = () => ev<PlayerState>('return api.player()');
const gameTime = () => ev<number>('return ctx.engine.time');
const pipelines = () => ev<number>('return ctx.engine.pipelinesCompiled + ctx.engine.pipelinesPending');
const promptText = () => page.evaluate(() => {
  const prompt = document.querySelector<HTMLElement>('#hunt .prompt');
  return prompt && prompt.style.opacity === '1' ? (prompt.lastChild?.textContent ?? '') : '';
});
const shownOnScreen = (selector: string) => page.evaluate((sel) => {
  const node = document.querySelector<HTMLElement>(sel);
  return !!node && getComputedStyle(node).display !== 'none';
}, selector);
const said = () => page.evaluate(() => {
  const say = document.querySelector<HTMLElement>('#hunt .say');
  return say?.classList.contains('on') ? say.textContent ?? '' : '';
});

/** wait until nothing is loading or compiling */
async function settled() {
  for (let quiet = 0, tries = 0; quiet < 3 && tries < 200; tries++) {
    quiet = (await ev<boolean>('return ctx.isBusy()')) ? 0 : quiet + 1;
    await wait(100);
  }
}

/** put the player down exactly at x, z and report where they ended up */
async function placeAt(x: number, z: number, yaw = 0) {
  await ev(`api.placePlayer(${x}, ${z}, ${yaw}); ctx.cameraRig.snapBehind(${yaw});`);
  await wait(350);
  const p = await player();
  return { ...p, push: Math.hypot(p.pos[0] - x, p.pos[2] - z) };
}

/** stand beside a landmark: the first of eight spots 1.3 m round it where the player stands on the ground, unpushed */
async function standBeside(at: { x: number; z: number }, radius = 1.3) {
  let best: (Awaited<ReturnType<typeof placeAt>> & { x: number; z: number }) | null = null;
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const x = at.x + Math.sin(angle) * radius, z = at.z - Math.cos(angle) * radius;
    // face the landmark
    const p = await placeAt(x, z, angle + Math.PI);
    if (p.state === 'ground' && p.push <= 0.3) return { ...p, x, z };
    if (!best || p.push < best.push) best = { ...p, x, z };
  }
  return best!;
}

/** walk or swim toward x, z, re-aiming every quarter second, until within `tolerance` or `maxSeconds` of game time */
async function steerTo(x: number, z: number, action: string, tolerance: number, maxSeconds: number) {
  const t0 = await gameTime();
  for (;;) {
    const p = await player();
    const dx = x - p.pos[0], dz = z - p.pos[2];
    if (Math.hypot(dx, dz) <= tolerance) return true;
    if ((await gameTime()) - t0 > maxSeconds) return false;
    await ev(`api.act('${action}', 0.25, ${Math.atan2(dx, -dz)})`);
    await wait(110);
  }
}

const measurements: Record<string, unknown> = {};

/** S8: the compass reads the camera's bearing */
async function checkCompass() {
  const readings: string[] = [];
  let worst = 0;
  for (const [yaw, expected] of [[0, 0], [Math.PI / 2, 90], [Math.PI, 180], [(Math.PI * 3) / 2, 270]]) {
    await placeAt(596, 34, yaw);
    await wait(400);
    const reading = Number(await page.evaluate(() => document.getElementById('compass')?.dataset.bearing ?? 'NaN'));
    const off = Math.abs(((reading - expected + 540) % 360) - 180);
    worst = Math.max(worst, off);
    readings.push(`${expected}:${reading}`);
  }
  if (!(worst <= 2)) fail('S8', `compass off by ${worst.toFixed(1)} degrees (${readings.join(' ')})`);
  else pass('S8', `compass reads ${readings.join(' ')} facing N, E, S, W (worst error ${worst.toFixed(1)} degrees)`);
}

/** S5(a): every hide spot and landmark is on reachable ground, or floats on swim-deep water */
async function checkSpots(state: GameState) {
  const rows: Record<string, unknown>[] = [];
  const problems: string[] = [];
  const height = (x: number, z: number) => ev<{ ground: number; water: number }>(`return { ground: ctx.hf.height(${x}, ${z}), water: ctx.hf.waterLevel(${x}, ${z}) }`);
  const SWIM_DEEP = 1.32;
  // hide spots: every spot of every item (taken from the source, so all seeds are covered), stood on exactly
  const { ITEMS } = await import('../src/game/items');
  for (const item of ITEMS) {
    for (const spot of item.spots) {
      const [x, z] = spot.at;
      const h = await height(x, z);
      const p = await placeAt(x, z);
      const row = { kind: 'hide spot', id: item.id, x, z, ground: +h.ground.toFixed(2), water: +h.water.toFixed(2), state: p.state, push: +p.push.toFixed(2) };
      rows.push(row);
      if (spot.float) {
        if (h.water - h.ground < SWIM_DEEP) problems.push(`${item.id} floats at ${x},${z} on water only ${(h.water - h.ground).toFixed(2)} m deep`);
      } else if (p.state !== 'ground' || p.push > 0.3) problems.push(`${item.id} at ${x},${z}: state ${p.state}, pushed ${p.push.toFixed(2)} m`);
    }
  }
  // story places: things picked up are stood on exactly; landmarks are solid, so the player stands beside them
  const { PLACES } = await import('../src/game/story');
  const lying = ['bottle', 'tornLeft'];
  for (const [id, at] of [...Object.entries(state.places), ...Object.entries(state.rests)]) {
    const h = await height(at.x, at.z);
    const place = (PLACES as Record<string, { float?: boolean; watchRoom?: boolean }>)[id];
    if (place?.float) {
      rows.push({ kind: 'floating', id, x: at.x, z: at.z, ground: +h.ground.toFixed(2), water: +h.water.toFixed(2) });
      if (h.water - h.ground < SWIM_DEEP) problems.push(`${id} floats on water only ${(h.water - h.ground).toFixed(2)} m deep`);
      continue;
    }
    const p = lying.includes(id) || place?.watchRoom ? await placeAt(at.x, at.z) : await standBeside(at);
    rows.push({ kind: place?.watchRoom ? 'watch room' : lying.includes(id) ? 'pickup' : 'landmark (stood beside)', id, x: at.x, z: at.z, ground: +h.ground.toFixed(2), water: +h.water.toFixed(2), standY: p.pos[1], state: p.state, push: +p.push.toFixed(2) });
    if (p.state !== 'ground' || p.push > 0.3) problems.push(`${id}: state ${p.state}, pushed ${p.push.toFixed(2)} m`);
    if (place?.watchRoom && Math.abs(p.pos[1] - at.y) > 0.3) problems.push(`${id}: stood at height ${p.pos[1]}, the watch room floor is at ${at.y.toFixed(2)}`);
  }
  measurements.spots = rows;
  for (const row of rows) console.log(`  spot ${JSON.stringify(row)}`);
  if (problems.length) for (const problem of problems) fail('S5', `(a) ${problem}`);
  else pass('S5', `(a) ${rows.length} hide spots and landmarks on reachable ground or swim-deep water; ground and water heights listed above`);
}

/** S5(b): up the lighthouse stair on foot, from outside the door to the watch-room floor */
async function checkStair() {
  const lh = await ev<{ x: number; z: number; doorA: number; aStart: number; total: number; floorY: number; galleryY: number; ri0: number; ri1: number; rwi: number }>(`
    const l = ctx.lighthouse;
    return { x: l.x, z: l.z, doorA: l.doorA, aStart: l.aStart, total: l.turns * Math.PI * 2, floorY: l.baseY + 0.15, galleryY: l.galleryY, ri0: l.ri(l.baseY), ri1: l.ri(l.galleryY), rwi: 1.7 };`);
  const at = (angle: number, radius: number) => [lh.x + Math.cos(angle) * radius, lh.z + Math.sin(angle) * radius] as const;
  const [sx, sz] = at(lh.doorA, 5.2);
  await placeAt(sx, sz, 0);
  const t0 = await gameTime();
  let ok = await steerTo(...at(lh.doorA, 1.2), 'walk', 0.35, 30);
  // the stair: a helix along the wall, climbed a fifth of a radian at a time
  const turns = Math.ceil(lh.total / 0.2);
  for (let i = 1; ok && i <= turns; i++) {
    const f = i / turns;
    const radius = (lh.ri0 + (lh.ri1 - lh.ri0) * f) - 0.55;
    ok = await steerTo(...at(lh.aStart + lh.total * f, radius), 'walk', 0.3, 12);
    if (!ok) {
      const p = await player();
      console.log(`  stair: stuck at ${(f * 100).toFixed(0)} % of the climb, at ${p.pos.map((v) => v.toFixed(2)).join(', ')} (${p.state})`);
    }
  }
  // a last step off the top tread onto the floor
  if (ok) await steerTo(...at(lh.aStart + lh.total + 0.5, 1.15), 'walk', 0.3, 8);
  await wait(400);
  const p = await player();
  const seconds = (await gameTime()) - t0;
  const fromAxis = Math.hypot(p.pos[0] - lh.x, p.pos[2] - lh.z);
  measurements.stair = { seconds, end: p.pos, state: p.state, galleryY: lh.galleryY, fromAxis };
  await page.screenshot({ path: `${out}/watch-room.png` });
  if (p.state === 'ground' && Math.abs(p.pos[1] - lh.galleryY) <= 0.3 && fromAxis <= lh.rwi && seconds < 240) pass('S5', `(b) walked the stair to the watch room in ${seconds.toFixed(0)} s of game time: feet at ${p.pos[1].toFixed(2)} (floor ${lh.galleryY.toFixed(2)}), ${fromAxis.toFixed(2)} m from the axis`);
  else fail('S5', `(b) stair walk ended ${p.state} at height ${p.pos[1].toFixed(2)} (floor ${lh.galleryY.toFixed(2)}), ${fromAxis.toFixed(2)} m from the axis, after ${seconds.toFixed(0)} s`);
}

/** S5(c): the swim from the end of the main jetty to the skerry */
async function checkSwim(state: GameState) {
  const skerry = state.places.shelter;
  await placeAt(-452, 386, Math.PI);
  const t0 = await gameTime();
  let arrived = false, swam = false;
  for (;;) {
    const p = await player();
    swam ||= p.state === 'swim';
    const distance = Math.hypot(skerry.x - p.pos[0], skerry.z - p.pos[2]);
    if (distance <= 9 && p.state === 'ground') {
      arrived = true;
      break;
    }
    if ((await gameTime()) - t0 > 120) break;
    await ev(`api.act('sprint', 0.25, ${Math.atan2(skerry.x - p.pos[0], -(skerry.z - p.pos[2]))})`);
    await wait(110);
  }
  const p = await player();
  const seconds = (await gameTime()) - t0;
  // then on foot up the rock to the captain's locker, close enough to open it
  const walkedUp = arrived && (await steerTo(skerry.x, skerry.z, 'walk', 2.2, 40));
  const atLocker = await player();
  measurements.swim = { seconds, end: p.pos, state: p.state, swam, walkedUp, atLocker: atLocker.pos };
  await page.screenshot({ path: `${out}/skerry.png` });
  if (arrived && swam && walkedUp) pass('S5', `(c) swam from the jetty to the skerry in ${seconds.toFixed(0)} s of game time, stood up ${Math.hypot(skerry.x - p.pos[0], skerry.z - p.pos[2]).toFixed(1)} m from its centre, and walked up to the locker`);
  else if (arrived && swam) fail('S5', `(c) reached the skerry but could not walk up to the locker (stopped at ${atLocker.pos.map((v) => v.toFixed(1)).join(', ')}, ${atLocker.state})`);
  else fail('S5', `(c) the swim ended ${p.state} ${Math.hypot(skerry.x - p.pos[0], skerry.z - p.pos[2]).toFixed(1)} m from the skerry after ${seconds.toFixed(0)} s (swam: ${swam})`);
}

const pipelineLog: string[] = [];
let pipelineProblems = 0;
/** S12(b): a scenery step must not compile anything */
async function noCompile(name: string, action: () => Promise<void>) {
  await settled();
  const before = await pipelines();
  await action();
  await wait(600);
  const after = await pipelines();
  pipelineLog.push(`${name} ${before}>${after}`);
  if (after > before) {
    pipelineProblems++;
    fail('S12', `(b) ${name} compiled ${after - before} pipelines (${before} before, ${after} after)`);
  }
}

async function openBag() {
  if (!(await shownOnScreen('#hunt .book.on'))) await key('KeyJ');
}
async function closeBag() {
  if (await shownOnScreen('#hunt .book.on')) await key('KeyJ');
}
async function combineInBag(a: string, b: string) {
  await openBag();
  await page.click('#hunt [data-action="combine"]');
  await page.click(`#hunt [data-thing="${a}"]`);
  await page.click(`#hunt [data-thing="${b}"]`);
  await wait(250);
  await closeBag();
}

/** stand at the waiting step's place and press the grab key */
async function doStep(id: string, yaw?: number) {
  const state = await game();
  if (state.next !== id) throw new Error(`expected to be waiting for ${id}, the story waits for ${state.next}`);
  const place = (await import('../src/game/story')).STEPS.find((step) => step.id === id)!.place!;
  const at = state.places[place];
  const exact = ['bottle', 'tornLeft', 'tin', 'logStand', 'dial'].includes(place);
  if (exact) await placeAt(at.x, at.z, yaw ?? 0);
  else {
    const stood = await standBeside(at);
    if (yaw !== undefined) await placeAt(stood.x, stood.z, yaw);
  }
  await wait(300);
  const prompt = await promptText();
  await key('KeyE');
  return prompt;
}

/** play the whole story on one difficulty, checking the live criteria on the way */
async function playStory(difficulty: 'easy' | 'hard') {
  const story = await import('../src/game/story');
  await page.evaluate((k) => localStorage.removeItem(k), SAVE_KEY);
  await boot('tod=noon');
  await settled();
  const sceneLights = () => ev<string[]>('const ids = []; ctx.engine.scene.traverse((o) => { if (o.isLight) ids.push(o.uuid); }); return ids.sort();');
  let lights = await sceneLights();
  if (difficulty === 'hard') {
    await openBag();
    await page.click('#hunt [data-action="difficulty"]');
    await closeBag();
  }
  if ((await game()).difficulty !== difficulty) throw new Error(`could not set difficulty ${difficulty}`);

  if (difficulty === 'easy') {
    await checkCompass();
    await checkSpots(await game());
    await checkStair();
    await checkSwim(await game());
  }

  // ---- step 1: the bottle
  await doStep('bottle');
  let state = await game();
  if (state.step !== 1) throw new Error('the bottle was not picked up');

  // S7 (live): the page in the bag and the helper differ by difficulty
  {
    await placeAt(596, 34, 0);
    await wait(400);
    const p = await player();
    const far = await page.evaluate(() => {
      const helper = document.querySelector<HTMLElement>('#hunt .helper');
      return helper && helper.style.display !== 'none' ? helper.querySelector('span')?.textContent ?? '' : '';
    });
    const toStone = Math.hypot(state.places.stone1.x - p.pos[0], state.places.stone1.z - p.pos[2]);
    const reach = (h: { x: number; y: number; z: number }) => Math.hypot(h.x - p.pos[0], h.z - p.pos[2], (h.y - p.pos[1]) * 0.5);
    const nearest = [...state.hidden].sort((m, n) => reach(m) - reach(n))[0];
    const toItem = Math.hypot(nearest.x - p.pos[0], nearest.z - p.pos[2]);
    const helperMetres = Number(far.replace(/[^0-9.]/g, ''));
    await openBag();
    const pageText = await page.evaluate(() => document.querySelector('#hunt .entry p')?.textContent ?? '');
    const hasClue = await page.evaluate(() => !!document.querySelector('#hunt .entry .clue svg'));
    const degrees = await page.evaluate(() => document.querySelector('#compass .degrees')?.textContent ?? '');
    await page.screenshot({ path: `${out}/bag-${difficulty}.png` });
    await closeBag();
    const problems: string[] = [];
    if (pageText !== story.entryText(0, difficulty)) problems.push(`the log page reads "${pageText.slice(0, 60)}..."`);
    if (difficulty === 'easy') {
      if (!hasClue) problems.push('no picture clue on the Easy page');
      if (Math.abs(helperMetres - toStone) > 2) problems.push(`the helper shows ${far}, the next story place is ${toStone.toFixed(0)} m away`);
      if (degrees) problems.push('the Easy compass shows degrees');
    } else {
      if (hasClue) problems.push('a picture clue on the Hard page');
      if (Math.abs(helperMetres - toItem) > 2 || Math.abs(toItem - toStone) <= 2) problems.push(`the helper shows ${far}; nearest hidden item ${toItem.toFixed(0)} m, story place ${toStone.toFixed(0)} m`);
      if (!/^\d+°$/.test(degrees)) problems.push(`the Hard compass shows "${degrees}", not degrees`);
    }
    if (problems.length) for (const problem of problems) fail('S7', `${difficulty}: ${problem}`);
    else pass('S7', `${difficulty}: page text matches, ${difficulty === 'easy' ? `picture clue shown, helper leads to the story (${far})` : `no picture clue, helper leads to the nearest item not the story (${far}), compass in degrees (${degrees})`}`);
  }

  // ---- step 2: the first marker stone
  if (difficulty === 'easy') {
    // S15: with the bag open nothing in the world can be triggered
    await standBeside(state.places.stone1);
    await openBag();
    await page.keyboard.press('KeyE');
    await wait(250);
    const whileOpen = (await game()).step;
    // S15: the new-hunt button says, on its second tap, that the story starts over too
    await page.click('#hunt [data-action="newHunt"]');
    const warning = await page.evaluate(() => document.querySelector('#hunt [data-action="newHunt"]')?.textContent ?? '');
    await closeBag();
    // S15: photo mode and a hidden HUD hide the compass and everything the hunt draws
    await key('KeyP');
    const inPhoto = [await shownOnScreen('#compass'), await shownOnScreen('#hunt')];
    await key('KeyP');
    await ev('api.hud(false)');
    await wait(250);
    const hudOff = [await shownOnScreen('#compass'), await shownOnScreen('#hunt')];
    await ev('api.hud(true)');
    await wait(250);
    const back = [await shownOnScreen('#compass'), await shownOnScreen('#hunt')];
    const problems: string[] = [];
    if (whileOpen !== 1) problems.push('a story step fired with the bag open');
    if (!/story/i.test(warning)) problems.push(`the new-hunt confirmation says "${warning}"`);
    if (inPhoto.some(Boolean)) problems.push('compass or hunt UI visible in photo mode');
    if (hudOff.some(Boolean)) problems.push('compass or hunt UI visible after __island.hud(false)');
    if (!back.every(Boolean)) problems.push('compass or hunt UI did not come back');
    measurements.ui = { whileOpen, warning, inPhoto, hudOff, back };
    if (problems.length) for (const problem of problems) fail('S15', problem);
    else pass('S15', `hidden in photo mode and after __island.hud(false), back afterwards; no step fires with the bag open; new-hunt confirmation: "${warning}"`);
  }
  await noCompile('read stone', async () => void (await doStep('stone1')));

  // ---- steps 3 and 4: the two halves of the map
  await doStep('tornLeft');
  if (difficulty === 'easy') {
    // S6: a reload carries on from the save
    const before = await game();
    await boot('tod=noon');
    await settled();
    // (a new page load builds a new scene: its lights at ready are the ones to compare with from here on)
    lights = await sceneLights();
    const after = await game();
    if (after.step === before.step && after.bag.join() === before.bag.join() && after.found.join() === before.found.join()) pass('S6', `reload keeps the save: step ${after.step}, bag ${after.bag.join(', ')}`);
    else fail('S6', `after a reload: step ${before.step} > ${after.step}, bag ${before.bag.join()} > ${after.bag.join()}`);
  }
  await doStep('tin');
  // ---- step 5: join them
  await combineInBag('tornLeft', 'tornRight');
  state = await game();
  if (state.step !== 5) throw new Error(`joining the map left the story at step ${state.step}`);

  // S11 (live): a wrong pair says so, on top of the open bag
  if (difficulty === 'easy') {
    await openBag();
    await page.click('#hunt [data-action="combine"]');
    await page.click('#hunt [data-thing="map"]');
    await page.click('#hunt [data-thing="keyA"]');
    await wait(500);
    const reply = await page.evaluate(() => {
      const say = document.querySelector<HTMLElement>('#hunt .say')!;
      // (nothing in the hunt's layer has a z-index, so the later sibling is drawn on top; the message takes no clicks,
      // so elementFromPoint cannot be asked)
      const book = document.querySelector<HTMLElement>('#hunt .book')!;
      const after = !!(book.compareDocumentPosition(say) & Node.DOCUMENT_POSITION_FOLLOWING);
      return { text: say.classList.contains('on') ? say.textContent ?? '' : '', onTop: after && getComputedStyle(say).opacity !== '0' };
    });
    await page.screenshot({ path: `${out}/wrong-pair.png` });
    await closeBag();
    if (reply.text && reply.onTop && (await game()).bag.includes('map')) pass('S11', `a wrong pair in the open bag answers on top of it: "${reply.text}"; nothing used up`);
    else fail('S11', `a wrong pair in the open bag: message "${reply.text}", drawn on top: ${reply.onTop}`);
  }

  // ---- step 6: the sighting, first the wrong way, then at the lighthouse
  const sight = (story.SIGHT_BEARING * Math.PI) / 180;
  await doStep('sight', sight + Math.PI);
  if ((await game()).step !== 5) throw new Error('the sighting worked facing away from the lighthouse');
  await noCompile('sighting', async () => void (await doStep('sight', sight)));

  // ---- step 7 and 8: the sea chest, the lens
  await noCompile('open chest', async () => void (await doStep('chest')));
  await doStep('lens');
  state = await game();
  if (state.step !== 8) throw new Error(`after the lens the story is at step ${state.step}`);
  await combineInBag('ring', 'lens');
  if (difficulty === 'hard') await combineInBag('keyA', 'keyB');

  // ---- step 9: the keeper's book
  await noCompile('read book', async () => void (await doStep('note')));
  await page.screenshot({ path: `${out}/watch-room-${difficulty}.png` });

  // ---- step 10: the dial. By day it only says to come back; a rest brings the night
  await doStep('lamp');
  const byDay = await said();
  if ((await game()).step !== 9 || !/dark|night/i.test(byDay)) throw new Error(`the dial by day: step ${(await game()).step}, said "${byDay}"`);
  {
    const saveBefore = await page.evaluate((k) => localStorage.getItem(k), SAVE_KEY);
    const before = await ev<{ hour: number; night: number }>('return { hour: ctx.tod.hour, night: ctx.tod.night }');
    const bench = (await game()).rests.keeperBench;
    await standBeside(bench);
    await wait(300);
    const prompt = await promptText();
    await noCompile('rest', async () => key('KeyE'));
    const after = await ev<{ hour: number; night: number }>('return { hour: ctx.tod.hour, night: ctx.tod.night }');
    const saveAfter = await page.evaluate((k) => localStorage.getItem(k), SAVE_KEY);
    if (difficulty === 'easy') {
      if (before.night < 0.5 && after.night > 0.5 && after.hour !== before.hour && saveAfter === saveBefore) pass('S16', `"${prompt}": hour ${before.hour.toFixed(2)} > ${after.hour.toFixed(2)}, night ${before.night.toFixed(2)} > ${after.night.toFixed(2)}, save unchanged`);
      else fail('S16', `rest ("${prompt}"): hour ${before.hour.toFixed(2)} > ${after.hour.toFixed(2)}, night ${before.night.toFixed(2)} > ${after.night.toFixed(2)}, save ${saveAfter === saveBefore ? 'unchanged' : 'changed'}`);
    }
  }
  const dial = story.DIAL[difficulty];
  await noCompile('fit lens and set the dial', async () => {
    await doStep('lamp');
    // a wrong setting first: nothing is lost, and the dial can be used again at once
    await page.click(`#hunt [data-dial="${(dial.answer + 3) % dial.points}"]`);
    await wait(300);
    if ((await game()).step !== 9) throw new Error('a wrong dial setting advanced the story');
    await doStep('lamp');
    await page.screenshot({ path: `${out}/dial-${difficulty}.png` });
    await page.click(`#hunt [data-dial="${dial.answer}"]`);
    await wait(300);
  });
  state = await game();
  if (state.step !== 10 || !state.beamHeld) throw new Error(`after the dial: step ${state.step}, beam held ${state.beamHeld}`);
  // the beam swings to its bearing; then its own +x axis must point at the skerry
  await noCompile('hold the beam', async () => wait(9000));
  const beam = await ev<[number, number]>('const b = ctx.lighthouse.beam; b.updateWorldMatrix(true, false); const e = b.matrixWorld.elements; return [e[0], e[2]];');
  // (measured from the tower's axis to the skerry's centre, as the layout gives it)
  const axis = await ev<[number, number]>('return [ctx.lighthouse.x, ctx.lighthouse.z]');
  const skerryCentre = (await import('../src/world/layout')).ISLETS[4].c;
  const toSkerry = [skerryCentre[0] - axis[0], skerryCentre[1] - axis[1]];
  const cos = (beam[0] * toSkerry[0] + beam[1] * toSkerry[1]) / (Math.hypot(...beam) * Math.hypot(...toSkerry));
  const beamError = (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
  await page.screenshot({ path: `${out}/beam-${difficulty}.png` });
  measurements[`beam-${difficulty}`] = { beamError };
  if (!(beamError < 1)) fail('S4', `${difficulty}: the held beam is ${beamError.toFixed(2)} degrees off the skerry`);
  else pass('S4', `${difficulty}: the held beam points at the skerry (error ${beamError.toFixed(2)} degrees)`);

  // ---- step 11: the captain's shelter
  await noCompile('open locker', async () => void (await doStep('shelter')));
  state = await game();
  await page.screenshot({ path: `${out}/ending-${difficulty}.png` });
  if (state.done && state.bag.includes('cutlass') && state.bag.includes('spyglass') && !state.beamHeld) pass('S5', `(d) ${difficulty}: story played to its ending in the running game (bag: ${state.bag.join(', ')})`);
  else fail('S5', `(d) ${difficulty}: ended at step ${state.step}, done ${state.done}, bag ${state.bag.join(', ')}, beam held ${state.beamHeld}`);

  // holding the captain's presents must not compile anything either
  for (const id of ['cutlass', 'spyglass']) {
    await noCompile(`hold ${id}`, async () => {
      await openBag();
      await page.click(`#hunt [data-thing="${id}"]`);
      await closeBag();
    });
  }
  const lightsAfter = await sceneLights();
  if (lightsAfter.join() !== lights.join()) {
    pipelineProblems++;
    fail('S12', `(a) ${difficulty}: the scene's lights changed (${lights.length} at ready, ${lightsAfter.length} after)`);
  } else pipelineLog.push(`${difficulty}: ${lights.length} lights before and after`);
}

try {
  if (a.has('smoke')) {
    await boot('tod=noon');
    const state = await game();
    const errors = pageErrors();
    if (errors.length) fail('smoke', `page errors: ${errors.join(' | ')}`);
    else if (typeof state.step !== 'number' || !state.places) fail('smoke', 'the game has no story state');
    else pass('smoke', `ready; story step ${state.step}, waiting for ${state.next}; ${Object.keys(state.places).length} story places`);
    await page.screenshot({ path: `${out}/smoke.png` });
  } else {
    await boot('tod=noon');
    await playStory('easy');
    await playStory('hard');
    if (!pipelineProblems) pass('S12', `same lights before and after; no scenery step compiled a pipeline (before>after: ${pipelineLog.join('; ')})`);
    // S15, second half: a load with the HUD off never shows the compass
    await boot('tod=noon&hud=0');
    await wait(500);
    if ((await shownOnScreen('#compass')) || (await shownOnScreen('#hunt'))) fail('S15', 'compass or hunt UI visible on a load with hud=0');
    else pass('S15', 'a load with hud=0 shows neither the compass nor the hunt UI');
    const errors = pageErrors();
    if (errors.length) fail('walk', `page errors: ${errors.join(' | ')}`);
    writeFileSync(`${out}/measurements.json`, JSON.stringify(measurements, null, 2));
  }
} catch (e) {
  fail('walk', `stopped: ${(e as Error).message.split('\n')[0]}`);
  for (const line of L.console.slice(-10)) console.log(line);
} finally {
  await L.browser.close();
  server.stop();
}
process.exit(failed ? 1 : 0);
