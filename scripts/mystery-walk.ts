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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
/** WALK_TRACE=1 prints where the walk is, for finding a stall */
const trace = (text: string) => {
  if (process.env.WALK_TRACE) console.log(`  [${new Date().toISOString().slice(11, 19)}] ${text}`);
};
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
  reading: boolean; locking: boolean; marks: string[]; marksLit: boolean; markCells: Record<string, string[]>;
  slate: { x: number; y: number; z: number }; tidePost: { x: number; y: number; z: number };
  whistle: { rock: { x: number; y: number; z: number } };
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
  // the keeper's slate and tide post: solid, so the player stands beside each
  for (const [id, at] of [['slate', state.slate], ['tidePost', state.tidePost]] as const) {
    const h = await height(at.x, at.z);
    const p = await standBeside(at);
    rows.push({ kind: 'landmark (stood beside)', id, x: at.x, z: at.z, ground: +h.ground.toFixed(2), water: +h.water.toFixed(2), standY: p.pos[1], state: p.state, push: +p.push.toFixed(2) });
    if (p.state !== 'ground' || p.push > 0.3) problems.push(`${id}: state ${p.state}, pushed ${p.push.toFixed(2)} m`);
  }
  // the flat rock on the west beach: solid and wide, so the player stands a little farther from its middle
  {
    const at = state.whistle.rock;
    const h = await height(at.x, at.z);
    const p = await standBeside(at, 1.6);
    rows.push({ kind: 'landmark (stood beside)', id: 'sealRock', x: at.x, z: at.z, ground: +h.ground.toFixed(2), water: +h.water.toFixed(2), standY: p.pos[1], state: p.state, push: +p.push.toFixed(2) });
    if (p.state !== 'ground' || p.push > 0.3) problems.push(`sealRock: state ${p.state}, pushed ${p.push.toFixed(2)} m`);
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
/** every action that went through noCompile, for S57 */
const compileLog: { name: string; before: number; after: number }[] = [];
let pipelineProblems = 0;
/** S12(b): a scenery step must not compile anything */
async function noCompile(name: string, action: () => Promise<void>) {
  await settled();
  const before = await pipelines();
  await action();
  await wait(600);
  const after = await pipelines();
  pipelineLog.push(`${name} ${before}>${after}`);
  compileLog.push({ name, before, after });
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
/** the book is showing a page of the keeper's log (the reading view) */
const readingShown = () => page.evaluate(() => {
  const book = document.querySelector<HTMLElement>('#hunt .book.on'), view = document.querySelector<HTMLElement>('#hunt .page[data-view="page"]');
  return !!book && !!view && getComputedStyle(book).display !== 'none';
});
/** close the reading view with the bag's key, if it is open */
async function closePage() {
  if (await readingShown()) await key('KeyJ');
}
/** join two things in the bag; a page the join earns (the map) goes to `onPage` to be read and closed, else it is just closed */
async function combineInBag(a: string, b: string, onPage?: () => Promise<void>) {
  trace(`combine ${a} ${b}`);
  await openBag();
  await page.click('#hunt [data-action="combine"]');
  await page.click(`#hunt [data-thing="${a}"]`);
  await page.click(`#hunt [data-thing="${b}"]`);
  await wait(250);
  if (onPage) await onPage();
  else if (await readingShown()) await closePage();
  else await closeBag();
}

/** stand at the waiting step's place and press the grab key */
async function doStep(id: string, yaw?: number, onPage?: () => Promise<void>) {
  trace(`doStep ${id}`);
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
  // (a step that is done opens its page: `onPage` reads and closes it; without one it is just closed)
  if (onPage) await onPage();
  else await closePage();
  return prompt;
}

// ---- the story spine: what the reading view, the locks, the gates and the marks chapter are checked with (S53 to S58)

/** how a page is closed: the bag's key, its own button, a tap on the dimmed surround, or the Bag button of a touch screen */
type CloseHow = 'J' | 'Back' | 'surround' | 'Bag';
const PLAIN_CLOSES: CloseHow[] = ['J', 'Back', 'surround'];
/**
 * The three plain ways in turn over the thirteen pages, the touch button on the last. (A first touch builds the touch
 * buttons for good, and at 640 x 360 they lie over some lock buttons: the last page comes after both locks.)
 */
const closeFor = (index: number): CloseHow => (index === 12 ? 'Bag' : PLAIN_CLOSES[index % 3]);

/** a recorder in the page: when the last press or tap came and when a page of the log first showed (the delay S53 measures) */
const watchPages = () => page.evaluate(`(() => {
  const watch = { inputAt: 0, openAt: 0 };
  window.__watch = watch;
  const input = () => { watch.inputAt = performance.now(); watch.openAt = 0; };
  addEventListener('keydown', (event) => { if (event.code === 'KeyE') input(); }, true);
  addEventListener('click', input, true);
  new MutationObserver(() => {
    const view = document.querySelector('#hunt .page');
    if (view && view.dataset.view === 'page' && !watch.openAt) watch.openAt = performance.now();
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-view'] });
})()`);

const storedSave = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null') as { seed: number; found: string[]; marks: string[]; step: number }, SAVE_KEY);

/** add found things (and any other fields) to the stored save and load the game again in place, with its difficulty kept; never inside noCompile */
async function giveParts(ids: string[], more: Record<string, unknown> = {}, query = 'tod=noon') {
  trace(`giveParts ${ids.join(',')}`);
  await page.evaluate(({ k, ids, more }) => {
    const save = JSON.parse(localStorage.getItem(k)!);
    save.found = [...new Set([...save.found, ...ids])];
    Object.assign(save, more);
    localStorage.setItem(k, JSON.stringify(save));
  }, { k: SAVE_KEY, ids, more });
  await boot(query);
  await settled();
}

/** the captain's marks part of the open bag: the count it says and, for each mark, its picture and name; null when the part is not there */
async function bagMarks() {
  await openBag();
  const part = await page.evaluate(() => {
    const node = document.querySelector('#hunt .marks');
    if (!node) return null;
    return {
      count: Number(/seen (\d+) of 5/.exec(node.querySelector('p')?.textContent ?? '')?.[1] ?? -1),
      items: [...node.querySelectorAll<HTMLElement>('li')].map((li) => ({ name: li.dataset.mark ?? '', picture: !!li.querySelector('svg.pic'), text: li.textContent ?? '' })),
    };
  });
  await closeBag();
  return part;
}

/** what each difficulty's play of the story measured, for S57 */
const spineLights: { difficulty: string; count: number; same: boolean }[] = [];

/** play the whole story on one difficulty, checking the live criteria on the way. `spineOnly` leaves out the checks of the world that come first */
async function playStory(difficulty: 'easy' | 'hard', spineOnly = false) {
  const story = await import('../src/game/story');
  const { MOORINGS } = await import('../src/game/voyage');
  await page.evaluate((k) => localStorage.removeItem(k), SAVE_KEY);
  await boot('tod=noon');
  await watchPages();
  await settled();
  const sceneLights = () => ev<string[]>('const ids = []; ctx.engine.scene.traverse((o) => { if (o.isLight) ids.push(o.uuid); }); return ids.sort();');
  let lights = await sceneLights();
  /** the game is loaded again with these things found: its lights at ready are the ones to compare with from here on */
  const give = async (ids: string[], more: Record<string, unknown> = {}) => {
    await giveParts(ids, more);
    lights = await sceneLights();
    await watchPages();
  };
  if (difficulty === 'hard') {
    await openBag();
    await page.click('#hunt [data-action="difficulty"]');
    await closeBag();
  }
  if ((await game()).difficulty !== difficulty) throw new Error(`could not set difficulty ${difficulty}`);

  const seedOf = async () => (await storedSave()).seed;
  const s53: string[] = [], s54: string[] = [], s55: string[] = [], s56: string[] = [];
  const delays: number[] = [], closes: string[] = [], facts53: string[] = [], facts54: string[] = [], facts55: string[] = [], facts56: string[] = [];
  const smallest = { width: Infinity, height: Infinity };
  const buttonCounts: number[] = [];

  /** S53: the page step `index` earned is in front of the player: it came in time, says what it should, shuts out E and G, lets a spoken line show, closes, and is in the log */
  const readPage = async (index: number, how: CloseHow = closeFor(index)) => {
    const step = story.STEPS[index];
    const label = `step ${index} (${step.id})`;
    trace(`readPage ${label} by ${how}`);
    const seed = await seedOf();
    const wanted = { title: step.title, text: story.entryText(index, difficulty, seed), signs: story.entrySigns(index, difficulty, seed) };
    let shown = false;
    for (let tries = 0; tries < 40 && !(shown = await readingShown()); tries++) await wait(50);
    if (!shown) {
      s53.push(`${label}: no reading view after the step`);
      return;
    }
    const delay = await ev<number>('const w = window.__watch; return w.openAt && w.inputAt ? w.openAt - w.inputAt : -1');
    delays.push(delay);
    if (!(delay >= 0 && delay <= 500)) s53.push(`${label}: the view came ${delay.toFixed(0)} ms after the press (allowed 500)`);
    const seen = await page.evaluate(() => {
      const view = document.querySelector('#hunt .page[data-view="page"]')!;
      const banner = document.querySelector<HTMLElement>('#hunt .banner');
      return {
        title: view.querySelector('.entry h3')?.textContent ?? '', text: view.querySelector('.entry p')?.textContent ?? '',
        signs: view.querySelectorAll('.entry .signs > *').length, bag: !!view.querySelector('.cards'),
        back: [...view.querySelectorAll('button')].map((button) => button.textContent), banner: banner?.classList.contains('on') ? banner.textContent ?? '' : '',
      };
    });
    if (seen.title !== wanted.title) s53.push(`${label}: the title reads "${seen.title}", not "${wanted.title}"`);
    if (seen.text !== wanted.text) s53.push(`${label}: the text reads "${seen.text.slice(0, 60)}...", not entryText's`);
    if (seen.signs !== (wanted.signs?.length ?? 0)) s53.push(`${label}: ${seen.signs} signs shown, ${wanted.signs?.length ?? 0} expected`);
    if (seen.bag || !seen.back.includes('Back to the island')) s53.push(`${label}: the view is not a page with a Back button (bag cards ${seen.bag}, buttons ${seen.back.join('/')})`);
    if (/new page/i.test(seen.banner)) s53.push(`${label}: a banner announces the page ("${seen.banner}")`);
    if (index === 1 && difficulty === 'easy') facts53.push(`the first stone's page shows the chest's ${seen.signs} signs`);
    if (index === 1 && difficulty === 'hard') {
      if (!seen.text.includes(story.chestCode(seed).riddle)) s53.push(`${label}: the riddle is not in the page`);
      else facts53.push("the first stone's page gives the riddle");
    }
    if (index === 4) facts53.push("the map made in the bag opens the page in the bag's place, with no banner");
    // E and G do nothing and no prompt shows while it is open
    const before = { state: await game(), phase: await ev<string>('return game.state().pulse.phase'), said: await said() };
    await key('KeyE');
    await key('KeyG');
    const now = { state: await game(), phase: await ev<string>('return game.state().pulse.phase'), said: await said(), prompt: await promptText() };
    if (!now.state.reading || now.state.step !== before.state.step || now.state.found.length !== before.state.found.length || now.phase !== before.phase || now.said !== before.said || now.prompt) {
      s53.push(`${label}: with the view open E and G did something (reading ${now.state.reading}, step ${before.state.step}>${now.state.step}, pulse ${before.phase}>${now.phase}, said "${now.said}", prompt "${now.prompt}")`);
    }
    // a spoken line is drawn above the view
    await ev(`game.journal.tell('A spoken line, above the page.')`);
    await wait(500);
    const above = await page.evaluate(() => {
      const say = document.querySelector<HTMLElement>('#hunt .say')!, book = document.querySelector<HTMLElement>('#hunt .book')!;
      const result = { on: say.classList.contains('on') && getComputedStyle(say).opacity === '1', later: !!(book.compareDocumentPosition(say) & Node.DOCUMENT_POSITION_FOLLOWING) };
      say.classList.remove('on');
      return result;
    });
    if (!above.on || !above.later) s53.push(`${label}: a spoken line is not shown above the view (shown ${above.on}, later in the layer than the book ${above.later})`);
    // closed to the island
    if (how === 'J') await key('KeyJ');
    else if (how === 'Back') await page.click('#hunt .page[data-view="page"] .row button');
    else if (how === 'surround') await page.mouse.click(6, 6);
    else {
      // (a first touch makes the Bag button the way to close it)
      await page.evaluate(() => {
        const canvas = document.querySelector('canvas')!;
        for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 7, clientX: window.innerWidth * 0.8, clientY: window.innerHeight * 0.3, bubbles: true }));
      });
      await wait(300);
      await page.evaluate(() => {
        const bag = document.querySelector('#touch button[data-code="KeyJ"]')!;
        for (const type of ['pointerdown', 'pointerup']) bag.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 9, bubbles: true }));
      });
    }
    await wait(350);
    if (how === 'Bag') await ev('ctx.input.touch.active = false');
    if ((await shownOnScreen('#hunt .book.on')) || (await game()).reading) s53.push(`${label}: the view did not close by ${how}`);
    closes.push(how);
    // it is in the bag's log, the newest first
    await openBag();
    const titles = await page.evaluate(() => [...document.querySelectorAll('#hunt .entry h3')].map((heading) => heading.textContent));
    await closeBag();
    if (titles[0] !== wanted.title) s53.push(`${label}: the bag's log starts with "${titles[0]}", not this page`);
  };
  const leaveOpen = async () => {};

  /** S55: a press of the grab key at a step whose thing is missing says so, and the step waits */
  const refuse = async (stepId: string, message: 'needRod' | 'needTorch' | 'needRaft', what: string) => {
    let text = '';
    await noCompile(`gate: ${what}`, async () => {
      await doStep(stepId);
      text = await said();
    });
    const next = (await game()).next;
    if (text !== story.MESSAGES[message] || next !== stepId) s55.push(`${what}: said "${text}", the story waits for ${next}`);
    else facts55.push(`${what}: "${text.slice(0, 40)}..." and the step waits`);
  };

  /** S54: the lock of a chest, at 640 x 360 with real taps: its buttons measured, a wrong code, then the right one, then the page */
  const solveLock = async (stepId: string, lock: 'signs' | 'marks', index: number) => {
    const seed = await seedOf();
    const answer = story.lockAnswer(seed, lock);
    const wrong = [...answer].reverse();
    const chest = lock === 'signs' ? 'the sea chest' : "the captain's chest";
    const expected = lock === 'signs' ? (difficulty === 'easy' ? 6 : 13) : 5;
    await page.setViewportSize({ width: 640, height: 360 });
    await wait(900);
    await settled();
    await noCompile(`lock: ${chest} opens its lock`, async () => void (await doStep(stepId, undefined, leaveOpen)));
    const opened = await game();
    trace(`${chest}: lock opened ${opened.locking}, said "${await said()}"`);
    const boxes = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#hunt .lock .choices button[data-lock]')].map((button) => {
      const box = button.getBoundingClientRect();
      return { lock: Number(button.dataset.lock), left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height };
    }));
    const fields = await page.evaluate(() => document.querySelectorAll('#hunt input, #hunt textarea').length);
    if (!opened.locking || opened.reading) s54.push(`${chest}: E did not open a lock (locking ${opened.locking})`);
    if (boxes.length !== expected) s54.push(`${chest}: ${boxes.length} buttons, ${expected} expected`);
    if (fields) s54.push(`${chest}: ${fields} text fields`);
    buttonCounts.push(boxes.length);
    for (const box of boxes) {
      smallest.width = Math.min(smallest.width, box.width);
      smallest.height = Math.min(smallest.height, box.height);
      if (box.width < 44 || box.height < 44) s54.push(`${chest}: button ${box.lock} is ${box.width.toFixed(0)} x ${box.height.toFixed(0)} px`);
      if (box.left < 0 || box.top < 0 || box.right > 640 || box.bottom > 360) s54.push(`${chest}: button ${box.lock} lies at ${box.left.toFixed(0)},${box.top.toFixed(0)} to ${box.right.toFixed(0)},${box.bottom.toFixed(0)}, outside 640 x 360`);
    }
    const tap = async (code: number[]) => {
      for (const choice of code) {
        try {
          await page.click(`#hunt .lock .choices button[data-lock="${choice}"]`, { timeout: 8000 });
        } catch (error) {
          await page.screenshot({ path: `${out}/lock-stuck-${difficulty}-${stepId}.png` });
          throw error;
        }
      }
      await wait(400);
    };
    await tap(wrong);
    const afterWrong = { said: await said(), state: await game() };
    if (afterWrong.said !== story.MESSAGES.wrongCode || afterWrong.state.next !== stepId || afterWrong.state.locking || afterWrong.state.reading) {
      s54.push(`${chest}: a wrong code said "${afterWrong.said}", the story waits for ${afterWrong.state.next}`);
    }
    await key('KeyE');
    const again = { state: await game(), filled: await page.evaluate(() => document.querySelectorAll('#hunt .lock .slots span.full').length) };
    if (!again.state.locking || again.filled) s54.push(`${chest}: after a wrong code E did not open an empty lock (locking ${again.state.locking}, ${again.filled} slots filled)`);
    await noCompile(`lock: ${chest} takes the right code`, async () => tap(answer));
    await readPage(index);
    await page.setViewportSize({ width: 1280, height: 720 });
    await wait(900);
    await settled();
    if ((await game()).step !== index + 1) s54.push(`${chest}: the right code left the story at step ${(await game()).step}`);
    facts54.push(`${chest}: ${boxes.length} buttons${lock === 'signs' ? '' : ' (pictures)'}; a wrong code says "${afterWrong.said.slice(0, 30)}..." and the step waits; E opens the lock again empty; the right ${answer.length} open it and the page follows`);
  };

  if (!spineOnly && difficulty === 'easy') {
    await checkCompass();
    await checkSpots(await game());
    await checkStair();
    await checkSwim(await game());
  }

  // ---- step 1: the bottle
  await doStep('bottle', undefined, () => readPage(0));
  let state = await game();
  if (state.step !== 1) throw new Error('the bottle was not picked up');

  // S7 (live): the page in the bag and the compass differ by difficulty (the Find arrow: S36)
  {
    await placeAt(596, 34, 0);
    await wait(400);
    await openBag();
    const pageText = await page.evaluate(() => document.querySelector('#hunt .entry p')?.textContent ?? '');
    const hasClue = await page.evaluate(() => !!document.querySelector('#hunt .entry .clue svg'));
    const degrees = await page.evaluate(() => document.querySelector('#compass .degrees')?.textContent ?? '');
    await page.screenshot({ path: `${out}/bag-${difficulty}.png` });
    await closeBag();
    const problems: string[] = [];
    if (pageText !== story.entryText(0, difficulty, await seedOf())) problems.push(`the log page reads "${pageText.slice(0, 60)}..."`);
    if (difficulty === 'easy') {
      if (!hasClue) problems.push('no picture clue on the Easy page');
      if (degrees) problems.push('the Easy compass shows degrees');
    } else {
      if (hasClue) problems.push('a picture clue on the Hard page');
      if (!/^\d+°$/.test(degrees)) problems.push(`the Hard compass shows "${degrees}", not degrees`);
    }
    if (problems.length) for (const problem of problems) fail('S7', `${difficulty}: ${problem}`);
    else pass('S7', `${difficulty}: page text matches, ${difficulty === 'easy' ? 'picture clue shown, compass without degrees' : `no picture clue, compass in degrees (${degrees})`}`);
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
  await noCompile('read stone', async () => void (await doStep('stone1', undefined, leaveOpen)));
  await readPage(1);

  // ---- steps 3 and 4: the two halves of the map. The tin needs a rod, and the rod is made from three parts found
  await doStep('tornLeft', undefined, () => readPage(2));
  if (difficulty === 'easy') {
    // S6: a reload carries on from the save
    const before = await game();
    await boot('tod=noon');
    await settled();
    // (a new page load builds a new scene: its lights at ready are the ones to compare with from here on)
    lights = await sceneLights();
    await watchPages();
    const after = await game();
    if (after.step === before.step && after.bag.join() === before.bag.join() && after.found.join() === before.found.join()) pass('S6', `reload keeps the save: step ${after.step}, bag ${after.bag.join(', ')}`);
    else fail('S6', `after a reload: step ${before.step} > ${after.step}, bag ${before.bag.join()} > ${after.bag.join()}`);
  }
  await refuse('tin', 'needRod', 'the tin without a rod');
  await give(['stick', 'cord', 'hook']);
  await combineInBag('stick', 'cord');
  await combineInBag('pole', 'hook');
  if (!(await game()).bag.includes('rod')) throw new Error('the rod was not made');
  await noCompile('gate: the tin with the rod', async () => void (await doStep('tin', undefined, leaveOpen)));
  await readPage(3);
  if ((await game()).step !== 4) s55.push('the tin was not taken with the rod in the bag');
  else facts55.push('with the rod the same press takes the tin');
  // ---- step 5: join them
  await combineInBag('tornLeft', 'tornRight', () => readPage(4));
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
  await noCompile('sighting', async () => void (await doStep('sight', sight, leaveOpen)));
  await readPage(5);

  // ---- step 7 and 8: the sea chest, with its lock, and the lens
  await solveLock('chest', 'signs', 6);
  await doStep('lens', undefined, () => readPage(7));
  state = await game();
  if (state.step !== 8) throw new Error(`after the lens the story is at step ${state.step}`);
  await combineInBag('ring', 'lens');
  if (difficulty === 'hard') await combineInBag('keyA', 'keyB');

  // ---- step 9: the keeper's book. Its ink shows only to a flame held to it: at noon and at night the book without the torch in the hand says so
  await refuse('note', 'needTorch', 'the book at noon without a torch');
  await give(['driftwood', 'rag']);
  await combineInBag('driftwood', 'rag');
  await ev('api.setTime(22)');
  await wait(1500);
  await refuse('note', 'needTorch', 'the book at night, the torch in the bag and not in the hand');
  await holdThing('torch');
  await noCompile('gate: the book with the torch held', async () => void (await doStep('note', undefined, leaveOpen)));
  await readPage(8);
  if ((await game()).step !== 9) s55.push('the book did not open with the torch in the hand');
  else facts55.push('with the torch held the page comes');
  await page.screenshot({ path: `${out}/watch-room-${difficulty}.png` });
  await ev('api.setTime(12)');
  await wait(800);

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
  await readPage(9);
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

  // ---- step 11: the captain's shelter. The locker is too heavy to swim home with: the raft has to be tied up near it
  await refuse('shelter', 'needRaft', 'the locker with no raft');
  await give(['logs', 'rope', 'plank', 'handle']);
  await placeAt(600, 40, 0);
  await combineInBag('logs', 'rope');
  await combineInBag('plank', 'handle');
  await combineInBag('hull', 'paddle');
  {
    const made = await voyageState();
    if (!made.bag.includes('raft') || !made.raftAt) throw new Error('the raft was not made');
  }
  await refuse('shelter', 'needRaft', 'the locker with the raft at the beach');

  // S56 (before the letter): the torch held at night beside the near marks records nothing, the paint stays dark, and the bag has no marks part
  {
    await ev('api.setTime(22)');
    await holdThing('torch');
    await wait(800);
    let recorded = 0, lit = false;
    for (const id of ['jettyMark', 'houseMark']) {
      const at = (await voyageState()).markPlaces[id];
      await placeAt(at.x, at.z, 0);
      await wait(1200);
      const now = await voyageState();
      recorded += now.marks.length;
      lit ||= now.marksLit;
    }
    const part = await bagMarks();
    if (recorded !== 0 || lit || part) s56.push(`before the letter: ${recorded} marks recorded, paint lit ${lit}, the bag's marks part ${part ? 'shown' : 'absent'}`);
    else facts56.push('before the letter the torch held at night beside both near marks recorded 0 marks, the paint stayed dark (marksLit false) and the bag had no marks part');
  }

  // the raft is called to the skerry's post, and the locker opens
  {
    const mooring = MOORINGS.find((entry) => entry.id === 'skerryMooring')!;
    const post = (await voyageState()).moorings.skerryMooring;
    const away = near(mooring.at, mooring.berth);
    await placeAt(post.x + ((mooring.at[0] - mooring.berth[0]) / away) * 1.1, post.z + ((mooring.at[1] - mooring.berth[1]) / away) * 1.1, 0);
    await wait(400);
    await noCompile('gate: calling the raft to the skerry post', async () => key('KeyE'));
    const berthed = (await voyageState()).raftAt;
    if (!berthed || near(berthed, mooring.berth) > 4) s55.push(`the raft was not berthed at the skerry post (raftAt ${berthed})`);
  }
  await noCompile('gate: the locker with the raft at the post', async () => void (await doStep('shelter', undefined, leaveOpen)));
  await readPage(10);
  state = await game();
  if (state.step !== 11) s55.push(`the locker did not open with the raft at the skerry post (step ${state.step})`);
  else facts55.push('with the raft berthed at the skerry post the locker opens');
  await page.screenshot({ path: `${out}/ending-${difficulty}.png` });

  // ---- step 12: the five marks. Four are given (a near one is left): the fifth is seen by torchlight at night with the real controls
  {
    const MARK_IDS = ['stackMark', 'isletMark', 'towerMark', 'jettyMark'];
    await give([], { marks: MARK_IDS });
    const four = await bagMarks();
    await ev('api.setTime(22)');
    await holdThing('torch');
    await wait(800);
    const house = (await voyageState()).markPlaces.houseMark;
    await ev('window.__watch.inputAt = performance.now(); window.__watch.openAt = 0');
    await placeAt(house.x, house.z, 0);
    await readPage(11);
    const after = await voyageState();
    const five = await bagMarks();
    const { MARKS } = await import('../src/game/voyage');
    if (!four || four.count !== 4 || four.items.filter((item) => item.picture).length !== 4) s56.push(`with four marks the bag shows ${four ? `count ${four.count}, ${four.items.filter((item) => item.picture).length} pictures` : 'no marks part'}`);
    if (after.marks.length !== 5 || after.next !== 'captainChest' || after.step !== 12) s56.push(`the fifth mark left ${after.marks.length} marks, step ${after.step}, waiting for ${after.next}`);
    const shown = MARKS.map((mark) => five?.items.find((item) => item.name === mark.name)).map((item, i) => !!item && item.picture && item.text.includes(`"${MARKS[i].name}"`));
    if (!five || five.count !== 5 || !shown.every(Boolean)) s56.push(`with five marks the bag shows ${five ? `count ${five.count}, pictures and names ${shown.join('/')}` : 'no marks part'}`);
    else facts56.push(`${four?.count} of 5 marks, then the fifth by torchlight at night brings the page; the bag then says seen ${five.count} of 5 with each mark's picture and name (${MARKS.map((mark) => mark.name).join(', ')})`);
  }

  // ---- step 13: the captain's chest, with its lock
  await solveLock('captainChest', 'marks', 12);
  state = await game();
  await page.screenshot({ path: `${out}/ending-chest-${difficulty}.png` });
  if (state.done && state.bag.includes('cutlass') && state.bag.includes('spyglass') && state.bag.includes('sail') && !state.beamHeld) pass('S5', `(d) ${difficulty}: story played to its ending in the running game (bag: ${state.bag.join(', ')})`);
  else fail('S5', `(d) ${difficulty}: ended at step ${state.step}, done ${state.done}, bag ${state.bag.join(', ')}, beam held ${state.beamHeld}`);
  {
    // the chest can still be looked into: it is empty
    const chest = await standBeside(state.places.captainChest);
    await wait(300);
    const prompt = await promptText();
    await key('KeyE');
    const text = await said();
    if (prompt !== "Look in the captain's chest" || text !== story.MESSAGES.chestEmpty) s54.push(`after the story the chest reads "${prompt}" and says "${text}" (stood ${chest.push.toFixed(2)} m off)`);
    else facts54.push(`afterwards "${prompt}" says "${text}"`);
  }

  // holding the captain's presents must not compile anything either
  for (const id of ['cutlass', 'spyglass']) {
    await noCompile(`hold ${id}`, async () => {
      await openBag();
      await page.click(`#hunt [data-thing="${id}"]`);
      await closeBag();
    });
  }
  const lightsAfter = await sceneLights();
  spineLights.push({ difficulty, count: lights.length, same: lightsAfter.join() === lights.join() });
  if (lightsAfter.join() !== lights.join()) {
    pipelineProblems++;
    fail('S12', `(a) ${difficulty}: the scene's lights changed (${lights.length} at ready, ${lightsAfter.length} after)`);
  } else pipelineLog.push(`${difficulty}: ${lights.length} lights before and after`);

  // ---- S53 to S56 for this difficulty
  if (delays.length !== 13) s53.push(`${delays.length} pages were read, 13 expected`);
  for (const how of ['J', 'Back', 'surround', 'Bag'] as CloseHow[]) if (!closes.includes(how)) s53.push(`no page was closed by ${how}`);
  const tally = (['J', 'Back', 'surround', 'Bag'] as CloseHow[]).map((how) => `${how} ${closes.filter((entry) => entry === how).length}`).join(', ');
  if (s53.length) for (const problem of s53) fail('S53', `${difficulty}: ${problem}`);
  else pass('S53', `${difficulty}: all ${delays.length} pages (twelve steps and the map made in the bag) opened as the reading view, the largest delay ${Math.max(...delays).toFixed(0)} ms (limit 500); each held its title and text; E and G did nothing and no prompt showed while it was open; a spoken line showed above it; closed by ${tally}; each is in the bag's log; ${facts53.join('; ')}`);
  if (s54.length) for (const problem of s54) fail('S54', `${difficulty}: ${problem}`);
  else pass('S54', `${difficulty}: lock buttons ${buttonCounts.join(' and ')} (6 or 13 signs, then 5 pictures), no text field, the smallest button ${smallest.width.toFixed(0)} x ${smallest.height.toFixed(0)} px (at least 44 x 44), all inside 640 x 360; ${facts54.join('; ')}`);
  if (s55.length) for (const problem of s55) fail('S55', `${difficulty}: ${problem}`);
  else pass('S55', `${difficulty}: ${facts55.join('; ')}`);
  if (s56.length) for (const problem of s56) fail('S56', `${difficulty}: ${problem}`);
  else pass('S56', `${difficulty}: ${facts56.join('; ')}`);
}


// ---- S30: ordinary movement and camera, on the harness's own clock, against a recording made before the raft existed

interface MotionSample { leg: string; player: number[]; camera: number[]; fov: number }
const MOTION_LEGS: { leg: string; at: [number, number]; action: string; yaw: number; frames: number }[] = [
  { leg: 'walk', at: [596, 34], action: 'walk', yaw: 0.5, frames: 90 },
  { leg: 'sprint', at: [596, 34], action: 'sprint', yaw: 1.2, frames: 90 },
  { leg: 'jump', at: [596, 34], action: 'jump', yaw: 0, frames: 60 },
  // the waterfall pool: still water (the sea's height comes from a wave readback that is not repeatable)
  { leg: 'swim', at: [165, -49], action: 'swim', yaw: 0.7, frames: 90 },
];

async function recordMotion() {
  await boot('tod=noon');
  await settled();
  const samples: MotionSample[] = [];
  await ev('api.manual(true)');
  for (const { leg, at, action, yaw, frames } of MOTION_LEGS) {
    samples.push(await ev<MotionSample>(`
      api.placePlayer(${at[0]}, ${at[1]}, 0);
      ctx.cameraRig.snapBehind(0);
      api.step(30, 1 / 30);
      api.act('${action}', ${frames / 30}, ${yaw});
      api.step(${frames}, 1 / 30);
      const camera = api.getCamera();
      return { leg: '${leg}', player: api.player().pos, camera: camera.pos, fov: camera.fov };`));
  }
  await ev('api.manual(false)');
  return samples;
}

const apart = (m: number[], n: number[]) => Math.hypot(m[0] - n[0], m[1] - n[1], m[2] - n[2]);

async function checkMotion() {
  const samples = await recordMotion();
  const target = a.get('record-motion', '');
  if (target) {
    writeFileSync(target, JSON.stringify(samples, null, 2));
    console.log(`recorded ${samples.length} motion legs to ${target}`);
    return;
  }
  const baselinePath = '.claude/workplans/evidence/night-tools/baseline-motion.json';
  if (!existsSync(baselinePath)) return fail('S30', `no baseline at ${baselinePath}`);
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as MotionSample[];
  const lines: string[] = [];
  let bad = false;
  for (const sample of samples) {
    const before = baseline.find((entry) => entry.leg === sample.leg);
    if (!before) return fail('S30', `the baseline has no ${sample.leg} leg`);
    const moved = apart(sample.player, before.player), cameraMoved = apart(sample.camera, before.camera), fovChange = Math.abs(sample.fov - before.fov);
    const allowed = sample.leg === 'swim' ? 0.5 : 0.01;
    if (moved > allowed || cameraMoved > 0.05 || fovChange > 0.01) bad = true;
    const at = (v: number[]) => `(${v.map((n) => n.toFixed(2)).join(', ')})`;
    lines.push(`${sample.leg}: ends at ${at(sample.player)}, the recording at ${at(before.player)}, difference ${moved.toFixed(4)} m (allowed ${allowed}); camera difference ${cameraMoved.toFixed(4)} m (allowed 0.05); fov ${sample.fov.toFixed(2)}, the recording ${before.fov.toFixed(2)}`);
  }
  measurements.motion = samples;
  if (bad) fail('S30', `movement or camera differs from the recording made at 69a77b9 — ${lines.join('; ')}`);
  else pass('S30', `fixed-step movement and camera match the recording made at 69a77b9 — ${lines.join('; ')}`);
}

// ---- the raft, the spyglass, the torch and the captain's marks (S22 to S28, S33)

interface RaftState { x: number; y: number; z: number; heading: number; speed: number }
interface VoyageState extends GameState {
  sailing: boolean; raft: RaftState | null; raftAt: [number, number, number] | null; marks: string[]; scoped: boolean; torch: number; equipped: string | null;
  moorings: Record<string, { x: number; y: number; z: number }>; markPlaces: Record<string, { x: number; y: number; z: number }>; captainChest: { x: number; y: number; z: number };
}
const voyageState = () => ev<VoyageState>('return game.state()');
const stepGame = (frames: number) => ev<void>(`api.step(${frames}, 1 / 30)`);
const manual = (on: boolean) => ev<void>(`api.manual(${on})`);
const promptKey = () => page.evaluate(() => {
  const prompt = document.querySelector<HTMLElement>('#hunt .prompt');
  return prompt && prompt.style.opacity === '1' ? `${prompt.querySelector('b')?.textContent ?? ''}|${prompt.lastChild?.textContent ?? ''}` : '';
});
const fov = () => ev<number>('return ctx.engine.camera.fov');
const near = (m: number[], n: number[]) => Math.hypot(m[0] - n[0], m[1] - n[1]);

/**
 * A save with the story waiting at the captain's marks (step 11), written directly: the things the story gave and the
 * player made are there (the rod, the map, the lens in its ring and used in the dial, the captain's presents), and the
 * raft's and the torch's parts are found but not joined. No raft is in the water and nothing is held.
 */
async function voyageSave() {
  const { freshSave } = await import('../src/game/Save');
  const rules = await import('../src/game/rules');
  const save = {
    ...freshSave(),
    seed: 1,
    finder: false,
    step: 11,
    found: ['stick', 'cord', 'hook', 'logs', 'rope', 'plank', 'handle', 'driftwood', 'rag'],
    made: ['keyA', 'tornLeft', 'tornRight', 'pole', 'rod', 'map', 'keyB', 'ring', 'lens', 'signalLens', 'note', 'cutlass', 'spyglass'],
    used: ['stick', 'cord', 'pole', 'hook', 'tornLeft', 'tornRight', 'ring', 'lens', 'signalLens'],
    equipped: null,
    raftAt: null,
    marks: [],
  };
  if (rules.nextStep(save)?.id !== 'marks') throw new Error('the voyage save does not wait at the marks step');
  return save;
}

async function loadSave(save: unknown, query = 'tod=noon') {
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [SAVE_KEY, JSON.stringify(save)]);
  await boot(query);
  await settled();
  // helpers in the page: the raft's own rule (C10) checked from the terrain and the colliders, not from the raft
  await ev(`window.__voyage = {
    c10(x, z) {
      const hf = ctx.hf, colliders = game.d.colliders, R = 1.3, points = [[x, z]];
      for (let i = 0; i < 8; i++) points.push([x + Math.sin(i * Math.PI / 4) * R, z + Math.cos(i * Math.PI / 4) * R]);
      for (const [px, pz] of points) {
        if (hf.waterLevel(px, pz) !== 0 || hf.height(px, pz) > -0.6 || Math.abs(px) > 1000 || Math.abs(pz) > 1000) return 'not open sea at ' + px.toFixed(1) + ', ' + pz.toFixed(1);
        if (colliders.surfaceAt(px, pz, 1e9)) return 'under a deck at ' + px.toFixed(1) + ', ' + pz.toFixed(1);
      }
      // every obstacle there is, measured here: not through the grid lookup the raft itself uses
      if (!this.obstacles) { this.obstacles = new Set(); for (const bucket of colliders.grid.values()) for (const o of bucket.obs) this.obstacles.add(o); }
      for (const o of this.obstacles) {
        if (-0.3 + 1.7 < o.y0 || -0.3 + 0.35 > o.y1) continue;
        const dx = x - o.x, dz = z - o.z, d = Math.hypot(dx, dz);
        let gap;
        if (o.kind === 'circle') gap = d - o.r;
        else if (o.kind === 'ring') gap = d > o.ro ? d - o.ro : d < o.ri ? o.ri - d : 0;
        else { const lx = dx * o.c + dz * o.s, lz = -dx * o.s + dz * o.c; gap = Math.hypot(Math.max(0, Math.abs(lx) - o.hx), Math.max(0, Math.abs(lz) - o.hz)); }
        if (gap < R - 0.01) return 'overlaps a ' + o.kind + ' obstacle at ' + o.x.toFixed(1) + ', ' + o.z.toFixed(1) + ' by ' + (R - gap).toFixed(2) + ' m';
      }
      return '';
    },
    /** put the raft on the open water nearest x, z with the player aboard */
    put(x, z, heading) {
      const at = game.raft.nearestFloat(x, z, 80);
      game.raft.put([at[0], at[1], heading]);
      game.sailing = true;
      api.step(3, 1 / 30);
      return at;
    },
    /** steer toward yaw for some seconds of game time, checking the rule ten times a second */
    run(yaw, seconds) {
      const out = { broken: '', samples: 0, boatGap: Infinity, from: [game.raft.x, game.raft.z] };
      api.act('run', seconds + 1, yaw);
      for (let i = 0; i < seconds * 10; i++) {
        api.step(3, 1 / 30);
        const raft = game.raft, bad = this.c10(raft.x, raft.z);
        out.samples++;
        if (bad && !out.broken) out.broken = bad;
        out.boatGap = Math.min(out.boatGap, raft.boatGap(raft.x, raft.z) - 1.3);
      }
      api.act('idle', 0.1);
      api.step(2, 1 / 30);
      out.to = [game.raft.x, game.raft.z];
      out.moved = Math.hypot(out.to[0] - out.from[0], out.to[1] - out.from[1]);
      if (!Number.isFinite(out.boatGap)) out.boatGap = 1e6;
      return out;
    },
    /** is the terrain clear between the eye at a standing place and a mark */
    clear(x, z, mark) {
      const hf = ctx.hf, y = Math.max(hf.height(x, z), 0) + 1.55;
      for (let i = 1; i < 24; i++) { const k = i / 24; if (hf.height(x + (mark.x - x) * k, z + (mark.z - z) * k) > y + (mark.y - y) * k) return false; }
      return hf.height(x, z) > 0.3;
    },
    /** point the camera from the player's eye at a point */
    aim(mark) {
      const p = ctx.player.obj.pos, dx = mark.x - p.x, dy = mark.y - (p.y + 1.55), dz = mark.z - p.z;
      ctx.cameraRig.yaw = Math.atan2(dx, -dz);
      ctx.cameraRig.pitch = -Math.asin(dy / Math.hypot(dx, dy, dz));
    },
  };`);
}

interface RunResult { broken: string; samples: number; boatGap: number; from: number[]; to: number[]; moved: number }
const voyageRun = (yaw: number, seconds: number) => ev<RunResult>(`return window.__voyage.run(${yaw}, ${seconds})`);

async function holdThing(id: string | null) {
  const state = await voyageState();
  if (state.equipped === id) return;
  await openBag();
  // a tap on the thing in the hand puts it away; a tap on another takes it
  await page.click(`#hunt [data-thing="${id ?? state.equipped}"]`);
  await wait(200);
  await closeBag();
  if ((await voyageState()).equipped !== id) throw new Error(`could not hold ${id}`);
}

/** the place in the water beside the raft, on its mooring's side */
async function besideRaft() {
  const state = await voyageState();
  if (!state.raft) throw new Error('there is no raft');
  const raft = [state.raft.x, state.raft.z];
  const post = Object.values(state.moorings).reduce((best, entry) => (near([entry.x, entry.z], raft) < near([best.x, best.z], raft) ? entry : best));
  const away = near([post.x, post.z], raft) || 1;
  await placeAt(raft[0] + ((post.x - raft[0]) / away) * 2.3, raft[1] + ((post.z - raft[1]) / away) * 2.3, 0);
  await wait(500);
  return promptKey();
}

/** wade or swim to the raft's side and climb on with the grab key */
async function climbAboard() {
  const prompt = await besideRaft();
  await key('KeyE');
  await wait(300);
  return prompt;
}

type Quiet = (name: string, action: () => Promise<unknown>) => Promise<void>;
interface Mooring { id: string; name: string; at: [number, number]; berth: [number, number, number] }

/** S22: board with the grab key, hold W with the camera turned toward the far berth, step off with the grab key */
async function sailBetween(name: string, to: Mooring, quiet: Quiet, note: (name: string, before: number, after: number) => Promise<void>) {
  const problems: string[] = [];
  let prompt = '';
  // where the player stands before boarding, and how far the camera follows on foot
  await besideRaft();
  await wait(1500);
  const onFoot = await player();
  const startGround = await ev<number>(`return ctx.hf.height(${onFoot.pos[0]}, ${onFoot.pos[2]})`);
  const normal = await ev<number>('return ctx.engine.camera.position.distanceTo(ctx.player.obj.pos)');
  await quiet(`boarding (${name})`, async () => { prompt = await climbAboard(); });
  let state = await voyageState();
  if (prompt !== 'E|Climb onto your raft' || !state.sailing) problems.push(`${name}: boarding prompt "${prompt}", sailing ${state.sailing}`);
  const start = [state.raft!.x, state.raft!.z];
  const before = await pipelines();
  await manual(true);
  await page.keyboard.down('KeyW');
  const worst = { feet: 0, plan: 0, cameraNear: Infinity, cameraFar: 0, swim: 0 };
  let seconds = 0, samples = 0;
  for (; seconds < 90; seconds++) {
    const sample = await ev<{ x: number; z: number; speed: number; feet: number; plan: number; camera: number; state: string }>(`
      const raft = game.raft, p = ctx.player.obj;
      ctx.cameraRig.yaw = Math.atan2(${to.berth[0]} - raft.x, -(${to.berth[1]} - raft.z));
      api.step(30, 1 / 30);
      return { x: raft.x, z: raft.z, speed: raft.speed, feet: Math.abs(p.pos.y - raft.deckY), plan: Math.hypot(p.pos.x - raft.x, p.pos.z - raft.z), camera: ctx.engine.camera.position.distanceTo(p.pos), state: p.state };`);
    samples++;
    worst.feet = Math.max(worst.feet, sample.feet);
    worst.plan = Math.max(worst.plan, sample.plan);
    worst.cameraNear = Math.min(worst.cameraNear, sample.camera);
    worst.cameraFar = Math.max(worst.cameraFar, sample.camera);
    if (sample.state === 'swim') worst.swim++;
    if (near([sample.x, sample.z], to.berth) < 2.5 || (seconds > 3 && sample.speed < 0.05)) break;
  }
  await page.keyboard.up('KeyW');
  await stepGame(45);
  const after = await pipelines();
  await note(`sailing (${name})`, before, after);
  state = await voyageState();
  const arrived = [state.raft!.x, state.raft!.z];
  await key('KeyE');
  await stepGame(10);
  await manual(false);
  await wait(600);
  await note(`stepping off (${name})`, after, await pipelines());
  state = await voyageState();
  const p = await player();
  const ground = await ev<number>(`return Math.max(ctx.hf.height(${p.pos[0]}, ${p.pos[2]}), game.d.colliders.surfaceAt(${p.pos[0]}, ${p.pos[2]}, 1e9)?.y ?? -1e9)`);
  if (state.sailing) problems.push(`${name}: could not step off at (${arrived[0].toFixed(1)}, ${arrived[1].toFixed(1)}): "${await said()}"`);
  if (near(arrived, to.berth) > 8) problems.push(`${name}: stopped ${near(arrived, to.berth).toFixed(1)} m from the far berth`);
  if (worst.swim || worst.feet > 0.15 || worst.plan > 0.05 || worst.cameraNear < normal - 2 || worst.cameraFar > normal + 2) problems.push(`${name}: worst samples feet ${worst.feet.toFixed(2)} m off the deck, ${worst.plan.toFixed(2)} m off the raft, camera ${worst.cameraNear.toFixed(1)} to ${worst.cameraFar.toFixed(1)} m, ${worst.swim} swimming`);
  if (after > before) problems.push(`${name}: sailing compiled ${after - before} pipelines`);
  const line = `(${name}) started standing on ground ${startGround.toFixed(2)} m (sea level 0) at (${onFoot.pos[0].toFixed(0)}, ${onFoot.pos[2].toFixed(0)}), boarded with "${prompt}", sailed ${near(start, arrived).toFixed(1)} m in ${seconds + 1} s of game time with W held, ${samples} samples, one each fixed-step second; worst values: player state swim in ${worst.swim} samples, feet ${worst.feet.toFixed(3)} m from the deck (allowed 0.15), player ${worst.plan.toFixed(3)} m from the raft in plan (allowed 0.05), camera ${worst.cameraNear.toFixed(2)} to ${worst.cameraFar.toFixed(2)} m from the player against ${normal.toFixed(2)} m following on foot (allowed within 2 m of it); stepped off with the grab key onto ground ${ground.toFixed(2)} m (sea level 0) at (${p.pos[0].toFixed(0)}, ${p.pos[2].toFixed(0)}), state ${p.state}`;
  return { line, problems, worst, seconds: seconds + 1 };
}

/** the raft and tools section */
// ---- the Find pulse in the running game (S36 to S41)

interface PulseSeen { needle: boolean; marker: boolean; angle: number; metres: string; ready: string; charge: number; phase: string }
/** what the Find control shows now: the arrow (shown only if it and everything it sits in is displayed), the marker, and the control's state */
const pulseSeen = () => page.evaluate(() => {
  const helper = document.querySelector<HTMLElement>('#hunt .helper'), marker = document.querySelector<HTMLElement>('#hunt .pulse');
  // (no helper function in here: the script runner would wrap it in a name the page does not have)
  const displayed = [helper, marker].map((node) => {
    for (let n: HTMLElement | null = node; n; n = n.parentElement) if (getComputedStyle(n).display === 'none') return false;
    return !!node;
  });
  const turn = /rotate\(([-0-9.e]+)rad\)/.exec(helper?.querySelector<HTMLElement>('i')?.style.transform ?? '');
  const game = (window as unknown as { __island: { ctx: { game: { state: () => { pulse: { phase: string } } } } } }).__island.ctx.game;
  return {
    needle: displayed[0], marker: displayed[1], angle: turn ? Number(turn[1]) : NaN, metres: helper?.querySelector('span')?.textContent ?? '',
    ready: marker?.dataset.ready ?? '', charge: Number(marker?.dataset.charge ?? NaN), phase: game.state().pulse.phase,
  } as PulseSeen;
});
/** the true direction (radians clockwise from straight ahead) and map distance from the player to a point */
const trueLead = (to: { x: number; z: number }) => ev<{ angle: number; metres: number }>(`
  const p = ctx.player.obj.pos, f = ctx.engine.camera.getWorldDirection(p.clone());
  const dx = ${to.x} - p.x, dz = ${to.z} - p.z;
  return { angle: Math.atan2(dx * -f.z + dz * f.x, dx * f.x + dz * f.z), metres: Math.hypot(dx, dz) };`);
const FPS = 30;
/** press a key in fixed-step time: the press is read by the next frame */
const tap = async (code: string, frames = 1) => {
  await page.keyboard.press(code);
  await stepGame(frames);
};
/** step one frame at a time until `done`, at most `seconds`; returns the seconds stepped, or -1 */
async function stepUntil(done: (seen: PulseSeen) => boolean, seconds: number) {
  for (let frame = 1; frame <= seconds * FPS; frame++) {
    await stepGame(1);
    if (done(await pulseSeen())) return frame / FPS;
  }
  return -1;
}
/** how far the arrow is from the truth: degrees, and metres ("Here!" is shown under 4 m) */
async function leadError(to: { x: number; z: number }) {
  const seen = await pulseSeen(), truth = await trueLead(to);
  const turn = Math.abs(((seen.angle - truth.angle + Math.PI * 3) % (Math.PI * 2)) - Math.PI) * (180 / Math.PI);
  const metres = seen.metres === 'Here!' ? (truth.metres < 4 ? 0 : 99) : Math.abs(Number(seen.metres.replace(/[^0-9.]/g, '')) - truth.metres);
  return { shown: seen.needle, degrees: turn, metres, text: seen.metres, truth: truth.metres };
}

async function checkPulse(difficulty: 'easy' | 'hard') {
  const { freshSave } = await import('../src/game/Save');
  const rules = await import('../src/game/rules');
  const story = await import('../src/game/story');
  const { ITEMS } = await import('../src/game/items');
  const { RECHARGE_SECONDS, SHOW_SECONDS } = await import('../src/game/pulse');
  const length = RECHARGE_SECONDS[difficulty];
  const everything = ITEMS.map((item) => item.id);
  // the story waiting at the first marker stone, everything still hidden
  const waiting = { ...rules.actStep({ ...freshSave(), seed: 1, difficulty }, 'bottle', { night: 0, facing: 0, pick: 0 }).save, equipped: null };
  if (waiting.step !== 1) throw new Error('the rules could not take the bottle');
  const mapOf = (h: { x: number; z: number }, p: { x: number; z: number }) => Math.hypot(h.x - p.x, h.z - p.z);
  /** the pulse's true target from where the player stands: the nearer on the map of the story place and the hidden things */
  const targetNow = async () => {
    const state = await game(), p = await player();
    const here = { x: p.pos[0], z: p.pos[2] };
    const candidates = state.hidden.map((h) => ({ kind: `the hidden ${h.id}`, x: h.x, z: h.z }));
    const place = state.next ? state.places[story.STEPS[state.step].place ?? ''] : undefined;
    if (place) candidates.push({ kind: `the story place ${state.next}`, x: place.x, z: place.z });
    return candidates.sort((m, n) => mapOf(m, here) - mapOf(n, here))[0];
  };

  // ---- S36 and S37: timing and the arrow, the story place nearer
  await loadSave(waiting);
  let state = await game();
  const stone = state.places.stone1;
  await placeAt(stone.x + 9, stone.z, 0);
  await manual(true);
  await stepGame(5);
  const s36: string[] = [], p36: string[] = [], s37: string[] = [], p37: string[] = [];
  {
    const target = await targetNow();
    if (!target.kind.startsWith('the story place')) p36.push(`9 m from the stone the nearest thing is ${target.kind}`);
    let early = false;
    for (let i = 0; i < 5 * FPS; i += 5) {
      await stepGame(5);
      early ||= (await pulseSeen()).needle;
    }
    if (early) p36.push('the arrow showed in 5 s without a press');
    const before = await pulseSeen();
    if (before.ready !== '1' || before.charge !== 1 || !before.marker) p37.push(`before a press the marker reads ready ${before.ready}, charge ${before.charge}, shown ${before.marker}`);
    const markerText = await page.evaluate(() => document.querySelector('#hunt .pulse')?.textContent ?? '');
    if (!/^G\s*Find$/.test(markerText)) p37.push(`the marker reads "${markerText}"`);
    await page.keyboard.press('KeyG');
    const shownAfter = await stepUntil((seen) => seen.needle, 1);
    const error = await leadError(target);
    if (!(shownAfter >= 0 && shownAfter <= 0.2)) p36.push(`the arrow showed ${shownAfter} s after G`);
    if (!(error.degrees <= 5 && error.metres <= 1)) p36.push(`the arrow is ${error.degrees.toFixed(1)} degrees and ${error.metres.toFixed(1)} m off ${target.kind}`);
    await page.screenshot({ path: `${out}/pulse-${difficulty}.png` });
    const during = await pulseSeen();
    if (during.ready !== '0') p37.push(`while showing, data-ready is ${during.ready}`);
    const hidAfter = shownAfter + (await stepUntil((seen) => !seen.needle, SHOW_SECONDS + 1));
    if (!(Math.abs(hidAfter - SHOW_SECONDS) <= 0.3)) p36.push(`the arrow hid ${hidAfter.toFixed(2)} s after the press`);
    // a second press while it recharges
    await stepGame(2 * FPS);
    await page.keyboard.press('KeyG');
    let again = false;
    for (let i = 0; i < 6; i++) {
      await stepGame(1);
      again ||= (await pulseSeen()).needle;
    }
    if (again) p36.push('a press while recharging showed the arrow');
    // half way through the recharge
    await stepGame(Math.round((length / 2 - 2) * FPS) - 6);
    const half = await pulseSeen();
    if (half.ready !== '0' || !(half.charge >= 0.3 && half.charge <= 0.7)) p37.push(`half way through the recharge: data-ready ${half.ready}, data-charge ${half.charge}`);
    const readyAfter = length / 2 + (await stepUntil((seen) => seen.ready === '1', length));
    if (!(Math.abs(readyAfter - length) <= 0.5)) p36.push(`ready ${readyAfter.toFixed(2)} s after the arrow hid, not ${length}`);
    const after = await pulseSeen();
    if (after.charge !== 1) p37.push(`ready again with data-charge ${after.charge}`);
    s36.push(`(${target.kind} nearer) no arrow in 5 s unpressed; shown ${shownAfter.toFixed(2)} s after G, ${error.degrees.toFixed(1)} degrees and ${error.metres.toFixed(1)} m off the true lead ("${error.text}", truly ${error.truth.toFixed(1)} m); hidden ${hidAfter.toFixed(2)} s after the press; a second G while recharging shows nothing; ready ${readyAfter.toFixed(2)} s after hiding (${length} s on ${difficulty})`);
    s37.push(`the marker #hunt .pulse reads "${markerText}"; data-ready 1 and data-charge 1 before a press, data-ready 0 while showing, data-ready 0 and data-charge ${half.charge} half way through the recharge, data-ready 1 and data-charge 1 after it`);
  }

  // ---- S36: a hidden thing nearer; picking it up hands the arrow to the next target; a reload mid-recharge is ready
  {
    await manual(false);
    state = await game();
    // (a thread find opens its page when picked up, so the hand-over is checked on a plain thing)
    const { isThreadThing } = await import('../src/game/thread');
    const item = [...state.hidden].filter((thing) => !isThreadThing(thing.id)).sort((m, n) => mapOf(n, stone) - mapOf(m, stone))[0];
    await placeAt(item.x + 6, item.z, 0);
    await manual(true);
    await stepGame(5);
    const target = await targetNow();
    if (!target.kind.startsWith('the hidden')) p36.push(`6 m from the ${item.id} the nearest thing is ${target.kind}`);
    await page.keyboard.press('KeyG');
    await stepGame(4);
    const error = await leadError(target);
    if (!error.shown || !(error.degrees <= 5 && error.metres <= 1)) p36.push(`the arrow (shown: ${error.shown}) is ${error.degrees.toFixed(1)} degrees and ${error.metres.toFixed(1)} m off ${target.kind}`);
    // pick the target up while the arrow shows
    await ev(`api.placePlayer(${item.x}, ${item.z}, 0)`);
    await stepGame(3);
    await tap('KeyE', 3);
    const found = (await game()).found.length;
    const next = await targetNow();
    const handed = await leadError(next);
    if (found !== 1) p36.push(`the ${item.id} was not picked up while the arrow showed`);
    if (!handed.shown || !(handed.degrees <= 5 && handed.metres <= 1)) p36.push(`after the pick-up the arrow (shown: ${handed.shown}) is ${handed.degrees.toFixed(1)} degrees and ${handed.metres.toFixed(1)} m off ${next.kind}`);
    // into the recharge, then a reload
    const hid = await stepUntil((seen) => !seen.needle, SHOW_SECONDS + 1);
    await stepGame(2 * FPS);
    const mid = await pulseSeen();
    await manual(false);
    await loadSave(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), SAVE_KEY));
    const reloaded = await pulseSeen();
    if (hid < 0 || mid.phase !== 'recharging' || reloaded.ready !== '1' || reloaded.phase !== 'ready') p36.push(`mid-recharge the phase was ${mid.phase}; after a reload data-ready ${reloaded.ready}, phase ${reloaded.phase}`);
    s36.push(`(${target.kind} nearer) arrow ${error.degrees.toFixed(1)} degrees and ${error.metres.toFixed(1)} m off; picked up while showing, it turns to ${next.kind}, ${handed.degrees.toFixed(1)} degrees and ${handed.metres.toFixed(1)} m off; a reload while ${mid.phase} comes up ready`);
  }

  // ---- S36: the last thing to find is picked up while the arrow shows: it hides, and the pulse is ready at once
  {
    const last = everything[0];
    await loadSave({ ...waiting, step: story.STEPS.length, found: everything.filter((id) => id !== last) });
    state = await game();
    const item = state.hidden[0];
    await placeAt(item.x + 5, item.z, 0);
    await manual(true);
    await stepGame(5);
    await page.keyboard.press('KeyG');
    await stepGame(4);
    const showing = await pulseSeen();
    await ev(`api.placePlayer(${item.x}, ${item.z}, 0)`);
    await stepGame(3);
    await page.keyboard.press('KeyE');
    const gone = await stepUntil((seen) => !seen.needle, 1);
    const after = await pulseSeen();
    if (state.hidden.length !== 1 || !showing.needle) p36.push(`the last-thing case did not start: ${state.hidden.length} hidden, arrow shown ${showing.needle}`);
    if (!(gone >= 0 && gone <= 0.2) || after.ready !== '1') p36.push(`after the last pick-up the arrow hid in ${gone} s and data-ready is ${after.ready}`);
    s36.push(`(the last thing, the ${last}, picked up while the arrow shows) the arrow hides ${gone.toFixed(2)} s after the grab and data-ready is 1 at once`);

  }

  // ---- S39: nothing left, and a step with no place: G says so and starts nothing. Each state is a prepared save
  if (difficulty === 'easy') {
    const p39: string[] = [], s39: string[] = [];
    await manual(false);
    await loadSave({ ...waiting, step: story.STEPS.length, found: everything });
    await manual(true);
    await stepGame(5);
    await tap('KeyG', 3);
    const nothing = { said: await said(), seen: await pulseSeen() };
    if (nothing.said !== story.MESSAGES.findNothing || nothing.seen.needle || nothing.seen.ready !== '1') p39.push(`story finished and nothing hidden: said "${nothing.said}", arrow ${nothing.seen.needle}, data-ready ${nothing.seen.ready}`);
    s39.push(`story finished and nothing hidden: G says "${nothing.said}", no arrow, data-ready ${nothing.seen.ready}`);
    await manual(false);
    const mapStep = story.STEPS.findIndex((step) => step.id === 'map');
    await loadSave({ ...waiting, step: mapStep, found: everything, made: ['tornLeft', 'tornRight'] });
    await manual(true);
    await stepGame(5);
    await tap('KeyG', 3);
    const inBag = { said: await said(), seen: await pulseSeen(), next: (await game()).next };
    if (inBag.next !== 'map' || inBag.said !== story.MESSAGES.findInBag || inBag.seen.needle || inBag.seen.ready !== '1') p39.push(`waiting on ${inBag.next} with nothing hidden: said "${inBag.said}", arrow ${inBag.seen.needle}, data-ready ${inBag.seen.ready}`);
    s39.push(`story waiting on the ${inBag.next} step (no place) and nothing hidden: G says "${inBag.said}", no arrow, data-ready ${inBag.seen.ready}`);
    if (p39.length) fail('S39', p39.join('; '));
    else pass('S39', `(each state loaded from a prepared save) ${s39.join('; ')}`);
  }
  await manual(false);
  if (p36.length) fail('S36', `${difficulty}: ${p36.join('; ')}`);
  else pass('S36', `${difficulty}, real G presses, fixed 1/${FPS} s steps: ${s36.join('; ')}`);
  if (p37.length) fail('S37', `${difficulty}: ${p37.join('; ')}`);
  else pass('S37', `${difficulty}, on the keyboard: ${s37.join('; ')}`);
  if (difficulty === 'hard') return;

  // ---- S38: no arrow and no marker with the bag open, in photo mode, or with the HUD off
  {
    const problems: string[] = [];
    await loadSave(waiting);
    await manual(true);
    await stepGame(5);
    // G with the bag open starts nothing
    await tap('KeyJ', 3);
    await tap('KeyG', 6);
    const inBag = await pulseSeen();
    await tap('KeyJ', 3);
    const closed = await pulseSeen();
    if (inBag.needle || inBag.marker || closed.phase !== 'ready' || closed.needle) problems.push(`bag open: arrow ${inBag.needle}, marker ${inBag.marker}; after closing the phase is ${closed.phase}`);
    // a showing that the bag interrupts: hidden while the bag is open, back when it closes, over 4 s after the press
    await page.keyboard.press('KeyG');
    await stepGame(FPS);
    const first = await pulseSeen();
    await tap('KeyJ', FPS - 1);
    const covered = await pulseSeen();
    await page.keyboard.press('KeyJ');
    await stepGame(3);
    const back = await pulseSeen();
    const hid = 2 + 3 / FPS + (await stepUntil((seen) => !seen.needle, 3));
    if (!first.needle || covered.needle || covered.marker || !back.needle) problems.push(`interrupted showing: arrow ${first.needle} before the bag, ${covered.needle} (marker ${covered.marker}) with it open, ${back.needle} after`);
    if (!(Math.abs(hid - 4) <= 0.3)) problems.push(`the interrupted showing ended ${hid.toFixed(2)} s after the press`);
    await manual(false);
    await wait((RECHARGE_SECONDS.easy + 1) * 1000);
    // photo mode and the HUD off, each with a press of G inside
    const hiddenIn: string[] = [];
    for (const mode of ['photo mode', 'the HUD hidden'] as const) {
      if (mode === 'photo mode') await key('KeyP');
      else await ev('api.hud(false)');
      await wait(250);
      await key('KeyG');
      const seen = await pulseSeen();
      if (seen.needle || seen.marker || seen.phase !== 'ready') problems.push(`${mode}: arrow ${seen.needle}, marker ${seen.marker}, phase ${seen.phase} after G`);
      hiddenIn.push(mode);
      if (mode === 'photo mode') await key('KeyP');
      else await ev('api.hud(true)');
      await wait(250);
    }
    const restored = await pulseSeen();
    if (!restored.marker) problems.push('the marker did not come back');
    await boot('tod=noon&hud=0');
    await wait(500);
    await key('KeyG');
    const hudOff = await pulseSeen();
    if (hudOff.needle || hudOff.marker || hudOff.phase !== 'ready') problems.push(`a hud=0 load: arrow ${hudOff.needle}, marker ${hudOff.marker}, phase ${hudOff.phase} after G`);
    if (problems.length) fail('S38', problems.join('; '));
    else pass('S38', `no arrow and no .pulse marker with the bag open (and G there starts nothing), in ${hiddenIn.join(', with ')}, or on a hud=0 load (G starts nothing in any of them); a showing interrupted by the bag 1 s in and for 1 s is hidden meanwhile, shows again, and ends ${hid.toFixed(2)} s after the press (4 s, within 0.3)`);
  }

  // ---- S40: the bag's words, and an old save with finder false (the helper, as it was, switched off)
  {
    const problems: string[] = [];
    await loadSave({ ...waiting, finder: false });
    await openBag();
    const bag = await page.evaluate(() => document.querySelector('#hunt .page')?.textContent ?? '');
    await closeBag();
    const beeps = /Beeps near hidden things: (on|off)/.exec(bag)?.[1];
    if (beeps !== 'off') problems.push(`the switch reads "${beeps ?? 'nothing'}"`);
    if (/helper arrow|arrow points/i.test(bag)) problems.push('the bag still says an arrow points the way');
    await manual(true);
    await stepGame(5);
    await tap('KeyG', 4);
    const seen = await pulseSeen();
    await manual(false);
    if (!seen.needle) problems.push('with finder false the pulse shows no arrow');
    if (problems.length) fail('S40', problems.join('; '));
    else pass('S40', `a save with finder false loads with the switch reading "Beeps near hidden things: ${beeps}"; the bag's words promise no standing arrow; G still shows the arrow ("${seen.metres}")`);
  }

  // ---- S37: on a touch screen the Find button carries the state
  {
    const problems: string[] = [];
    await loadSave(waiting);
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas')!;
      for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 7, clientX: window.innerWidth * 0.8, clientY: window.innerHeight * 0.3, bubbles: true }));
    });
    await manual(true);
    await stepGame(5);
    const button = () => page.evaluate(() => {
      const find = document.querySelector<HTMLElement>('#touch button[data-code="KeyG"]'), marker = document.querySelector<HTMLElement>('#hunt .pulse');
      return { label: find?.textContent ?? '', ready: find?.dataset.ready ?? '', charge: Number(find?.dataset.charge ?? NaN), markerReady: marker?.dataset.ready ?? '', markerCharge: Number(marker?.dataset.charge ?? NaN) };
    });
    const before = await button();
    await page.evaluate(() => {
      const find = document.querySelector('#touch button[data-code="KeyG"]')!;
      for (const type of ['pointerdown', 'pointerup']) find.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 8, bubbles: true }));
    });
    await stepGame(4);
    const arrow = (await pulseSeen()).needle;
    await stepGame(Math.round((SHOW_SECONDS + RECHARGE_SECONDS.easy / 2) * FPS));
    const half = await button();
    await stepGame(Math.round((RECHARGE_SECONDS.easy / 2 + 0.5) * FPS));
    const after = await button();
    await manual(false);
    if (before.label !== 'Find' || before.ready !== '1' || before.charge !== 1) problems.push(`before a tap the button reads "${before.label}", data-ready ${before.ready}, data-charge ${before.charge}`);
    if (!arrow) problems.push('a tap on Find showed no arrow');
    if (half.ready !== '0' || !(half.charge >= 0.3 && half.charge <= 0.7) || half.markerReady !== half.ready || half.markerCharge !== half.charge) problems.push(`half way: button data-ready ${half.ready}, data-charge ${half.charge}; marker ${half.markerReady}, ${half.markerCharge}`);
    if (after.ready !== '1' || after.charge !== 1 || after.markerReady !== '1') problems.push(`after the recharge: data-ready ${after.ready}, data-charge ${after.charge}`);
    if (problems.length) fail('S37', problems.join('; '));
    else pass('S37', `after a first touch, #touch button[data-code="KeyG"] is labelled "${before.label}"; a tap on it shows the arrow; the button and the marker both read data-ready ${before.ready} and data-charge ${before.charge} when ready, ${half.ready} and ${half.charge} half way through the recharge, ${after.ready} and ${after.charge} after it`);
  }
}

/** S41: the lights never change, and neither the torch nor the pulse nor nightfall compiles anything */
async function checkLights() {
  const save = await voyageSave();
  await loadSave({ ...save, made: [...new Set([...save.made, 'torch'])] }, 'tod=noon');
  const sceneLights = () => ev<string[]>('const ids = []; ctx.engine.scene.traverse((o) => { if (o.isLight) ids.push(o.uuid); }); return ids.sort();');
  const lights = await sceneLights();
  const problems: string[] = [], log: string[] = [];
  const measured = async (name: string, action: () => Promise<unknown>) => {
    await settled();
    const before = await pipelines();
    await action();
    await wait(800);
    const after = await pipelines();
    if (after !== before) problems.push(`${name} compiled ${after - before} pipelines`);
    if ((await sceneLights()).join() !== lights.join()) problems.push(`${name} changed the lights`);
    log.push(`${name} ${before}>${after}`);
  };
  await placeAt(600, 40, 1.2);
  await holdThing('torch');
  await measured('day turning to night with the torch held', async () => {
    for (let hour = 16; hour <= 22; hour += 0.25) {
      await ev(`api.setTime(${hour})`);
      await wait(120);
    }
  });
  const lit = (await voyageState()).torch;
  await measured('putting the torch away at night', () => holdThing(null));
  await measured('holding the torch at night', () => holdThing('torch'));
  await measured('the Find pulse', async () => {
    await key('KeyG');
    await wait(600);
  });
  const arrow = (await pulseSeen()).needle;
  if (!(lit > 0)) problems.push(`the torch was not lit at 22:00 (intensity ${lit})`);
  if (!arrow) problems.push('the pulse showed no arrow');
  if (problems.length) fail('S41', problems.join('; '));
  else pass('S41', `the same ${lights.length} light uuids from ready to the end; pipelines before>after: ${log.join('; ')}`);
}

/** what S57 found about the boards, from checkSpine */
let spineBoards = '';

/** S56 (a loaded step-11 save with five marks), S57 (the boards show the pictures) and S58 (the Find pulse leads to what the story needs), each from a prepared save */
async function checkSpine() {
  const { MARKS } = await import('../src/game/voyage');
  const { freshSave } = await import('../src/game/Save');
  const base = await voyageSave();
  const mapOf = (h: { x: number; z: number }, p: { x: number; z: number }) => Math.hypot(h.x - p.x, h.z - p.z);

  // ---- S56: a step-11 save with all five marks is settled on load, and waits at the captain's chest. S57: what the world was built with
  {
    await loadSave({ ...base, marks: MARKS.map((mark) => mark.id) });
    const state = await voyageState();
    const wrong = MARKS.filter((mark) => JSON.stringify(state.markCells[mark.id]) !== JSON.stringify(mark.picture)).map((mark) => mark.id);
    if (state.step !== 12 || state.next !== 'captainChest' || state.marks.length !== 5) fail('S56', `a step-11 save with five marks, loaded, is at step ${state.step}, waiting for ${state.next} (${state.marks.length} marks)`);
    else pass('S56', `a step-11 save holding all 5 marks, loaded in the game, waits at the captain's chest: step ${state.step}, next "${state.next}", ${state.marks.length} of 5 marks kept`);
    spineBoards = wrong.length ? `FAIL ${wrong.join(', ')}` : `${MARKS.length - wrong.length} of ${MARKS.length} boards were built with their picture (${MARKS.map((mark) => `${mark.id} ${state.markCells[mark.id].join('/')}`).join('; ')})`;
    if (wrong.length) fail('S57', `the picture built for ${wrong.join(', ')} differs from the mark's data`);
  }

  // ---- S58: the pulse with the tin waiting and no rod, standing nearer the tin than any rod part
  {
    await loadSave({ ...freshSave(), seed: 1, step: 3, made: ['keyA', 'tornLeft'], finder: false });
    const state = await game();
    if (state.next !== 'tin') throw new Error(`the S58 save waits for ${state.next}, not the tin`);
    const tin = state.places.tin;
    const parts = state.hidden.filter((item) => ['stick', 'cord', 'hook'].includes(item.id));
    await placeAt(tin.x, tin.z, 0);
    const here = { x: (await player()).pos[0], z: (await player()).pos[2] };
    const nearest = [...parts].sort((m, n) => mapOf(m, here) - mapOf(n, here))[0];
    const nearerTin = mapOf(tin, here) < mapOf(nearest, here);
    await manual(true);
    await stepGame(5);
    await page.keyboard.press('KeyG');
    const shownAfter = await stepUntil((seen) => seen.needle, 1);
    const error = await leadError(nearest);
    const toTin = await leadError(tin);
    await manual(false);
    if (parts.length !== 3 || !nearerTin || shownAfter < 0 || !(error.degrees <= 5 && error.metres <= 1)) {
      fail('S58', `tin waiting, no rod: ${parts.length} rod parts hidden, the tin ${mapOf(tin, here).toFixed(0)} m away and the nearest part (${nearest?.id}) ${nearest ? mapOf(nearest, here).toFixed(0) : '?'} m; the arrow shown ${shownAfter >= 0}, ${error.degrees.toFixed(1)} degrees and ${error.metres.toFixed(1)} m off the part`);
    } else {
      pass('S58', `tin waiting, no rod, standing ${mapOf(tin, here).toFixed(0)} m from the tin (the nearest rod part, the ${nearest.id}, is ${mapOf(nearest, here).toFixed(0)} m away): G shows the arrow ${shownAfter.toFixed(2)} s later, ${error.degrees.toFixed(1)} degrees (limit 5) and ${error.metres.toFixed(1)} m (limit 1) off the ${nearest.id} ("${error.text}"); the same arrow is ${toTin.degrees.toFixed(0)} degrees from the tin`);
    }
  }

  // ---- S58: the pulse with the marks waiting leads to the nearest unseen mark: from the beach with two seen, and to the tower's mark (by the lighthouse) when it is the only one left
  {
    const lines: string[] = [];
    const problems: string[] = [];
    const cases: { seen: string[]; at: [number, number]; name: string }[] = [
      { seen: ['towerMark', 'jettyMark'], at: [596, 34], name: 'on the spawn beach with the lamp and jetty marks seen' },
      { seen: ['stackMark', 'isletMark', 'jettyMark', 'houseMark'], at: [-320, -290], name: 'by the lighthouse with only the lamp mark left' },
    ];
    for (const test of cases) {
      await loadSave({ ...base, marks: test.seen });
      const state = await voyageState();
      const unseen = MARKS.filter((mark) => !test.seen.includes(mark.id)).map((mark) => ({ id: mark.id, ...state.markPlaces[mark.id] }));
      await placeAt(test.at[0], test.at[1], 0);
      const p = await player();
      const here = { x: p.pos[0], z: p.pos[2] };
      const nearest = [...unseen].sort((m, n) => mapOf(m, here) - mapOf(n, here))[0];
      await manual(true);
      await stepGame(5);
      await page.keyboard.press('KeyG');
      const shownAfter = await stepUntil((seen) => seen.needle, 1);
      const error = await leadError(nearest);
      await manual(false);
      if (shownAfter < 0 || !(error.degrees <= 5 && error.metres <= 1)) problems.push(`${test.name}: the arrow shown ${shownAfter >= 0}, ${error.degrees.toFixed(1)} degrees and ${error.metres.toFixed(1)} m off ${nearest.id}`);
      lines.push(`${test.name}: nearest unseen mark ${nearest.id}, ${mapOf(nearest, here).toFixed(0)} m away, the arrow ${error.degrees.toFixed(1)} degrees (limit 5) and ${error.metres.toFixed(1)} m (limit 1) off it ("${error.text}")`);
    }
    if (problems.length) fail('S58', `marks waiting: ${problems.join('; ')}`);
    else pass('S58', `marks waiting, real G press: ${lines.join('; ')}`);
  }
}

/** S57: what the walk saw of the boards, the lights and the pipelines */
function reportSpine() {
  const actions = compileLog.filter((entry) => /^(page|lock|gate)|^read stone|^sighting|^fit lens/.test(entry.name));
  const compiled = actions.reduce((sum, entry) => sum + (entry.after - entry.before), 0);
  const changed = spineLights.filter((entry) => !entry.same);
  if (!spineBoards || spineBoards.startsWith('FAIL')) return fail('S57', `the boards were not checked or differ: ${spineBoards || 'not run'}`);
  if (!spineLights.length) return fail('S57', 'the lights were not measured: no story was played');
  if (changed.length || compiled !== 0) return fail('S57', `light uuids changed in ${changed.map((entry) => entry.difficulty).join(', ') || 'none'}; ${compiled} pipelines compiled by ${actions.length} page, lock and gate actions`);
  pass('S57', `${spineBoards}; the same ${spineLights.map((entry) => `${entry.count} light uuids (${entry.difficulty})`).join(' and ')} from ready to the end of each story; ${actions.length} page, lock and gate actions in the two stories: 0 compiled (pipelines before>after unchanged in each)`);
}

// ---- S43: the torch's light, measured (the wide light: the ground, the sea, the buildings, the player, and the plants and rocks)
async function checkTorch(quiet: Quiet, record: Record<string, unknown>) {
  const sharp = (await import('sharp')).default;
  const WHITE = 250;
  /** a screenshot after 2 s settled: the mean luminance of a patch of it, and the share of the whole frame that is white */
  const look = async (file: string, box: { left: number; top: number; width: number; height: number }, problems: string[]) => {
    await wait(2000);
    if ((await shownOnScreen('#hunt .banner.on')) || (await said())) problems.push(`a message is on screen in ${file}`);
    await page.screenshot({ path: `${out}/${file}` });
    const patch = await sharp(`${out}/${file}`).extract(box).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let sum = 0;
    for (let i = 0; i < patch.data.length; i += patch.info.channels) sum += 0.2126 * patch.data[i] + 0.7152 * patch.data[i + 1] + 0.0722 * patch.data[i + 2];
    const whole = await sharp(`${out}/${file}`).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let white = 0;
    for (let i = 0; i < whole.data.length; i += whole.info.channels) if (whole.data[i] >= WHITE && whole.data[i + 1] >= WHITE && whole.data[i + 2] >= WHITE) white++;
    return { luminance: sum / (patch.data.length / patch.info.channels), white: (white / (whole.data.length / whole.info.channels)) * 100 };
  };
  const torch = async () => (await voyageState()).torch;
  /** how far the light is from the flame of the torch in the hand */
  const fromFlame = () => ev<number>('const held = game.held; held.updateWorldMatrix(true, false); return held.localToWorld(held.position.clone().set(0, 0.66, 0)).distanceTo(game.d.torchLight.position);');
  const FEET = { left: 400, top: 470, width: 480, height: 200 };

  // (a) on the open beach, at 22:00 and at the night hour whose exposure is highest
  const aProblems: string[] = [];
  await holdThing(null);
  await ev(`api.setTime(22)`);
  await placeAt(600, 40, 1.2);
  // (no banner or message may lie over the patch)
  await wait(6500);
  let highest = { hour: 22, exposure: 0 };
  for (let hour = 20; hour <= 28; hour += 0.5) {
    const exposure = await ev<number>(`api.setTime(${hour % 24}); return ctx.tod.exposureTarget;`);
    if (exposure > highest.exposure) highest = { hour: hour % 24, exposure };
  }
  const beach: string[] = [];
  let first = true;
  for (const hour of highest.hour === 22 ? [22] : [22, highest.hour]) {
    await ev(`api.setTime(${hour})`);
    await holdThing(null);
    await wait(4000);
    if (first) await quiet('the torch, coming on', () => holdThing('torch'));
    else await holdThing('torch');
    const lit = await look(`torch-beach-${hour}.png`, FEET, aProblems);
    const intensity = await torch(), off = await fromFlame();
    await holdThing(null);
    const dark = await look(`torch-beach-${hour}-without.png`, FEET, aProblems);
    const ratio = lit.luminance / dark.luminance;
    if (!(intensity > 0)) aProblems.push(`at ${hour}:00 the light's intensity is ${intensity}`);
    if (!(off <= 0.4)) aProblems.push(`at ${hour}:00 the light is ${off.toFixed(2)} m from the flame`);
    if (!(ratio >= 1.3 && ratio <= 4)) aProblems.push(`at ${hour}:00 patch luminance ${lit.luminance.toFixed(1)} with the torch, ${dark.luminance.toFixed(1)} without: ratio ${ratio.toFixed(2)} is outside 1.3 to 4`);
    beach.push(`at ${hour}:00 intensity ${intensity.toFixed(3)}, ${off.toFixed(2)} m from the flame, patch luminance ${lit.luminance.toFixed(1)} with the torch and ${dark.luminance.toFixed(1)} without, ratio ${ratio.toFixed(2)}`);
    if (first) record.torch = { lit: lit.luminance, dark: dark.luminance, ratio };
    first = false;
  }
  if (aProblems.length) fail('S43a', aProblems.join('; '));
  else pass('S43a', `standing at (600, 40) on the open beach, clear, 2 s settled, 480x200 px patch at the feet (allowed ratio 1.3 to 4, light within 0.4 m of the flame): ${beach.join('; ')}; the night hour of highest exposure, sampled each half hour from 20:00 to 04:00, is ${highest.hour}:00 (${highest.exposure.toFixed(1)})`);

  // (b) three metres from a village wall, the world's clock stopped so the lamps' flicker is the same in both pictures
  {
    const problems: string[] = [];
    await ev(`api.setTime(22)`);
    await placeAt(WALL.x, WALL.z, WALL.yaw);
    await ev(`ctx.cameraRig.pitch = ${WALL.pitch}`);
    await wait(1500);
    await ev('ctx.engine.frozenTime = ctx.engine.time');
    await holdThing('torch');
    const lit = await look('torch-village-wall.png', WALL.box, problems);
    await holdThing(null);
    const dark = await look('torch-village-wall-without.png', WALL.box, problems);
    await ev('ctx.engine.frozenTime = null');
    const ratio = lit.luminance / dark.luminance;
    if (!(ratio >= 1.15)) problems.push(`wall patch luminance ${lit.luminance.toFixed(1)} with the torch, ${dark.luminance.toFixed(1)} without: ratio ${ratio.toFixed(2)} is under 1.15`);
    if (problems.length) fail('S43b', problems.join('; '));
    else pass('S43b', `standing at (${WALL.x}, ${WALL.z}), ${WALL.metres} m from the wall of the hut at (-463, 297), 22:00, the world's clock stopped: wall patch luminance ${lit.luminance.toFixed(1)} with the torch, ${dark.luminance.toFixed(1)} without, ratio ${ratio.toFixed(2)} (at least 1.15)`);
  }

  // (c) no white-out where the exposure is opened up: under the jungle canopy, and in the lighthouse watch room
  {
    const problems: string[] = [];
    const whites: string[] = [];
    const state = await voyageState();
    for (const place of [{ name: 'under the jungle canopy', file: 'torch-jungle.png', x: 365, z: 18, yaw: -2.6 }, { name: 'in the lighthouse watch room', file: 'torch-watch-room.png', x: state.places.logStand.x, z: state.places.logStand.z, yaw: 0 }]) {
      await placeAt(place.x, place.z, place.yaw);
      await holdThing('torch');
      // (the eye takes a few seconds to open up under the trees)
      await wait(4000);
      const seen = await look(place.file, FEET, problems);
      if (!((await torch()) > 0)) problems.push(`${place.name} the torch is not lit`);
      if (!(seen.white <= 2)) problems.push(`${place.name} ${seen.white.toFixed(2)}% of the frame is white`);
      whites.push(`${place.name} ${seen.white.toFixed(2)}%`);
    }
    if (problems.length) fail('S43c', problems.join('; '));
    else pass('S43c', `torch held at 22:00, share of the frame with all three channels at ${WHITE} or more (allowed 2%): ${whites.join(', ')}`);
  }

  // (d) when it is lit and when it is not
  {
    const problems: string[] = [];
    await holdThing('torch');
    // swimming, at night
    await placeAt(700, 110, 0);
    await wait(1500);
    const swim = { state: (await player()).state, torch: await torch() };
    if (swim.state !== 'swim' || swim.torch !== 0) problems.push(`swimming: state ${swim.state}, intensity ${swim.torch}`);
    // sailing, at night
    await manual(true);
    await ev('window.__voyage.put(700, 110, 1.57)');
    await stepGame(10);
    const sail = { sailing: (await voyageState()).sailing, torch: await torch() };
    await ev('window.__voyage.put(650, 34, 1.57)');
    await key('KeyE');
    await stepGame(10);
    await manual(false);
    if (!sail.sailing || !(sail.torch > 0)) problems.push(`sailing: sailing ${sail.sailing}, intensity ${sail.torch}`);
    if ((await voyageState()).sailing) problems.push('could not step off at the beach berth after the sailing case');
    // swapped for the spyglass, lowered and raised
    await placeAt(600, 40, 1.2);
    await wait(600);
    const held = await torch();
    await holdThing('spyglass');
    await wait(300);
    const lowered = await torch();
    await key('KeyR');
    await wait(600);
    const raised = { scoped: (await voyageState()).scoped, torch: await torch() };
    await key('KeyR');
    await wait(400);
    if (!(held > 0) || lowered !== 0 || !raised.scoped || raised.torch !== 0) problems.push(`on the beach intensity ${held} with the torch, ${lowered} with the spyglass lowered, ${raised.torch} with it raised (raised: ${raised.scoped})`);
    // dusk: it comes up with the night
    await holdThing('torch');
    const dusk: { night: number; torch: number; shown: number }[] = [];
    for (const wanted of [0.3, 0.9]) {
      let best = { hour: 18, night: -1 };
      for (let hour = 17; hour <= 21; hour += 0.02) {
        const night = await ev<number>(`api.setTime(${hour}); return ctx.tod.night;`);
        if (Math.abs(night - wanted) < Math.abs(best.night - wanted)) best = { hour, night };
      }
      await ev(`api.setTime(${best.hour})`);
      await wait(1500);
      // (the light is held steady against the camera's exposure, which is lower at dusk: what counts is what it shows)
      const now = { night: best.night, torch: await torch(), exposure: await ev<number>('return game.d.exposure()') };
      dusk.push({ night: now.night, torch: now.torch, shown: now.torch * now.exposure });
    }
    if (!(dusk[1].torch > dusk[0].torch) || !(dusk[1].shown > dusk[0].shown)) problems.push(`at night level ${dusk[0].night.toFixed(2)} intensity ${dusk[0].torch.toFixed(4)}, at ${dusk[1].night.toFixed(2)} ${dusk[1].torch.toFixed(4)}: not greater later`);
    // by day
    await ev(`api.setTime(12)`);
    await wait(600);
    const day = await torch();
    if (day !== 0) problems.push(`by day: intensity ${day}`);
    if (problems.length) fail('S43d', problems.join('; '));
    else pass('S43d', `intensity with the torch held: 0 at noon; 0 while swimming at night; ${sail.torch.toFixed(3)} while sailing at night; on the beach at 22:00 ${held.toFixed(3)}, then 0 after swapping it for the spyglass, lowered and raised; at night level ${dusk[0].night.toFixed(2)} ${dusk[0].torch.toFixed(4)} and at ${dusk[1].night.toFixed(2)} ${dusk[1].torch.toFixed(4)} (greater)`);
  }

  // (e) the ground disc is gone
  {
    const discs = await ev<number>(`let n = 0; ctx.engine.scene.traverse((o) => { if (o.name === 'torch-glow') n++; }); return n;`);
    if (discs) fail('S43e', `${discs} torch-glow objects in the scene`);
    else pass('S43e', 'no object named torch-glow in the scene: the light does the disc\'s job');
  }
}

/** S43b: where to stand to face a hut wall from three metres, how far up to look, and the patch of the picture that is wall */
const WALL = { x: -463, z: 291.6, yaw: Math.PI, pitch: 0.1, metres: 3, box: { left: 440, top: 60, width: 320, height: 200 } };

async function raftAndTools() {
  const { MOORINGS, MARKS, RAFT_SPEED, SCOPE_FOV } = await import('../src/game/voyage');
  const record: Record<string, unknown> = {};
  const started = Date.now();
  await loadSave(await voyageSave());
  const sceneLights = () => ev<string[]>('const ids = []; ctx.engine.scene.traverse((o) => { if (o.isLight) ids.push(o.uuid); }); return ids.sort();');
  let lights = await sceneLights();
  /** S28: every measured action, its pipeline count before and after, and whether the lights were the same after it */
  const actions: { name: string; before: number; after: number; lights: boolean }[] = [];
  const note = async (name: string, before: number, after: number) => {
    actions.push({ name, before, after, lights: (await sceneLights()).join() === lights.join() });
  };
  const quiet: Quiet = async (name, action) => {
    await settled();
    const before = await pipelines();
    await action();
    await wait(500);
    await note(name, before, await pipelines());
  };
  /** S28: the lights of this page load are the ones it had when it was ready */
  let lightProblems = 0;
  const sameLights = async () => {
    if ((await sceneLights()).join() !== lights.join()) lightProblems++;
  };
  const reload = async (save: unknown) => {
    await sameLights();
    await loadSave(save);
    lights = await sceneLights();
  };
  let withBoth: { part: { hints: number; count: number } | null; marks: number } = { part: null, marks: -1 };
  const resave = async () => reload(JSON.parse(await page.evaluate((k) => localStorage.getItem(k) ?? '', SAVE_KEY)));

  // ---- S33 (first half) and S23f: the bag before and after the raft is made, inland
  let state = await voyageState();
  if (state.raft || state.raftAt) fail('S23', '(f) a raft exists before it is made');
  const marksPart = async () => {
    await openBag();
    const part = await page.evaluate(() => {
      const node = document.querySelector('#hunt .marks');
      return node ? { hints: node.querySelectorAll('li').length, count: Number(/seen (\d+) of 5/.exec(node.querySelector('p')?.textContent ?? '')?.[1] ?? -1) } : null;
    });
    await closeBag();
    return part;
  };
  const withSpyglass = { part: await marksPart(), bag: state.bag.includes('spyglass') && !state.bag.includes('torch'), marks: state.marks.length };
  await placeAt(365, 18, 0);
  await quiet('making the raft', async () => {
    await combineInBag('logs', 'rope');
    await combineInBag('plank', 'handle');
    await combineInBag('hull', 'paddle');
  });
  await combineInBag('driftwood', 'rag');
  state = await voyageState();
  const beach = MOORINGS[0];
  const inland = state.raftAt ? near(state.raftAt, beach.berth) : Infinity;
  const fLine = `(f) a raft made in the jungle at (365, 18) floats ${inland.toFixed(1)} m from the berth of ${beach.id}, the nearest mooring to there (${MOORINGS.map((mooring) => `${mooring.id} ${near([365, 18], mooring.at).toFixed(0)} m`).join(', ')})`;
  const fOk = state.bag.includes('raft') && !!state.raft && inland <= 4;
  // ---- S23c: from each mooring the raft can be brought there
  {
    const lines: string[] = [];
    let ok = true;
    for (const mooring of [MOORINGS[2], MOORINGS[3], MOORINGS[1], MOORINGS[0]]) {
      const post = state.moorings[mooring.id];
      const away = near(mooring.at, mooring.berth);
      await placeAt(post.x + ((mooring.at[0] - mooring.berth[0]) / away) * 1.1, post.z + ((mooring.at[1] - mooring.berth[1]) / away) * 1.1, 0);
      await wait(400);
      const prompt = await promptKey();
      const before = (await voyageState()).raftAt!;
      await quiet(`bringing the raft to ${mooring.id}`, () => key('KeyE'));
      const after = (await voyageState()).raftAt!;
      const off = near(after, mooring.berth);
      const rule = await ev<string>(`return window.__voyage.c10(${after[0]}, ${after[1]})`);
      if (prompt !== 'E|Call your raft to this post' || off > 4 || rule) ok = false;
      lines.push(`${mooring.id}: prompt "${prompt}", raft came ${near(before, after).toFixed(0)} m to ${off.toFixed(1)} m from the berth${rule ? ` (${rule})` : ''}`);
    }
    if (ok) pass('S23', `(c) the raft is called to each mooring from wherever it is — ${lines.join('; ')}`);
    else fail('S23', `(c) ${lines.join('; ')}`);
  }

  // ---- S23g: in mid-jump the raft is not offered
  {
    // (a jump needs shallow water or dry ground: the raft is put beside the long jetty, the player on its deck)
    const berth = (await voyageState()).raftAt!;
    await ev('game.raft.put([-448, 384, 0])');
    await placeAt(-451.4, 384, 0);
    await wait(400);
    const beside = await promptKey();
    await manual(true);
    await ev(`api.act('jump', 0.4)`);
    let seenInAir = '', airFrames = 0;
    for (let i = 0; i < 25; i++) {
      await stepGame(1);
      if ((await player()).state === 'air') {
        airFrames++;
        const prompt = await promptKey();
        if (prompt.includes('raft')) seenInAir = prompt;
      }
    }
    await manual(false);
    await ev(`game.raft.put(${JSON.stringify(berth)})`);
    if (beside === 'E|Climb onto your raft' && airFrames > 0 && !seenInAir) pass('S23', `(g) on the jetty beside the raft the prompt is "${beside}"; during ${airFrames} frames in the air it was never offered`);
    else fail('S23', `(g) prompt beside the raft "${beside}", ${airFrames} frames in the air, offered in the air: "${seenInAir}"`);
  }

  // ---- S22, first voyage: the spawn beach to the palm islet
  const first = await sailBetween('spawn beach to the palm islet', MOORINGS[2], quiet, note);
  record.voyage1 = first;
  await page.screenshot({ path: `${out}/raft-at-the-islet.png` });

  // ---- S27 (first half): until the five marks are seen the story is not at the chest: no prompt there, nothing to open
  state = await voyageState();
  const chestStand = await standBeside(state.captainChest);
  await wait(300);
  const chestPrompt = await promptKey();
  await key('KeyE');
  await wait(300);
  const shutMessage = await said();
  const shutBag = (await voyageState()).bag.includes('sail');
  const shutLock = (await voyageState()).locking;

  // ---- S27: speed without the sail, fixed-step
  await manual(true);
  await ev('window.__voyage.put(960, 150, 0)');
  await voyageRun(0, 3);
  const plain = await voyageRun(0, 5);
  const plainSpeed = plain.moved / 5;
  // (let it glide to a stop)
  await stepGame(60);

  // ---- S23b: the grab key far from shore
  {
    const before = await voyageState();
    await key('KeyE');
    await stepGame(5);
    const after = await voyageState();
    const message = await said();
    if (after.sailing && near([before.raft!.x, before.raft!.z], [after.raft!.x, after.raft!.z]) < 0.5 && message.includes('too deep')) pass('S23', `(b) the grab key at (${after.raft!.x.toFixed(0)}, ${after.raft!.z.toFixed(0)}), far from shore: still aboard, raft unmoved, message "${message}"`);
    else fail('S23', `(b) sailing ${after.sailing}, message "${message}"`);
  }

  // ---- S23i: the bag is open, a steering key is held
  {
    await key('KeyJ');
    await stepGame(3);
    const open = await shownOnScreen('#hunt .book.on');
    const before = (await voyageState()).raft!;
    await page.keyboard.down('KeyW');
    await stepGame(60);
    await page.keyboard.up('KeyW');
    const after = (await voyageState()).raft!;
    const p = await player();
    await key('KeyJ');
    await stepGame(3);
    const moved = near([before.x, before.z], [after.x, after.z]);
    if (open && moved < 0.01 && near([p.pos[0], p.pos[2]], [after.x, after.z]) < 0.05) pass('S23', `(i) bag open and W held for 2 s: the raft moved ${moved.toFixed(3)} m and the player ${near([p.pos[0], p.pos[2]], [before.x, before.z]).toFixed(3)} m`);
    else fail('S23', `(i) bag open ${open}, the raft moved ${moved.toFixed(2)} m`);
  }

  // ---- S23, beyond the rubric: photo mode while sailing, with real keys
  {
    await key('KeyP');
    await stepGame(3);
    const mode = await ev<string>('return ctx.cameraRig.mode');
    const before = (await voyageState()).raft!;
    await page.keyboard.down('KeyW');
    await stepGame(60);
    await page.keyboard.up('KeyW');
    const after = (await voyageState()).raft!;
    await key('KeyP');
    await stepGame(3);
    const moved = near([before.x, before.z], [after.x, after.z]);
    if (mode === 'free' && moved < 0.01) pass('S23', `(extra: photo mode) camera mode ${mode}, W held for 2 s flies the camera: the raft moved ${moved.toFixed(3)} m`);
    else fail('S23', `(extra: photo mode) camera mode ${mode}, the raft moved ${moved.toFixed(2)} m`);
  }

  // ---- S23a: steered at everything, the raft stays on open water and can always leave
  {
    const cases: { name: string; at: [number, number]; yaw: number }[] = [
      { name: 'a beach', at: [650, 34], yaw: -Math.PI / 2 },
      { name: 'the main jetty', at: [-438, 365], yaw: -Math.PI / 2 },
      { name: 'a moored boat', at: [-446, 390], yaw: 0 },
      { name: 'a sea stack', at: [-702, -455], yaw: 0 },
      { name: 'the river mouth', at: [640, -116], yaw: -Math.PI / 2 },
      { name: 'the world edge', at: [985, 100], yaw: Math.PI / 2 },
      { name: 'open sea', at: [960, 150], yaw: 0 },
    ];
    const lines: string[] = [];
    let ok = true, boatGap = Infinity;
    for (const test of cases) {
      const at = await ev<number[]>(`return window.__voyage.put(${test.at[0]}, ${test.at[1]}, ${test.yaw})`);
      const into = await voyageRun(test.yaw, 8);
      let leave = await voyageRun(test.yaw + Math.PI, 4);
      for (const turn of [Math.PI / 2, -Math.PI / 2]) if (leave.moved < 10) leave = await voyageRun(test.yaw + turn, 4);
      boatGap = Math.min(boatGap, into.boatGap, leave.boatGap);
      if (into.broken || leave.broken || leave.moved < 10) ok = false;
      lines.push(`${test.name} from (${at[0].toFixed(0)}, ${at[1].toFixed(0)}): ${into.moved.toFixed(1)} m in 8 s, ${into.samples + leave.samples} samples ${into.broken || leave.broken || 'all on open water'}, then left ${leave.moved.toFixed(1)} m`);
      if (test.name === 'a moored boat') lines.push(`smallest gap to a boat's hull ${into.boatGap.toFixed(2)} m`);
      record[`s23a ${test.name}`] = { into, leave };
    }
    // (beyond the rubric) round every round or boxed obstacle that stands at sea level, wherever the raft's circle would
    // cut 0.3 m into it, the raft's own rule must refuse: this is where a lookup of only the raft's own grid cell fails
    const cut = await ev<{ obstacles: number; points: number; allowed: string[] }>(`
      window.__voyage.c10(0, 0);
      const out = { obstacles: 0, points: 0, allowed: [] };
      for (const o of window.__voyage.obstacles) {
        if (o.kind === 'ring' || -0.3 + 1.7 < o.y0 || -0.3 + 0.35 > o.y1) continue;
        out.obstacles++;
        for (let i = 0; i < 16; i++) {
          const a = i * Math.PI / 8, reach = (o.kind === 'circle' ? o.r : Math.min(o.hx, o.hz)) + 1.0;
          const x = o.x + Math.sin(a) * reach, z = o.z + Math.cos(a) * reach;
          out.points++;
          if (game.raft.canFloat(x, z)) out.allowed.push(o.kind + ' at (' + o.x.toFixed(1) + ', ' + o.z.toFixed(1) + ') from (' + x.toFixed(1) + ', ' + z.toFixed(1) + ')');
        }
      }
      return out;`);
    if (cut.allowed.length) ok = false;
    lines.push(`the raft's rule refuses all ${cut.points} places that cut 0.3 m into one of ${cut.obstacles} obstacles${cut.allowed.length ? ` EXCEPT ${cut.allowed.length}: ${cut.allowed.slice(0, 5).join(', ')}` : ''}`);
    if (ok && boatGap >= 0.29) pass('S23', `(a) steered for 8 s of game time at each of seven things, the rule checked ten times a second from the terrain and the colliders (open sea under the middle and eight rim points: water level 0, bed at or below -0.6 m, |x| and |z| at most 1000; not inside any collider; not under a walkable surface), then steered away for 4 s — ${lines.join('; ')}`);
    else fail('S23', `(a) ${lines.join('; ')}`);
  }

  // ---- S24, one case under way: the spyglass while sailing
  await ev('game.equip("spyglass")');
  await ev('window.__voyage.put(960, 150, 0)');
  await key('KeyR');
  await stepGame(3);
  const underWay = { fov: await fov(), scoped: (await voyageState()).scoped, prompt: await promptText() };
  const sailedScoped = await voyageRun(0, 3);
  const eye = await ev<number>('const p = ctx.player.obj.pos, c = ctx.engine.camera.position; return Math.hypot(c.x - p.x, c.y - p.y - 1.55, c.z - p.z)');
  const stillScoped = (await voyageState()).scoped;
  await key('KeyR');
  await stepGame(3);

  // ---- S23d: reload while sailing
  {
    const saved = (await voyageState()).raftAt!;
    await manual(false);
    await resave();
    const after = await voyageState();
    const p = await player();
    const ground = await ev<number>(`return ctx.hf.height(${p.pos[0]}, ${p.pos[2]})`);
    const where = after.raft ? near([after.raft.x, after.raft.z], saved) : Infinity;
    if (!after.sailing && where < 0.01 && p.state === 'ground' && ground > 0) pass('S23', `(d) reloaded while sailing at sea: not sailing, the raft is ${where.toFixed(2)} m from where it was last saved (${saved[0].toFixed(0)}, ${saved[1].toFixed(0)}), the player stands on ground ${ground.toFixed(2)} m above the sea`);
    else fail('S23', `(d) sailing ${after.sailing}, raft ${where.toFixed(2)} m from its saved place, player ${p.state} on ground ${ground.toFixed(2)}`);
  }

  // ---- S24: the look control
  {
    const problems: string[] = [];
    const facts: string[] = [];
    const scopeShown = () => shownOnScreen('#scope');
    await placeAt(600, 40, 1.2);
    await holdThing(null);
    await key('KeyR');
    await wait(300);
    if ((await voyageState()).scoped || Math.abs((await fov()) - 55) > 0.01 || (await scopeShown())) problems.push('the look control did something with an empty hand');
    await holdThing('torch');
    await key('KeyR');
    await wait(300);
    if ((await voyageState()).scoped || (await scopeShown())) problems.push('the look control did something with the torch held');
    facts.push(`normal fov 55, scope fov ${SCOPE_FOV}; without the spyglass (empty hand, then the torch) the look control does nothing (fov ${(await fov()).toFixed(0)}, no overlay)`);
    await holdThing('spyglass');
    await wait(300);
    const desk = await promptKey();
    await ev('ctx.input.touch.active = true');
    await wait(300);
    const touch = await promptKey();
    await ev('ctx.input.touch.active = false');
    if (desk !== 'R|Look through the spyglass' || touch !== 'Look|Look through the spyglass') problems.push(`the prompt reads "${desk}" on a desktop and "${touch}" on a touch screen`);
    facts.push(`prompt "${desk}" / touch "${touch}"`);
    const open = async () => {
      if (!(await voyageState()).scoped) await key('KeyR');
      await wait(400);
      return { fov: await fov(), overlay: await scopeShown(), scoped: (await voyageState()).scoped };
    };
    const closedNow = async (why: string) => {
      await wait(400);
      const now = { fov: await fov(), overlay: await scopeShown(), scoped: (await voyageState()).scoped };
      if (now.scoped || now.overlay || Math.abs(now.fov - 55) > 0.01) problems.push(`still open after ${why} (fov ${now.fov.toFixed(1)}, overlay ${now.overlay})`);
      else facts.push(`closed by ${why} (fov ${now.fov.toFixed(0)}, overlay hidden)`);
    };
    let up = { fov: 0, overlay: false, scoped: false };
    await quiet('the scope, raised', async () => { up = await open(); });
    const downPrompt = await promptKey();
    if (!up.scoped || !up.overlay || Math.abs(up.fov - SCOPE_FOV) > 0.01) problems.push(`the look control did not open the scope (fov ${up.fov}, overlay ${up.overlay})`);
    else facts.push(`open: fov ${up.fov.toFixed(0)}, overlay shown, prompt "${downPrompt}"`);
    await key('KeyR');
    await closedNow('the look control again');
    await open();
    await ev('game.equip("cutlass")');
    await closedNow('the spyglass swapped out for the cutlass');
    await holdThing('spyglass');
    await open();
    await ev('game.equip(null)');
    await closedNow('the spyglass leaving the hand (no recipe takes the spyglass, so it cannot be combined away: the hand is emptied instead)');
    await holdThing('spyglass');
    await open();
    await key('KeyJ');
    await closedNow('opening the bag');
    await key('KeyJ');
    await open();
    await key('KeyP');
    await closedNow('photo mode');
    await key('KeyP');
    await wait(300);
    await open();
    await ev('api.hud(false)');
    await closedNow('hiding the HUD');
    await ev('api.hud(true)');
    await wait(300);
    // reload while it is up
    await open();
    await resave();
    const reloaded = { fov: await fov(), overlay: await scopeShown(), scoped: (await voyageState()).scoped, held: (await voyageState()).equipped };
    if (reloaded.scoped || reloaded.overlay || Math.abs(reloaded.fov - 55) > 0.01) problems.push('the scope was open after a reload');
    else facts.push(`closed after a reload with the ${reloaded.held} still held (fov ${reloaded.fov.toFixed(0)}, overlay hidden)`);
    if (!underWay.scoped || Math.abs(underWay.fov - SCOPE_FOV) > 0.01 || !stillScoped || eye > 0.05 || sailedScoped.moved < 10) problems.push(`sailing with the scope up: scoped ${stillScoped}, eye ${eye.toFixed(2)} m from the camera, sailed ${sailedScoped.moved.toFixed(1)} m`);
    if (!/step off/i.test(underWay.prompt)) problems.push(`sailing with the scope up, the prompt is "${underWay.prompt}", not the step-off prompt`);
    else facts.push(`while sailing: opens (fov ${underWay.fov.toFixed(0)}, the prompt stays "${underWay.prompt}") and the view follows, the camera ${eye.toFixed(3)} m from the rider's eye after ${sailedScoped.moved.toFixed(0)} m`);
    // beyond the rubric: inside the lighthouse
    const room = (await voyageState()).places.logStand;
    await ev(`ctx.player.obj.place(${room.x}, ${room.z}, 0, ${room.y + 0.5})`);
    await wait(900);
    await key('KeyR');
    await wait(400);
    const inside = { scoped: (await voyageState()).scoped, fov: await fov() };
    if (inside.scoped || Math.abs(inside.fov - 55) > 0.01) fail('S24', `(extra: inside the lighthouse) the scope opened in the watch room (fov ${inside.fov})`);
    else pass('S24', `(extra: inside the lighthouse) in the watch room the look control leaves the room camera alone (fov ${inside.fov.toFixed(0)}, not scoped)`);
    if (problems.length) fail('S24', problems.join('; '));
    else pass('S24', facts.join('; '));
  }

  // ---- S25: all five marks, by the real controls
  {
    const problems: string[] = [];
    const lines: string[] = [];
    // where each far mark is meant to be seen from; the stack is hidden from the land by the forest, and is looked at from the raft
    const { LIGHTHOUSE } = await import('../src/world/layout');
    const vantages: Record<string, [number, number][]> = { isletMark: [[596, 34], [600, 40]], towerMark: [[-320, -290], [-330, -100]], stackMark: [] };
    const sharp = (await import('sharp')).default;
    state = await voyageState();
    await holdThing('spyglass');
    for (const mark of MARKS.filter((entry) => entry.kind === 'far')) {
      const at = state.markPlaces[mark.id];
      let stood = '';
      if (mark.id === 'stackMark') {
        // from the raft, on the island's side of the rock
        const [cx, cz] = LIGHTHOUSE.p;
        const away = near([cx, cz], [at.x, at.z]);
        const spot = await ev<number[]>(`return window.__voyage.put(${at.x + ((cx - at.x) / away) * 80}, ${at.z + ((cz - at.z) / away) * 80}, 0)`);
        await wait(600);
        stood = `the raft at (${spot[0].toFixed(0)}, ${spot[1].toFixed(0)})`;
      } else {
        for (const [x, z] of vantages[mark.id]) {
          if (!(await ev<boolean>(`return window.__voyage.clear(${x}, ${z}, ${JSON.stringify(at)})`))) continue;
          await placeAt(x, z, 0);
          stood = `(${x}, ${z})`;
          break;
        }
      }
      if (!stood) {
        problems.push(`${mark.id}: no standing place with a clear view`);
        continue;
      }
      // (beyond the rubric) from the far side of the tower, where the tower hides the board, the mark must not be recorded
      let hidden = '';
      if (mark.id === 'towerMark') {
        const [cx, cz] = LIGHTHOUSE.p;
        const out = near([cx, cz], [at.x, at.z]);
        const bx = cx - ((at.x - cx) / out) * 14, bz = cz - ((at.z - cz) / out) * 14;
        await placeAt(bx, bz, 0);
        await key('KeyR');
        await ev(`window.__voyage.aim(${JSON.stringify(at)})`);
        await wait(1800);
        const behind = (await voyageState()).marks.includes(mark.id);
        await key('KeyR');
        if (behind) problems.push('towerMark was recorded from behind the tower, where its board cannot be seen');
        hidden = `; from (${bx.toFixed(0)}, ${bz.toFixed(0)}) behind the tower, through the scope: ${behind ? 'recorded' : 'nothing'}`;
        const [vx, vz] = vantages[mark.id].find(([x, z]) => `(${x}, ${z})` === stood)!;
        await placeAt(vx, vz, 0);
      }
      const from = await player();
      await ev(`window.__voyage.aim(${JSON.stringify(at)})`);
      await wait(1500);
      const unaided = (await voyageState()).marks.includes(mark.id);
      await key('KeyR');
      await ev(`window.__voyage.aim(${JSON.stringify(at)})`);
      await quiet(`recording a mark (${mark.id})`, () => wait(1500));
      const seen = (await voyageState()).marks.includes(mark.id);
      // (beyond the rubric) the board's red cross really is in the middle of the glass, not behind a tree
      await page.screenshot({ path: `${out}/scope-on-${mark.id}.png` });
      const { data, info } = await sharp(`${out}/scope-on-${mark.id}.png`).extract({ left: 590, top: 310, width: 100, height: 100 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      let red = 0;
      for (let i = 0; i < data.length; i += info.channels) if (data[i] > 50 && data[i] > 1.6 * data[i + 1] && data[i] > 1.6 * data[i + 2]) red++;
      await key('KeyR');
      if (mark.id === 'stackMark') await ev('game.sailing = false; ctx.player.obj.ride = null; game.raft.put(game.save.raftAt)');
      if (unaided) problems.push(`${mark.id} was recorded without the spyglass`);
      if (!seen) problems.push(`${mark.id} was not recorded through the spyglass from ${stood}`);
      if (red < 100) problems.push(`${mark.id}: only ${red} red pixels in the middle of the glass from ${stood}: the board is hidden or too small`);
      lines.push(`${mark.id} from ${stood}, ${Math.hypot(from.pos[0] - at.x, from.pos[2] - at.z).toFixed(0)} m away: unaided ${unaided ? 'recorded' : 'nothing'}, through the scope ${seen ? 'recorded' : 'nothing'} with ${red} red pixels of its cross in the middle 100x100 px${hidden}`);
    }
    for (const mark of MARKS.filter((entry) => entry.kind === 'near')) {
      const at = state.markPlaces[mark.id];
      const have = async () => (await voyageState()).marks.includes(mark.id);
      await ev(`api.setTime(12)`);
      await holdThing('torch');
      await placeAt(at.x, at.z, 0);
      await wait(700);
      const byDay = await have();
      await placeAt(at.x + 30, at.z - 30, 0);
      await holdThing('spyglass');
      await ev(`api.setTime(22)`);
      await placeAt(at.x, at.z, 0);
      await wait(700);
      const noTorch = await have();
      await placeAt(at.x + 30, at.z - 30, 0);
      await holdThing('torch');
      await quiet(`recording a mark (${mark.id})`, async () => {
        await placeAt(at.x, at.z, 0);
        await wait(700);
      });
      const p = await player();
      const seen = await have();
      if (byDay || noTorch) problems.push(`${mark.id} was recorded ${byDay ? 'by day' : 'without the torch'}`);
      if (!seen) problems.push(`${mark.id} was not recorded by torchlight at night (player ${p.state} at ${p.pos})`);
      lines.push(`${mark.id}: by day with the torch ${byDay ? 'recorded' : 'nothing'}, at night without it ${noTorch ? 'recorded' : 'nothing'}, at night with it ${seen ? 'recorded' : 'nothing'}`);
    }
    // the fifth mark brought the marks page: read the title, then close it
    const fifthPage = await page.evaluate(() => document.querySelector('#hunt .page[data-view="page"] .entry h3')?.textContent ?? '');
    if (fifthPage !== 'All five marks') problems.push(`the fifth mark's page reads "${fifthPage}"`);
    await closePage();
    // a picture of the jetty mark by torchlight, once the banner has gone
    await wait(5500);
    await placeAt(state.markPlaces.jettyMark.x, state.markPlaces.jettyMark.z - 2.2, Math.PI);
    await ev('ctx.cameraRig.pitch = 0.6');
    await wait(800);
    await page.screenshot({ path: `${out}/torch-on-the-jetty-mark.png` });
    state = await voyageState();
    withBoth = { part: await marksPart(), marks: state.marks.length };
    if (state.marks.length !== 5) problems.push(`${state.marks.length} of 5 marks recorded`);
    if (problems.length) fail('S25', problems.join('; '));
    else pass('S25', `recorded count ${state.marks.length} of 5 by the real controls (${state.marks.join(', ')}) — ${lines.join('; ')}`);
  }

  // ---- S43: the torch's light
  await checkTorch(quiet, record);

  // ---- S23h: a rest leaves the raft where it is
  {
    const before = (await voyageState()).raftAt!;
    await standBeside((await voyageState()).rests.villageBench);
    await wait(300);
    const prompt = await promptKey();
    await key('KeyE');
    await wait(500);
    const after = (await voyageState()).raftAt!;
    if (prompt.includes('Rest') && before.join() === after.join()) pass('S23', `(h) "${prompt}" at the village bench: the raft stays at (${after[0].toFixed(1)}, ${after[1].toFixed(1)})`);
    else fail('S23', `(h) prompt "${prompt}", raft before ${before}, after ${after}`);
    await ev(`api.setTime(12)`);
  }

  // ---- S27 (second half): the chest opens, the sail is faster
  {
    const { lockAnswer } = await import('../src/game/story');
    await standBeside((await voyageState()).captainChest);
    await wait(300);
    let message = '';
    // (all five marks are seen: the chest is the story's step now, and opens to a lock tapped in the letter's order)
    await quiet('the chest, opened', async () => {
      await key('KeyE');
      await wait(300);
      for (const mark of lockAnswer(1, 'marks')) await page.click(`#hunt .lock .choices button[data-lock="${mark}"]`);
      await wait(300);
      message = await page.evaluate(() => document.querySelector('#hunt .page[data-view="page"] .entry h3')?.textContent ?? '');
    });
    await closePage();
    const bag = (await voyageState()).bag;
    await manual(true);
    await ev('window.__voyage.put(960, 150, 0)');
    await voyageRun(0, 3);
    const fast = await voyageRun(0, 5);
    const sailSpeed = fast.moved / 5;
    await ev('window.__voyage.put(650, 34, 1.57)');
    await key('KeyE');
    await stepGame(10);
    await manual(false);
    record.speeds = { plainSpeed, sailSpeed };
    const within = (speed: number, want: number) => Math.abs(speed - want) <= want * 0.1;
    const shut = chestPrompt === '' && shutMessage === '' && !shutLock && !shutBag;
    if (shut && message === "The captain's last gift" && bag.includes('sail') && within(plainSpeed, RAFT_SPEED.plain) && within(sailSpeed, RAFT_SPEED.sail)) pass('S27', `before the marks the chest (stood ${chestStand.push.toFixed(2)} m off its place) offers no prompt and says nothing, and gives nothing; after all five the grab key opens its lock, the five pictures tapped in the letter's order open it ("${message}") and the sail is in the bag; fixed-step speeds: without the sail ${plain.moved.toFixed(1)} m in 5 s = ${plainSpeed.toFixed(2)} m/s (allowed 5.4 to 6.6), with it ${fast.moved.toFixed(1)} m in 5 s = ${sailSpeed.toFixed(2)} m/s (allowed 8.1 to 9.9)`);
    else fail('S27', `shut before: ${shut} (prompt "${chestPrompt}", "${shutMessage}", lock ${shutLock}); page "${message}"; sail in the bag after: ${bag.includes('sail')}; speeds ${plainSpeed.toFixed(2)} and ${sailSpeed.toFixed(2)} m/s`);
  }

  // ---- S22, second voyage: the village to the skerry, and on foot to the captain's locker
  {
    state = await voyageState();
    const village = MOORINGS[1];
    const post = state.moorings[village.id];
    const away = near(village.at, village.berth);
    await placeAt(post.x + ((village.at[0] - village.berth[0]) / away) * 1.1, post.z + ((village.at[1] - village.berth[1]) / away) * 1.1, 0);
    await wait(300);
    await key('KeyE');
    await wait(300);
    const second = await sailBetween('village to the skerry', MOORINGS[3], quiet, note);
    record.voyage2 = second;
    await page.screenshot({ path: `${out}/ashore-on-the-skerry.png` });
    const locker = state.places.shelter;
    await manual(true);
    for (let i = 0; i < 40; i++) {
      const p = await player();
      if (near([p.pos[0], p.pos[2]], [locker.x, locker.z]) < 2) break;
      await ev(`api.act('run', 0.6, ${Math.atan2(locker.x - p.pos[0], -(locker.z - p.pos[2]))})`);
      await stepGame(15);
    }
    await manual(false);
    await wait(300);
    const p = await player();
    const reach = Math.hypot(p.pos[0] - locker.x, p.pos[2] - locker.z, (p.pos[1] - locker.y) * 0.5);
    const problems = [...first.problems, ...second.problems];
    if (reach >= 2.6) problems.push(`after landing on the skerry the player got to ${reach.toFixed(1)} m from the locker (reach is 2.6 m)`);
    if (problems.length) fail('S22', problems.join('; '));
    else {
      pass('S22', first.line);
      pass('S22', `${second.line}; then on foot the player came to ${reach.toFixed(2)} m from the captain's locker place (within reach: under 2.6 m), state ${p.state}`);
    }
  }

  // ---- S33 (second half), S23e and S23f again: a new hunt while sailing
  {
    await climbAboard();
    const aboard = (await voyageState()).sailing;
    await openBag();
    await page.click('#hunt [data-action="newHunt"]');
    await page.click('#hunt [data-action="newHunt"]');
    await wait(500);
    const after = await voyageState();
    const p = await player();
    const ground = await ev<number>(`return ctx.hf.height(${p.pos[0]}, ${p.pos[2]})`);
    if (aboard && !after.sailing && !after.raft && !after.raftAt && after.marks.length === 0 && !after.bag.includes('raft') && p.state !== 'swim' && ground > -1) pass('S23', `(e) a new hunt while sailing: the player is ${p.state} at (${p.pos[0].toFixed(0)}, ${p.pos[2].toFixed(0)}) where the bed is ${ground.toFixed(2)} m, no raft, no marks`);
    else fail('S23', `(e) aboard ${aboard}; after: sailing ${after.sailing}, raft ${JSON.stringify(after.raft)}, marks ${after.marks.length}, player ${p.state}, bed ${ground.toFixed(2)}`);
    const withNeither = await marksPart();
    // a raft that was made and never put in the water is found at the nearest mooring after a reload (this save, with the story at the captain's marks, also has the torch and no spyglass)
    await reload({ seed: 3, found: [], equipped: null, finder: false, made: ['raft', 'torch'], used: [], step: 11, difficulty: 'easy' });
    const loaded = await voyageState();
    const withTorch = { part: await marksPart(), bag: loaded.bag.includes('torch') && !loaded.bag.includes('spyglass'), marks: loaded.marks.length };
    const shows = (entry: { part: { hints: number; count: number } | null; marks: number }) => !!entry.part && entry.part.hints === 5 && entry.part.count === entry.marks;
    const tell = (entry: { part: { hints: number; count: number } | null; marks: number }) => (entry.part ? `the part with ${entry.part.hints} hints and the count ${entry.part.count} (marks recorded: ${entry.marks})` : 'no part');
    if (withSpyglass.bag && shows(withSpyglass) && withTorch.bag && shows(withTorch) && shows(withBoth) && withBoth.marks === 5 && !withNeither) {
      pass('S33', `(spyglass only in the bag) the bag shows ${tell(withSpyglass)}`);
      pass('S33', `(torch only in the bag) the bag shows ${tell(withTorch)}`);
      pass('S33', `(both, after the five marks) the bag shows ${tell(withBoth)}`);
      pass('S33', `(neither, a new hunt's bag) the captain's marks part is absent`);
    } else fail('S33', `spyglass only: ${tell(withSpyglass)}; torch only: ${tell(withTorch)}; both: ${tell(withBoth)}; neither: ${withNeither ? 'part present' : 'absent'}`);
    const off = loaded.raftAt ? near(loaded.raftAt, beach.berth) : Infinity;
    if (fOk && off <= 4 && loaded.raft) pass('S23', `${fLine}; (extra: after a reload) a saved raft with no place floats ${off.toFixed(1)} m from the berth nearest the spawn beach`);
    else fail('S23', `${fLine}; after a reload ${off.toFixed(1)} m`);
  }

  // ---- S28
  await sameLights();
  for (const kind of ['boarding', 'sailing', 'stepping off', 'bringing the raft', 'the scope', 'the torch', 'recording a mark', 'the chest']) {
    const measured = actions.filter((entry) => entry.name.startsWith(kind));
    const text = measured.map((entry) => `${entry.name} ${entry.before}>${entry.after}`).join('; ');
    if (!measured.length) fail('S28', `(${kind}) was never measured`);
    else if (measured.some((entry) => entry.after !== entry.before || !entry.lights) || lightProblems) fail('S28', `(${kind}) compiled a pipeline or changed the lights: ${text}`);
    else pass('S28', `(${kind}) pipelines before>after, equal each time: ${text}; the set of ${lights.length} light uuids is unchanged after each`);
  }
  const errors = pageErrors();
  if (errors.length) fail('walk', `page errors in the raft section: ${errors.join(' | ')}`);
  measurements.voyage = record;
  console.log(`raft and tools section: ${((Date.now() - started) / 1000).toFixed(0)} s`);
}

// ---- the ship's thread (S66 to S69): the crew's things, the questions page and the ship's bell, with real key presses

interface ThreadState extends VoyageState { bell: { x: number; y: number; z: number }; strokes: number; heading: string }
const threadState = () => ev<ThreadState>('return game.state()');
const savedText = () => page.evaluate((k) => localStorage.getItem(k) ?? '', SAVE_KEY);
/** the page being read: its heading, and the title and words of its entry */
const pageSeen = () => page.evaluate(() => ({
  heading: document.querySelector('#hunt .page h2')?.textContent ?? '',
  title: document.querySelector('#hunt .page .entry h3')?.textContent ?? '',
  text: document.querySelector('#hunt .page .entry p')?.textContent ?? '',
}));
/** the bag's questions part as it is drawn */
const questionsSeen = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#hunt .questions .question')].map((question) => ({
  id: question.dataset.question ?? '',
  state: question.dataset.state ?? '',
  text: question.textContent ?? '',
  crew: [...question.querySelectorAll<HTMLElement>('.crew[data-crew]')].map((row) => ({ id: row.dataset.crew ?? '', found: row.dataset.found === '1', text: row.querySelector('span')?.textContent ?? '' })),
  walk: [...question.querySelectorAll<HTMLElement>('.walk[data-walk]')].map((row) => ({ id: row.dataset.walk ?? '', found: row.dataset.found === '1', text: row.querySelector('span')?.textContent ?? '' })),
  reads: [...question.querySelectorAll<HTMLElement>('button.read')].map((button) => {
    const box = button.getBoundingClientRect();
    return { id: button.dataset.read ?? '', width: box.width, height: box.height };
  }),
})));
/** which thread things the bag's cards list (none should be) */
const threadCards = (ids: string[]) => page.evaluate((list) => list.filter((id) => !!document.querySelector(`#hunt .page [data-thing="${id}"]`)), ids);

async function checkThread(difficulty: 'easy' | 'hard') {
  const { freshSave } = await import('../src/game/Save');
  const thread = await import('../src/game/thread');
  const rules = await import('../src/game/rules');
  const { ITEMS, RECIPES, has, pickSpots } = await import('../src/game/items');
  const { TOUCH_BUTTONS } = await import('../src/player/Touch');
  const { MARKS, MOORINGS } = await import('../src/game/voyage');
  const story = await import('../src/game/story');
  type Save = ReturnType<typeof freshSave>;
  const tag = `(${difficulty})`;
  const other = difficulty === 'easy' ? 'hard' : 'easy';
  const SEED = difficulty === 'easy' ? 7 : 12;
  const s66: string[] = [], s67: string[] = [], s68: string[] = [], s69: string[] = [];
  const crewIds = thread.CREW.map((member) => member.id);
  const threadIds = [...crewIds, ...thread.BELL.gives];
  const fresh: Save = { ...freshSave(), seed: SEED, difficulty, finder: false };
  const mapOf = (h: { x: number; z: number }, p: { x: number; z: number }) => Math.hypot(h.x - p.x, h.z - p.z);
  const countText = () => page.evaluate(() => document.querySelector('#hunt .count')?.textContent ?? '');
  const compiled: string[] = [];
  let lights: string[] = [];
  const sceneLights = () => ev<string[]>('const ids = []; ctx.engine.scene.traverse((o) => { if (o.isLight) ids.push(o.uuid); }); return ids.sort();');
  /** an action that must compile no pipeline and change no light */
  const measured = async (name: string, action: () => Promise<unknown>) => {
    await settled();
    const before = await pipelines();
    await action();
    await wait(800);
    const after = await pipelines();
    if (after !== before) s69.push(`${name} compiled ${after - before} pipelines`);
    if ((await sceneLights()).join() !== lights.join()) s69.push(`${name} changed the lights`);
    compiled.push(`${name} ${before}>${after}`);
  };
  /** load a save; the page is made again, and so are its lights */
  const load = async (save: unknown) => {
    await loadSave(save);
    lights = await sceneLights();
  };
  const atBell = async () => {
    const stood = await standBeside((await threadState()).bell, 1.6);
    await wait(300);
    return stood;
  };
  /** pick up the crew find `id` by standing on its spot and pressing E; returns the page it opened */
  const pickUp = async (id: string) => {
    const at = (await threadState()).hidden.find((entry) => entry.id === id);
    if (!at) throw new Error(`${id} is not hidden`);
    await placeAt(at.x, at.z, 0);
    await wait(300);
    await key('KeyE');
    await wait(300);
    return pageSeen();
  };

  // ---- a fresh hunt: one open question; the finds lie at their seeded spots; the bell stands by the signal stand
  await load(fresh);
  let state = await threadState();
  const picked = pickSpots(SEED);
  for (const id of crewIds) {
    const hidden = state.hidden.find((entry) => entry.id === id), spot = picked.get(id)!.at;
    if (!hidden || Math.abs(hidden.x - spot[0]) > 0.01 || Math.abs(hidden.z - spot[1]) > 0.01) s66.push(`${id} does not lie at its seeded spot ${spot}`);
  }
  await openBag();
  let questions = await questionsSeen();
  if (questions.length !== 1 || questions[0].id !== 'gifts' || questions[0].state !== 'open') s67.push(`a fresh hunt shows ${questions.map((question) => `${question.id}:${question.state}`).join(', ') || 'no questions'}`);
  await closeBag();
  const bellFromStand = mapOf(state.bell, state.places.signalStand);
  if (bellFromStand > 40) s68.push(`the bell is ${bellFromStand.toFixed(1)} m from the signal stand`);
  const beside = await atBell();
  if (beside.state !== 'ground' || beside.push > 0.3) s68.push(`beside the bell the player is ${beside.state}, pushed ${beside.push.toFixed(2)} m`);
  const prompt = await promptText();
  if (!prompt.includes("Ring the ship's bell")) s68.push(`the prompt at the bell reads "${prompt}"`);
  let before = await savedText();
  await measured('tolling the bell with no finds', () => key('KeyE'));
  state = await threadState();
  const noneLine = await said();
  if (noneLine !== thread.needCrewLine(0) || state.strokes !== 1 || state.locking || (await savedText()) !== before) s68.push(`with no finds: strokes ${state.strokes}, said "${noneLine}", lock open ${state.locking}, save changed ${(await savedText()) !== before}`);

  // ---- S66: pick one up; its page; E and G inert while it is open
  const firstId = crewIds[1], pulseId = crewIds[0];
  const countBefore = await countText();
  const firstPage = thread.findPage(SEED, firstId, difficulty)!;
  let seen = { heading: '', title: '', text: '' };
  await measured('picking up a crew find', async () => {
    seen = await pickUp(firstId);
  });
  state = await threadState();
  if (!state.found.includes(firstId)) s66.push(`E did not pick up the ${firstId}`);
  if (!state.reading || state.heading !== firstPage.heading || seen.heading !== firstPage.heading || seen.title !== firstPage.title || seen.text !== firstPage.text) s66.push(`the ${firstId}'s page shows "${seen.heading}" / "${seen.title}" / "${seen.text}"`);
  if (seen.heading.includes("keeper's log")) s66.push("the find's page has the keeper's-log heading");
  if (!seen.text.includes(thread.clueLine(SEED, crewIds.indexOf(firstId), difficulty).slice(0, -1))) s66.push("the find's page does not carry its clue");
  const pulseBefore = (await pulseSeen()).phase;
  await key('KeyE');
  await key('KeyG');
  const during = await threadState();
  const pulseDuring = await pulseSeen();
  if (!during.reading || during.found.length !== 1 || pulseDuring.phase !== pulseBefore || pulseDuring.needle) s66.push(`with the page open E or G did something (reading ${during.reading}, found ${during.found.length}, pulse ${pulseDuring.phase})`);
  await closePage();
  if ((await countText()) !== countBefore) s66.push(`the weapons' count changed from "${countBefore}" to "${await countText()}"`);

  // ---- S67: the ship's question, with a Read button that opens the same page again
  await openBag();
  questions = await questionsSeen();
  let ship = questions.find((question) => question.id === 'ship');
  const member = thread.CREW.find((entry) => entry.id === firstId)!;
  const row = ship?.crew.find((entry) => entry.id === firstId);
  let readSize = Infinity;
  if (questions.length !== 2 || !ship || ship.state !== 'open' || !ship.text.includes('1 of 4')) s67.push(`after one find the questions are ${questions.map((question) => `${question.id}:${question.state}`).join(', ')}`);
  else {
    if (!row?.found || !row.text.includes(member.name) || !row.text.includes(member.job) || !row.text.includes(member.fate)) s67.push(`the found sailor's row reads "${row?.text}"`);
    if (ship.crew.filter((entry) => entry.found).length !== 1 || ship.crew.some((entry) => !entry.found && (!entry.text.startsWith('???') || thread.CREW.some((sailor) => entry.text.includes(sailor.name))))) s67.push('a sailor not yet found is named');
    const read = ship.reads.find((entry) => entry.id === firstId);
    if (ship.reads.length !== 1 || !read) s67.push(`${ship.reads.length} Read buttons after one find`);
    else readSize = Math.min(read.width, read.height);
    if (!(readSize >= 44)) s67.push(`the Read button is ${readSize.toFixed(0)} px on its short side`);
  }
  const listed = await threadCards(threadIds);
  if (listed.length) s66.push(`the bag's cards list ${listed.join(', ')}`);
  await page.click(`#hunt button.read[data-read="${firstId}"]`);
  await wait(300);
  const again = await pageSeen();
  state = await threadState();
  if (!state.reading || again.heading !== firstPage.heading || again.title !== firstPage.title || again.text !== firstPage.text) s67.push(`Read opened "${again.heading}" / "${again.title}"`);
  await closePage();

  // ---- S66: at step 0, nearer a crew find than anything else, G points at it
  let pulseLine = '';
  {
    state = await threadState();
    const find = state.hidden.find((entry) => entry.id === pulseId)!;
    await placeAt(find.x + 4, find.z, 0);
    const p = await player();
    const here = { x: p.pos[0], z: p.pos[2] };
    const others = [...state.hidden.filter((entry) => entry.id !== pulseId), state.places.bottle];
    const nearestOther = Math.min(...others.map((entry) => mapOf(entry, here)));
    await manual(true);
    await stepGame(5);
    await page.keyboard.press('KeyG');
    const shownAfter = await stepUntil((pulse) => pulse.needle, 1);
    const error = await leadError(find);
    await manual(false);
    if (state.step !== 0 || !(mapOf(find, here) < nearestOther) || shownAfter < 0 || !(error.degrees <= 5 && error.metres <= 1)) s66.push(`step ${state.step}, ${mapOf(find, here).toFixed(1)} m from the ${pulseId} (nearest other target ${nearestOther.toFixed(0)} m): arrow shown ${shownAfter >= 0}, ${error.degrees.toFixed(1)} degrees and ${error.metres.toFixed(1)} m off it`);
    pulseLine = `at step 0, ${mapOf(find, here).toFixed(1)} m from the ${pulseId} (nearest other target ${nearestOther.toFixed(0)} m), G points at it within ${error.degrees.toFixed(1)} degrees and ${error.metres.toFixed(1)} m`;
  }

  // ---- S66: with the tin's rod gate waiting the pulse does not point at a crew find, and walking to it still picks it up
  let gateLine = '';
  {
    await load({ ...fresh, step: 3, made: ['keyA', 'tornLeft'] });
    state = await threadState();
    if (state.next !== 'tin') throw new Error(`the gate save waits for ${state.next}, not the tin`);
    const find = state.hidden.find((entry) => entry.id === pulseId)!;
    const parts = state.hidden.filter((entry) => ['stick', 'cord', 'hook'].includes(entry.id));
    await placeAt(find.x + 4, find.z, 0);
    const p = await player();
    const here = { x: p.pos[0], z: p.pos[2] };
    const nearestPart = [...parts].sort((m, n) => mapOf(m, here) - mapOf(n, here))[0];
    await manual(true);
    await stepGame(5);
    await page.keyboard.press('KeyG');
    const shownAfter = await stepUntil((pulse) => pulse.needle, 1);
    const toPart = await leadError(nearestPart), toFind = await leadError(find);
    await manual(false);
    const pointsAtFind = toFind.degrees <= 5 && toFind.metres <= 1;
    if (shownAfter < 0 || !(toPart.degrees <= 5 && toPart.metres <= 1) || pointsAtFind) s66.push(`under the tin's gate, ${mapOf(find, here).toFixed(1)} m from the ${pulseId}: arrow shown ${shownAfter >= 0}, ${toPart.degrees.toFixed(1)} degrees off the ${nearestPart.id}, points at the find ${pointsAtFind}`);
    const walked = await pickUp(pulseId);
    state = await threadState();
    if (!state.found.includes(pulseId) || !state.reading || walked.title !== thread.findPage(SEED, pulseId, difficulty)!.title || state.step !== 3) s66.push(`under the tin's gate the ${pulseId} was not picked up by walking to it`);
    await closePage();
    gateLine = `with the tin's rod gate waiting the arrow leads to the ${nearestPart.id} (${mapOf(nearestPart, here).toFixed(0)} m), not the ${pulseId} ${mapOf(find, here).toFixed(1)} m away, and E on its spot still picks it up`;
  }

  // ---- S68: three finds toll once; the fourth is found by walking; then the bell's page
  await load({ ...fresh, found: crewIds.slice(0, 3) });
  await atBell();
  before = await savedText();
  await key('KeyE');
  state = await threadState();
  const threeLine = await said();
  if (threeLine !== thread.needCrewLine(3) || state.strokes !== 1 || state.locking || (await savedText()) !== before) s68.push(`with three finds: strokes ${state.strokes}, said "${threeLine}"`);
  await measured('picking up the last crew find', () => pickUp(crewIds[3]));
  await closePage();
  await openBag();
  ship = (await questionsSeen()).find((question) => question.id === 'ship');
  if (!ship || !ship.text.includes('4 of 4') || ship.state !== 'open' || ship.reads.length !== 4) s67.push(`with four finds the ship's question reads ${ship?.state}, ${ship?.reads.length} Read buttons`);
  await closeBag();

  const code = thread.bellCode(SEED);
  const wrong = [...code].reverse();
  const lockSeen = () => page.evaluate(() => ({
    lines: [...document.querySelectorAll('#hunt .page .lines li')].map((line) => line.textContent ?? ''),
    full: document.querySelectorAll('#hunt .page .slots span.full').length,
    slots: document.querySelectorAll('#hunt .page .slots span').length,
    buttons: [...document.querySelectorAll<HTMLButtonElement>('#hunt .page .choices button')].map((button) => ({ choice: Number(button.dataset.lock), disabled: button.disabled })),
  }));
  const tapBells = async (count: number) => {
    await page.click(`#hunt .page .choices button[data-lock="${count}"]`);
    await wait(200);
  };
  await atBell();
  let strokes = (await threadState()).strokes;
  await measured("opening the bell's page", () => key('KeyE'));
  state = await threadState();
  let lock = await lockSeen();
  const linesFor = (level: 'easy' | 'hard') => thread.bellLines({ seed: SEED, found: crewIds, difficulty: level });
  if (!state.locking || state.strokes !== strokes || lock.slots !== 4 || lock.buttons.map((button) => button.choice).join() !== '1,2,3,4') s68.push(`E at the bell with four finds: lock open ${state.locking}, ${lock.slots} slots, buttons ${lock.buttons.map((button) => button.choice)}`);
  if (lock.lines.join('|') !== linesFor(difficulty).join('|')) s68.push(`the bell's page shows "${lock.lines.join(' / ')}"`);
  if (difficulty === 'hard' && lock.lines.some((line) => /watch/.test(line))) s68.push("Hard's bell page names a watch");

  // sizes at 640 x 360: every button at least 44 px, inside the screen, clear of the touch buttons' boxes
  let smallest = Infinity;
  {
    await page.setViewportSize({ width: 640, height: 360 });
    await wait(400);
    const boxes = await page.evaluate(() => {
      document.querySelector('#hunt .page .choices')?.scrollIntoView({ block: 'center' });
      // (no named helper in here: the page does not have the build's __name)
      const [buttons, slots] = ['#hunt .page .choices button', '#hunt .page .slots span'].map((selector) => [...document.querySelectorAll(selector)].map((node) => {
        const box = node.getBoundingClientRect();
        return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      }));
      return { buttons, slots };
    });
    const touch = TOUCH_BUTTONS.map((button) => ({ label: button.label, left: 640 - button.right - button.size / 2, right: 640 - button.right + button.size / 2, top: 360 - button.bottom - button.size / 2, bottom: 360 - button.bottom + button.size / 2 }));
    const overlaps = (m: { left: number; top: number; right: number; bottom: number }, n: { left: number; top: number; right: number; bottom: number }) => m.left < n.right && n.left < m.right && m.top < n.bottom && n.top < m.bottom;
    if (boxes.buttons.length !== 4 || boxes.slots.length !== 4) s68.push(`at 640 x 360 the page has ${boxes.buttons.length} buttons and ${boxes.slots.length} slots`);
    for (const box of boxes.buttons) {
      smallest = Math.min(smallest, box.right - box.left, box.bottom - box.top);
      if (box.left < 0 || box.top < 0 || box.right > 640 || box.bottom > 360) s68.push(`at 640 x 360 a bell button lies outside the screen (${box.left.toFixed(0)}, ${box.top.toFixed(0)} to ${box.right.toFixed(0)}, ${box.bottom.toFixed(0)})`);
    }
    for (const box of [...boxes.buttons, ...boxes.slots]) for (const button of touch) if (overlaps(box, button)) s68.push(`at 640 x 360 a bell button or slot lies under the ${button.label} touch button`);
    if (!(smallest >= 44)) s68.push(`at 640 x 360 the smallest bell button is ${smallest.toFixed(0)} px`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await wait(400);
  }

  // half set, then closed: nothing is kept. "Start again" empties the slots
  await tapBells(wrong[0]);
  state = await threadState();
  if (state.strokes !== strokes + wrong[0] || (await lockSeen()).full !== 1) s68.push(`a tap of ${wrong[0]} rang ${state.strokes - strokes} strokes`);
  await key('KeyJ');
  await atBell();
  await key('KeyE');
  lock = await lockSeen();
  if (lock.full !== 0 || lock.buttons.some((button) => button.disabled)) s68.push('a half-set code was kept after closing the page');
  await tapBells(wrong[0]);
  await tapBells(wrong[1]);
  await page.click('#hunt .page .row button.soft');
  await wait(200);
  lock = await lockSeen();
  if (lock.full !== 0 || lock.buttons.some((button) => button.disabled)) s68.push('"Start again" did not empty the slots');
  strokes = (await threadState()).strokes;

  // a wrong order: each tap rings its bells; the page closes, says its line, changes nothing
  before = await savedText();
  const rung: number[] = [];
  for (const count of wrong) {
    const was = (await threadState()).strokes;
    await tapBells(count);
    rung.push((await threadState()).strokes - was);
  }
  await wait(300);
  state = await threadState();
  const wrongLine = await said();
  if (rung.join() !== wrong.join() || state.strokes !== strokes + 10) s68.push(`the taps ${wrong} rang ${rung} strokes`);
  if (state.locking || state.reading || wrongLine !== thread.BELL_LINES.wrong || (await savedText()) !== before) s68.push(`the wrong order ${wrong}: lock open ${state.locking}, said "${wrongLine}", save changed ${(await savedText()) !== before}`);

  // the difficulty switched at the bell: the page shows the other difficulty's lines, and back again
  await openBag();
  await page.click('#hunt [data-action="difficulty"]');
  await wait(200);
  await closeBag();
  await atBell();
  await key('KeyE');
  const switched = await lockSeen();
  if (switched.lines.join('|') !== linesFor(other).join('|')) s68.push(`switched to ${other} at the bell, the page shows "${switched.lines.join(' / ')}"`);
  await key('KeyJ');
  await openBag();
  await page.click('#hunt [data-action="difficulty"]');
  await wait(200);
  await closeBag();

  // the right order: the confession opens to be read
  await atBell();
  const stepBefore = (await threadState()).step;
  strokes = (await threadState()).strokes;
  await measured('ringing the right order and reading the confession', async () => {
    await key('KeyE');
    for (const count of code) await tapBells(count);
    await wait(300);
  });
  state = await threadState();
  const confession = await pageSeen();
  const saved = JSON.parse(await savedText()) as { made: string[]; step: number };
  if (!state.reading || state.heading !== thread.CONFESSION.heading || confession.title !== thread.CONFESSION.title || confession.text !== thread.confessionPage(SEED, difficulty).text) s68.push(`the right order ${code} opened "${confession.heading}" / "${confession.title}"`);
  if (saved.made.filter((id) => id === 'confession').length !== 1 || saved.step !== stepBefore || state.strokes !== strokes + 10) s68.push(`the right order: made ${saved.made}, step ${saved.step}, ${state.strokes - strokes} strokes`);
  strokes = state.strokes;
  await closePage();

  // ---- S67: answered, five names, the confession readable again, the third question not yet told
  await openBag();
  questions = await questionsSeen();
  ship = questions.find((question) => question.id === 'ship');
  const coat = questions.find((question) => question.id === 'coat');
  const names = [thread.CAPTAIN, ...thread.CREW.map((entry) => entry.name)];
  const named = names.filter((name) => ship?.text.includes(name)).length;
  if (questions.length !== 3 || ship?.state !== 'answered' || named !== 5 || !ship.text.includes('seal coat')) s67.push(`after the bell the ship's question is ${ship?.state} and names ${named} of five`);
  if (!coat || coat.state !== 'untold' || !coat.text.includes('has not been told yet')) s67.push(`after the bell the third question is ${coat?.state}`);
  if (!ship?.reads.some((read) => read.id === 'confession' && Math.min(read.width, read.height) >= 44)) s67.push('the confession has no Read button of 44 px');
  const listedAfter = await threadCards(threadIds);
  if (listedAfter.length) s66.push(`after the bell the bag's cards list ${listedAfter.join(', ')}`);
  await page.click('#hunt button.read[data-read="confession"]');
  await wait(300);
  const reread = await pageSeen();
  if (!(await threadState()).reading || reread.heading !== thread.CONFESSION.heading || reread.text !== thread.confessionPage(SEED, difficulty).text) s67.push(`Read on the confession opened "${reread.heading}"`);
  await closePage();

  // a later ring, by the touch screen's own button: the bell has told all it knows
  await atBell();
  before = await savedText();
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas')!;
    for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 7, clientX: window.innerWidth * 0.8, clientY: window.innerHeight * 0.3, bubbles: true }));
  });
  await wait(300);
  await page.evaluate(() => {
    const grab = document.querySelector('#touch button[data-code="KeyE"]')!;
    for (const type of ['pointerdown', 'pointerup']) grab.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 9, bubbles: true }));
  });
  await wait(400);
  state = await threadState();
  const laterLine = await said();
  await ev('ctx.input.touch.active = false');
  if (laterLine !== thread.BELL_LINES.toldAll || state.locking || state.reading || state.strokes !== strokes + 1 || (await savedText()) !== before) s68.push(`a later ring by the touch button: said "${laterLine}", ${state.strokes - strokes} strokes, lock open ${state.locking}`);

  // ---- S69: a new hunt after loading a save that holds the finds; old saves; a hand-made save
  await load(JSON.parse(await savedText()));
  await measured('a new hunt after loading a save with every find', async () => {
    await openBag();
    await page.click('#hunt [data-action="newHunt"]');
    await page.click('#hunt [data-action="newHunt"]');
    await wait(400);
  });
  state = await threadState();
  const renewed = JSON.parse(await savedText()) as { seed: number; found: string[]; made: string[] };
  const hiddenAgain = pickSpots(renewed.seed);
  const misplaced = crewIds.filter((id) => {
    const hidden = state.hidden.find((entry) => entry.id === id), spot = hiddenAgain.get(id)!.at;
    return !hidden || Math.abs(hidden.x - spot[0]) > 0.01 || Math.abs(hidden.z - spot[1]) > 0.01;
  });
  if (renewed.found.length || renewed.made.length || misplaced.length) s68.push("a new hunt did not hide the four finds again at the new seed's spots");
  await openBag();
  questions = await questionsSeen();
  if (questions.length !== 1 || questions[0].id !== 'gifts') s67.push(`after a new hunt the questions are ${questions.map((question) => question.id)}`);
  await closeBag();

  // saves in the shape of 7ef1a91, at steps 0, 5 and 13, made by the rules with the thread untouched
  const context = (save: Save) => {
    const lockKind = story.STEPS[save.step]?.lock;
    return { night: 1, facing: story.SIGHT_BEARING, pick: story.DIAL[save.difficulty].answer, code: lockKind ? story.lockAnswer(save.seed, lockKind) : undefined };
  };
  const build = (save: Save, id: string): Save => {
    if (has(save).includes(id)) return save;
    if (ITEMS.some((item) => item.id === id)) return rules.collectItem(save, id).save;
    const recipe = RECIPES.find((entry) => entry.output === id)!;
    for (const input of recipe.inputs) save = build(save, input);
    return rules.combine(save, recipe.inputs[0], recipe.inputs[1]).save;
  };
  const oldSaves: Record<number, Save> = { 0: fresh };
  for (let save = fresh, guard = 0; guard < 100 && !rules.storyDone(save); guard++) {
    const step = rules.nextStep(save)!;
    if (step.needs) {
      save = build(save, step.needs.thing);
      if (step.needs.how === 'held') save = { ...save, equipped: step.needs.thing };
      if (step.needs.how === 'berthed') save = rules.bringRaft(save, MOORINGS.find((mooring) => mooring.id === 'skerryMooring')!.id).save;
    }
    let outcome = step.kind === 'combine' ? rules.combine(save, 'tornLeft', 'tornRight') : rules.actStep(save, step.id, context(save));
    if (step.kind === 'marks') {
      const unseen = MARKS.find((mark) => !save.marks.includes(mark.id))!;
      outcome = rules.seeMark(save, unseen.id, unseen.kind === 'far' ? { scoped: true, torch: false, night: 0 } : { scoped: false, torch: true, night: 1 });
    } else if (!outcome.ok && outcome.message === 'needLens') outcome = { ...rules.combine(save, 'ring', 'lens'), ok: false };
    else if (!outcome.ok && outcome.message === 'needKey') outcome = { ...rules.combine(save, 'keyA', 'keyB'), ok: false };
    if (outcome.save === save) throw new Error(`the rules are stuck at ${step.id}`);
    save = outcome.save;
    if (save.step === 5 || save.step === 13) oldSaves[save.step] = save;
  }
  const loadedLines: string[] = [];
  for (const step of [0, 5, 13]) {
    const old = oldSaves[step];
    if (!old) {
      s69.push(`no save could be made at step ${step}`);
      continue;
    }
    await load(old);
    state = await threadState();
    const bag = [...has(old)].sort().join(), marks = [...old.marks].sort().join();
    if (state.step !== step || [...state.bag].sort().join() !== bag || [...state.marks].sort().join() !== marks || state.found.some((id) => crewIds.includes(id)) || state.hidden.filter((entry) => crewIds.includes(entry.id)).length !== 4) s69.push(`an old save at step ${step} loaded at step ${state.step} with a different bag or marks, or with crew found`);
    loadedLines.push(`step ${step} (${state.bag.length} things, ${state.marks.length} marks)`);
  }
  // a save with the confession and no finds, made by hand: the page shows the question answered, and nothing breaks
  await load({ ...fresh, made: ['confession'] });
  await openBag();
  questions = await questionsSeen();
  if (questions.find((question) => question.id === 'ship')?.state !== 'answered' || questions.find((question) => question.id === 'coat')?.state !== 'untold') s69.push('a hand-made save with the confession and no finds does not show the question answered');
  await closeBag();
  if ((await sceneLights()).join() !== lights.join()) s69.push('the lights changed by the end');
  const errors = pageErrors();
  if (errors.length) s69.push(`page errors: ${errors.join(' | ')}`);

  if (s66.length) for (const problem of s66) fail('S66', `${tag} ${problem}`);
  else pass('S66', `${tag} seed ${SEED}: the four crew finds lie at their seeded spots; E on the ${firstId} picks it up and opens "${firstPage.heading}" with its own title and clue, E and G do nothing while it is open; the weapons' count stays "${countBefore}"; the bag's cards list no thread thing; ${pulseLine}; ${gateLine}`);
  if (s67.length) for (const problem of s67) fail('S67', `${tag} ${problem}`);
  else pass('S67', `${tag} a fresh hunt shows one open question; after a find the ship's question shows 1 of 4 with name, job and fate and a Read button ${readSize.toFixed(0)} px on its short side (needs 44) that opens the same title and words; four finds show 4 of 4; after the bell it is answered with five names and the seal coat, the confession reads again, and the third question is marked as not yet told; a new hunt puts the page back to one question`);
  if (s68.length) for (const problem of s68) fail('S68', `${tag} ${problem}`);
  else pass('S68', `${tag} the bell stands ${bellFromStand.toFixed(1)} m from the signal stand (at most 40) on ground the player stands beside; with 0 and 3 finds E tolls 1 stroke and says how many are known; with four the page has 4 slots and 4 buttons, the smallest ${smallest.toFixed(0)} px (needs 44) at 640 x 360, inside the screen and clear of the ${TOUCH_BUTTONS.length} touch buttons' boxes, and shows ${difficulty === 'easy' ? 'the watch order with counts' : 'the four clue lines'} (the other difficulty's lines after a switch at the bell); strokes: taps of ${wrong.join(', ')} rang ${rung.join(', ')} strokes; closing half set and "Start again" keep nothing; the wrong order ${wrong.join('-')} closes with "${thread.BELL_LINES.wrong}" and the same save; the right order ${code.join('-')} opens the confession, in the bag once, step unchanged; a later ring by the touch Grab button tolls 1 stroke and says the bell has told all it knows; a new hunt hides the finds again`);
  if (s69.length) for (const problem of s69) fail('S69', `${tag} ${problem}`);
  else pass('S69', `${tag} the same ${lights.length} light uuids from each load to its end; pipelines before>after: ${compiled.join('; ')}; saves in the shape of 7ef1a91 load unchanged with no crew found: ${loadedLines.join(', ')}; a hand-made save with the confession and no finds shows the question answered; no page errors`);
}

// ================= the keeper's thread (S77 to S79)

interface KeeperState extends ThreadState { pointer: { y: number; mark: number }; hour: number }
const keeperState = () => ev<KeeperState>('return game.state()');

async function checkKeeper(difficulty: 'easy' | 'hard') {
  const { freshSave } = await import('../src/game/Save');
  const keeper = await import('../src/game/keeper');
  const thread = await import('../src/game/thread');
  const rules = await import('../src/game/rules');
  const { ITEMS, RECIPES, has, pickSpots } = await import('../src/game/items');
  const { TOUCH_BUTTONS } = await import('../src/player/Touch');
  const { MARKS, MOORINGS } = await import('../src/game/voyage');
  const { LIGHTHOUSE } = await import('../src/world/layout');
  const story = await import('../src/game/story');
  type Save = ReturnType<typeof freshSave>;
  const tag = `(${difficulty})`;
  const other = difficulty === 'easy' ? 'hard' : 'easy';
  const SEED = difficulty === 'easy' ? 7 : 12;
  const s77: string[] = [], s78: string[] = [], s79: string[] = [];
  const walkIds = keeper.WALK_FINDS.map((find) => find.id);
  const keeperIds = [...walkIds, ...keeper.SLATE.gives, ...keeper.POST.gives];
  const crewIds = thread.CREW.map((member) => member.id);
  const fresh: Save = { ...freshSave(), seed: SEED, difficulty, finder: false };
  const marks = keeper.tideMarks(SEED), low = marks.indexOf(1);
  const parts = keeper.TIDE_PARTS;
  const countText = () => page.evaluate(() => document.querySelector('#hunt .count')?.textContent ?? '');
  const compiled: string[] = [];
  let lights: string[] = [];
  const sceneLights = () => ev<string[]>('const ids = []; ctx.engine.scene.traverse((o) => { if (o.isLight) ids.push(o.uuid); }); return ids.sort();');
  /** an action that must compile no pipeline and change no light */
  const measured = async (name: string, action: () => Promise<unknown>) => {
    await settled();
    const before = await pipelines();
    await action();
    await wait(800);
    const after = await pipelines();
    if (after !== before) s79.push(`${name} compiled ${after - before} pipelines`);
    if ((await sceneLights()).join() !== lights.join()) s79.push(`${name} changed the lights`);
    compiled.push(`${name} ${before}>${after}`);
  };
  /** load a save; the page is made again, and so are its lights */
  const load = async (save: unknown) => {
    await loadSave(save);
    lights = await sceneLights();
  };
  const setHour = (hour: number) => ev<number>(`return api.setTime(${hour}, true)`);
  const night = () => ev<number>('return ctx.tod.night');
  const atPost = async () => {
    const stood = await standBeside((await keeperState()).tidePost);
    await wait(300);
    return stood;
  };
  const keeperSeen = async () => (await questionsSeen()).find((question) => question.id === 'keeper');
  const lockSeen = () => page.evaluate(() => ({
    kind: document.querySelector<HTMLElement>('#hunt .page')?.dataset.lock ?? '',
    sub: document.querySelector('#hunt .page p.sub')?.textContent ?? '',
    lines: [...document.querySelectorAll('#hunt .page .lines li')].map((line) => line.textContent ?? ''),
    buttons: [...document.querySelectorAll<HTMLButtonElement>('#hunt .page .choices button')].map((button) => button.textContent ?? ''),
  }));
  const sameHour = (m: number, n: number) => Math.abs(m - n) < 1e-6;

  // ---- S77: the three things the keeper left lie at their seeded spots; each is picked up with E and opens its page
  await load(fresh);
  let state = await keeperState();
  const picked = pickSpots(SEED);
  const countBefore = await countText();
  let readSize = Infinity;
  for (const [index, id] of walkIds.entries()) {
    const hidden = state.hidden.find((entry) => entry.id === id), spot = picked.get(id)!.at;
    if (!hidden || Math.abs(hidden.x - spot[0]) > 0.01 || Math.abs(hidden.z - spot[1]) > 0.01) {
      s77.push(`${id} does not lie at its seeded spot ${spot}`);
      continue;
    }
    const stood = await placeAt(hidden.x, hidden.z, 0);
    if (stood.state !== 'ground' || stood.push > 0.3) s77.push(`at the ${id} the player is ${stood.state}, pushed ${stood.push.toFixed(2)} m`);
    await wait(300);
    const press = async () => {
      await key('KeyE');
      await wait(300);
    };
    if (index === 0) await measured('picking up a walk find', press);
    else await press();
    const seen = await pageSeen();
    const expected = keeper.walkFindPage(SEED, id, difficulty)!;
    state = await keeperState();
    if (!state.found.includes(id)) s77.push(`E did not pick up the ${id}`);
    if (!state.reading || state.heading !== expected.heading || seen.heading !== expected.heading || seen.title !== expected.title || seen.text !== expected.text) s77.push(`the ${id}'s page shows "${seen.heading}" / "${seen.title}" / "${seen.text}"`);
    if (!seen.text.includes(keeper.tideLine(SEED, index + 1, difficulty).slice(0, -1))) s77.push(`the ${id}'s page does not carry its line of the table`);
    if (walkIds.some((otherId) => otherId !== id && keeper.walkFindPage(SEED, otherId, difficulty)!.title === seen.title)) s77.push(`the ${id}'s page has another find's title`);
    // E and G do nothing while the page is open
    const before = await savedText();
    await key('KeyE');
    await key('KeyG');
    const during = await keeperState();
    if (!during.reading || during.found.length !== index + 1 || (await savedText()) !== before) s77.push(`with the ${id}'s page open E or G did something`);
    await closePage();
    // the questions page: n of 3, and a Read button that opens the same page again
    await openBag();
    const question = await keeperSeen();
    if (!question || question.state !== 'open' || !question.text.includes(`${index + 1} of ${walkIds.length}`) || question.walk.filter((row) => row.found).length !== index + 1 || question.walk.length !== walkIds.length) s77.push(`after ${index + 1} finds the keeper's question shows "${question?.text ?? 'nothing'}"`);
    else {
      if (question.reads.map((read) => read.id).join() !== walkIds.slice(0, index + 1).join()) s77.push(`after ${index + 1} finds the Read buttons are ${question.reads.map((read) => read.id)}`);
      for (const read of question.reads) readSize = Math.min(readSize, read.width, read.height);
      await page.click(`#hunt button.read[data-read="${id}"]`);
      await wait(300);
      const again = await pageSeen();
      if (!(await keeperState()).reading || again.heading !== expected.heading || again.title !== expected.title || again.text !== expected.text) s77.push(`Read on the ${id} opened "${again.heading}" / "${again.title}"`);
      await closePage();
    }
    await closeBag();
  }
  // the slate, beside the keeper's house
  state = await keeperState();
  const summit = (await ev<{ ground: number }>(`return { ground: ctx.hf.height(${LIGHTHOUSE.p[0]}, ${LIGHTHOUSE.p[1]}) }`)).ground;
  const bySlate = await standBeside(state.slate);
  await wait(300);
  if (bySlate.state !== 'ground' || bySlate.push > 0.3 || Math.abs(bySlate.pos[1] - summit) > 1) s77.push(`beside the slate the player is ${bySlate.state}, pushed ${bySlate.push.toFixed(2)} m, at height ${bySlate.pos[1].toFixed(2)} (the summit is at ${summit.toFixed(2)})`);
  const slatePrompt = await promptText();
  if (!slatePrompt.includes("Read the keeper's slate")) s77.push(`the prompt at the slate reads "${slatePrompt}"`);
  const slatePage = keeper.slatePage(SEED, difficulty);
  await measured('reading the slate', () => key('KeyE'));
  let seen = await pageSeen();
  state = await keeperState();
  if (!state.reading || seen.heading !== slatePage.heading || seen.title !== slatePage.title || seen.text !== slatePage.text || !state.bag.includes('tideTable')) s77.push(`the slate's page shows "${seen.heading}" / "${seen.title}", table held ${state.bag.includes('tideTable')}`);
  await closePage();
  let before = await savedText();
  await key('KeyE');
  await wait(300);
  seen = await pageSeen();
  if (!(await keeperState()).reading || seen.text !== slatePage.text || (await savedText()) !== before) s77.push('a second E at the slate did not open the same page with the save unchanged');
  await closePage();
  if ((await countText()) !== countBefore) s77.push(`the weapons' count changed from "${countBefore}" to "${await countText()}"`);
  await openBag();
  const cards = await threadCards(keeperIds);
  if (cards.length) s77.push(`the bag's cards list ${cards}`);
  let question = await keeperSeen();
  if (question?.reads.map((read) => read.id).join() !== [...walkIds, 'tideTable'].join()) s77.push(`with the slate and three finds the Read buttons are ${question?.reads.map((read) => read.id)}`);
  for (const read of question?.reads ?? []) readSize = Math.min(readSize, read.width, read.height);
  if (!(readSize >= 44)) s77.push(`the smallest Read button is ${readSize.toFixed(0)} px`);
  await page.click('#hunt button.read[data-read="tideTable"]');
  await wait(300);
  seen = await pageSeen();
  if (seen.title !== slatePage.title || seen.text !== slatePage.text) s77.push(`Read on the slate opened "${seen.heading}" / "${seen.title}"`);
  await closePage();
  await closeBag();

  // ---- S78: the tide post. The clock is frozen by the harness; only a wait moves it
  // with no line: the reading and how many lines are known, and no page
  await load(fresh);
  state = await keeperState();
  const byPost = await atPost();
  if (byPost.state !== 'ground' || byPost.push > 0.3 || !(byPost.pos[1] >= 0.3 && byPost.pos[1] <= 4)) s78.push(`beside the post the player is ${byPost.state}, pushed ${byPost.push.toFixed(2)} m, ${byPost.pos[1].toFixed(2)} m above the sea`);
  const postPrompt = await promptText();
  if (!postPrompt.includes('Read the tide post')) s78.push(`the prompt at the post reads "${postPrompt}"`);
  await setHour(12);
  before = await savedText();
  await key('KeyE');
  await wait(300);
  state = await keeperState();
  const noneLine = await said();
  if (noneLine !== keeper.readPost(fresh, 12).line || !noneLine.includes('0 of the 4') || state.locking || state.reading || (await savedText()) !== before) s78.push(`with no line the post said "${noneLine}", lock open ${state.locking}`);
  // the pointer: one height for each mark, at each part's wait hour and elsewhere in the part
  const heights: number[] = [];
  for (const [index, part] of parts.entries()) {
    await measured(`the clock set to ${part.id}`, () => setHour(part.wait));
    const atWait = (await keeperState()).pointer;
    await setHour((part.from + 0.25) % 24);
    await wait(200);
    const inPart = (await keeperState()).pointer;
    heights[marks[index] - 1] = atWait.y;
    if (atWait.mark !== marks[index] || inPart.mark !== marks[index] || Math.abs(atWait.y - inPart.y) > 1e-6) s78.push(`in the ${part.id} the pointer stands at mark ${atWait.mark} (${atWait.y.toFixed(2)} m), then mark ${inPart.mark} (${inPart.y.toFixed(2)} m); the table says ${marks[index]}`);
  }
  if (heights.length !== 4 || heights.some((height, index) => index > 0 && !(height - heights[index - 1] > 0.1))) s78.push(`the pointer's four heights are ${heights.map((height) => height?.toFixed(2))}`);
  // with three lines
  const three = walkIds.reduce((save, id) => rules.collectItem(save, id).save, fresh);
  await load(three);
  await atPost();
  await setHour(12);
  before = await savedText();
  await key('KeyE');
  await wait(300);
  state = await keeperState();
  const threeLine = await said();
  if (threeLine !== keeper.readPost(three, 12).line || !threeLine.includes('3 of the 4') || state.locking || state.reading || (await savedText()) !== before) s78.push(`with three lines the post said "${threeLine}", lock open ${state.locking}`);
  // with all four: the page
  const ready = keeper.readSlate(three).save;
  await load(ready);
  await atPost();
  await setHour(12);
  before = await savedText();
  await measured("opening the post's page", () => key('KeyE'));
  state = await keeperState();
  let lock = await lockSeen();
  if (!state.locking || lock.kind !== 'tide' || lock.buttons.join() !== parts.map((part) => part.name).join() || lock.lines.join('|') !== keeper.postLines(ready).join('|') || !lock.sub.startsWith(keeper.postReading(SEED, 12))) s78.push(`with four lines the post's page shows ${lock.buttons.length} buttons (${lock.buttons}), "${lock.sub}", lines "${lock.lines.join(' / ')}"`);
  let smallest = Infinity, overlapping = 0;
  {
    await page.setViewportSize({ width: 640, height: 360 });
    await wait(400);
    const boxes = await page.evaluate(() => {
      document.querySelector('#hunt .page .choices')?.scrollIntoView({ block: 'center' });
      return [...document.querySelectorAll('#hunt .page .choices button')].map((node) => {
        const box = node.getBoundingClientRect();
        return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      });
    });
    const touch = TOUCH_BUTTONS.map((button) => ({ label: button.label, left: 640 - button.right - button.size / 2, right: 640 - button.right + button.size / 2, top: 360 - button.bottom - button.size / 2, bottom: 360 - button.bottom + button.size / 2 }));
    if (boxes.length !== 4) s78.push(`at 640 x 360 the post's page has ${boxes.length} buttons`);
    for (const box of boxes) {
      smallest = Math.min(smallest, box.right - box.left, box.bottom - box.top);
      if (box.left < 0 || box.top < 0 || box.right > 640 || box.bottom > 360) s78.push(`at 640 x 360 a wait button lies outside the screen (${box.left.toFixed(0)}, ${box.top.toFixed(0)} to ${box.right.toFixed(0)}, ${box.bottom.toFixed(0)})`);
      for (const button of touch) {
        if (!(box.left < button.right && button.left < box.right && box.top < button.bottom && button.top < box.bottom)) continue;
        overlapping++;
        s78.push(`at 640 x 360 a wait button lies under the ${button.label} touch button`);
      }
    }
    if (!(smallest >= 44)) s78.push(`at 640 x 360 the smallest wait button is ${smallest.toFixed(0)} px`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await wait(400);
  }
  // closed without choosing: nothing changes
  await key('KeyJ');
  await wait(200);
  state = await keeperState();
  if (state.locking || (await savedText()) !== before || !sameHour(state.hour, 12)) s78.push(`closing the post's page without choosing left the hour at ${state.hour}, lock open ${state.locking}`);
  // the difficulty switched at the post: the page shows the other difficulty's lines, and back again
  await openBag();
  await page.click('#hunt [data-action="difficulty"]');
  await wait(200);
  await closeBag();
  await atPost();
  await key('KeyE');
  await wait(300);
  lock = await lockSeen();
  if (lock.lines.join('|') !== keeper.postLines({ ...ready, difficulty: other }).join('|')) s78.push(`switched to ${other} at the post, the page shows "${lock.lines.join(' / ')}"`);
  await key('KeyJ');
  await openBag();
  await page.click('#hunt [data-action="difficulty"]');
  await wait(200);
  await closeBag();
  if ((await savedText()) !== before) s78.push('switching the difficulty and back changed the save');
  // each part that is not low water: the clock moves to its wait hour, the box stays shut, the save is kept.
  // The first of them is done on the touch screen: the E button opens the page and a tap picks the part
  const waited: string[] = [];
  const nights: Record<string, number> = {};
  for (const [index, part] of parts.entries()) {
    if (index === low) continue;
    await atPost();
    await setHour(12);
    const byTouch = waited.length === 0;
    if (byTouch) {
      await page.evaluate(() => {
        const canvas = document.querySelector('canvas')!;
        for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 7, clientX: window.innerWidth * 0.8, clientY: window.innerHeight * 0.3, bubbles: true }));
      });
      await wait(300);
      await page.evaluate(() => {
        const grab = document.querySelector('#touch button[data-code="KeyE"]')!;
        for (const type of ['pointerdown', 'pointerup']) grab.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 9, bubbles: true }));
      });
    } else await key('KeyE');
    await wait(400);
    if (!(await keeperState()).locking) s78.push(`the post's page did not open ${byTouch ? 'by the touch E button' : 'with E'} before the wait until ${part.id}`);
    await measured(`a wait until ${part.id}`, async () => {
      if (byTouch) await page.tap(`#hunt .page .choices button[data-lock="${index}"]`).catch(() => page.click(`#hunt .page .choices button[data-lock="${index}"]`));
      else await page.click(`#hunt .page .choices button[data-lock="${index}"]`);
      await wait(300);
    });
    if (byTouch) await ev('ctx.input.touch.active = false');
    state = await keeperState();
    const line = await said();
    nights[part.id] = await night();
    if (!sameHour(state.hour, part.wait) || state.locking || state.reading || line !== keeper.readPost(ready, 12, index).line || !line.includes(keeper.POST_LINES.wrong) || state.pointer.mark !== marks[index] || (await savedText()) !== before) s78.push(`a wait until ${part.id}: hour ${state.hour}, said "${line}", pointer at mark ${state.pointer.mark}, save changed ${(await savedText()) !== before}`);
    waited.push(`${part.id} to hour ${state.hour}${byTouch ? ' (touch)' : ''}`);
  }
  // low water, with the hour already inside that part but not at its wait hour: the choice still has to be made
  const inside = (parts[low].from + 0.25) % 24;
  await atPost();
  await setHour(inside);
  await key('KeyE');
  await wait(300);
  state = await keeperState();
  if (!state.locking || state.reading || state.bag.includes('keeperNote')) s78.push(`at hour ${inside}, already low water, E did not open the page to choose from`);
  await measured(`a wait until ${parts[low].id}, low water`, async () => {
    await page.click(`#hunt .page .choices button[data-lock="${low}"]`);
    await wait(300);
  });
  state = await keeperState();
  nights[parts[low].id] = await night();
  seen = await pageSeen();
  if (!sameHour(state.hour, parts[low].wait) || !state.reading || seen.heading !== keeper.KEEPER_NOTE.heading || seen.title !== keeper.KEEPER_NOTE.title || seen.text !== keeper.notePage(SEED, difficulty).text || !state.bag.includes('keeperNote')) s78.push(`low water: hour ${state.hour}, page "${seen.heading}" / "${seen.title}", note held ${state.bag.includes('keeperNote')}`);
  await closePage();
  if (!(nights.night > 0.5) || !(nights.morning < 0.5)) s78.push(`after a wait until night the sky's night is ${nights.night}, after a wait until morning ${nights.morning}`);
  await openBag();
  question = await keeperSeen();
  if (question?.state !== 'answered' || !question.text.includes(keeper.KEEPER_QUESTION.answer)) s78.push(`after the note the keeper's question shows "${question?.text ?? 'nothing'}"`);
  await measured('reading the note again', async () => {
    await page.click('#hunt button.read[data-read="keeperNote"]');
    await wait(300);
  });
  seen = await pageSeen();
  if (seen.title !== keeper.KEEPER_NOTE.title || seen.text !== keeper.notePage(SEED, difficulty).text) s78.push(`Read on the note opened "${seen.heading}" / "${seen.title}"`);
  await closePage();
  await closeBag();
  // a later E: the box is empty
  await atPost();
  before = await savedText();
  const hourBefore = (await keeperState()).hour;
  await key('KeyE');
  await wait(300);
  state = await keeperState();
  const emptyLine = await said();
  if (!emptyLine.includes(keeper.POST_LINES.empty) || state.locking || state.reading || !sameHour(state.hour, hourBefore) || (await savedText()) !== before) s78.push(`a later E at the post said "${emptyLine}", lock open ${state.locking}`);
  // a new hunt: the finds are hidden again, the slate is forgotten, a table is dealt
  const finished = JSON.parse(before) as Save;
  const newHunt = async () => {
    await openBag();
    await page.click('#hunt [data-action="newHunt"]');
    await page.click('#hunt [data-action="newHunt"]');
    await wait(400);
  };
  const renewedProblem = async () => {
    const now = await keeperState();
    const renewed = JSON.parse(await savedText()) as Save;
    const spots = pickSpots(renewed.seed);
    const misplaced = walkIds.filter((id) => {
      const hidden = now.hidden.find((entry) => entry.id === id), spot = spots.get(id)!.at;
      return !hidden || Math.abs(hidden.x - spot[0]) > 0.01 || Math.abs(hidden.z - spot[1]) > 0.01;
    });
    await openBag();
    const shown = (await questionsSeen()).map((entry) => entry.id).join();
    await closeBag();
    return renewed.found.length || renewed.made.length || misplaced.length || shown !== 'gifts' || now.pointer.mark !== keeper.tideMark(renewed.seed, now.hour) ? `found ${renewed.found}, made ${renewed.made}, misplaced ${misplaced}, questions ${shown}, pointer at mark ${now.pointer.mark}` : '';
  };
  await measured('a new hunt', newHunt);
  let renewedLine = await renewedProblem();
  if (renewedLine) s78.push(`a new hunt did not start the keeper's thread again: ${renewedLine}`);

  // ---- S79: a new hunt after loading a save that holds everything; old saves; a hand-made save
  await load(finished);
  await measured('a new hunt after loading a save with the finds, the table and the note', newHunt);
  renewedLine = await renewedProblem();
  if (renewedLine) s79.push(`a new hunt after a load did not start the keeper's thread again: ${renewedLine}`);
  // saves in the shape of dd2cdf8, at steps 0, 5 and 13, made by the rules with this thread untouched; the last holds the crew's things and the confession
  const context = (save: Save) => {
    const lockKind = story.STEPS[save.step]?.lock;
    return { night: 1, facing: story.SIGHT_BEARING, pick: story.DIAL[save.difficulty].answer, code: lockKind ? story.lockAnswer(save.seed, lockKind) : undefined };
  };
  const build = (save: Save, id: string): Save => {
    if (has(save).includes(id)) return save;
    if (ITEMS.some((item) => item.id === id)) return rules.collectItem(save, id).save;
    const recipe = RECIPES.find((entry) => entry.output === id)!;
    for (const input of recipe.inputs) save = build(save, input);
    return rules.combine(save, recipe.inputs[0], recipe.inputs[1]).save;
  };
  const oldSaves: Record<number, Save> = { 0: fresh };
  for (let save = fresh, guard = 0; guard < 100 && !rules.storyDone(save); guard++) {
    const step = rules.nextStep(save)!;
    if (step.needs) {
      save = build(save, step.needs.thing);
      if (step.needs.how === 'held') save = { ...save, equipped: step.needs.thing };
      if (step.needs.how === 'berthed') save = rules.bringRaft(save, MOORINGS.find((mooring) => mooring.id === 'skerryMooring')!.id).save;
    }
    let outcome = step.kind === 'combine' ? rules.combine(save, 'tornLeft', 'tornRight') : rules.actStep(save, step.id, context(save));
    if (step.kind === 'marks') {
      const unseen = MARKS.find((mark) => !save.marks.includes(mark.id))!;
      outcome = rules.seeMark(save, unseen.id, unseen.kind === 'far' ? { scoped: true, torch: false, night: 0 } : { scoped: false, torch: true, night: 1 });
    } else if (!outcome.ok && outcome.message === 'needLens') outcome = { ...rules.combine(save, 'ring', 'lens'), ok: false };
    else if (!outcome.ok && outcome.message === 'needKey') outcome = { ...rules.combine(save, 'keyA', 'keyB'), ok: false };
    if (outcome.save === save) throw new Error(`the rules are stuck at ${step.id}`);
    save = outcome.save;
    if (save.step === 5 || save.step === 13) oldSaves[save.step] = save;
  }
  if (oldSaves[13]) {
    const withCrew = crewIds.reduce((save, id) => rules.collectItem(save, id).save, oldSaves[13]);
    oldSaves[13] = thread.ringBell(withCrew, thread.bellCode(SEED)).save;
  }
  const loadedLines: string[] = [];
  for (const step of [0, 5, 13]) {
    const old = oldSaves[step];
    if (!old || (step === 13 && !old.made.includes('confession'))) {
      s79.push(`no save could be made at step ${step}`);
      continue;
    }
    await load(old);
    state = await keeperState();
    await openBag();
    const questions = await questionsSeen();
    await closeBag();
    const bag = [...has(old)].sort().join(), oldMarks = [...old.marks].sort().join();
    const expected = thread.questionsView(old).map((entry) => `${entry.id}:${entry.answered ? 'answered' : entry.untold ? 'untold' : 'open'}`).join();
    const shown = questions.map((entry) => `${entry.id}:${entry.state}`).join();
    if (state.step !== step || [...state.bag].sort().join() !== bag || [...state.marks].sort().join() !== oldMarks || state.bag.some((id) => keeperIds.includes(id)) || state.hidden.filter((entry) => walkIds.includes(entry.id)).length !== walkIds.length) s79.push(`an old save at step ${step} loaded at step ${state.step} with a different bag or marks, or with a keeper thing`);
    if (shown !== expected || questions.some((entry) => entry.id === 'keeper') || (step === 13 && questions.find((entry) => entry.id === 'ship')?.state !== 'answered')) s79.push(`an old save at step ${step} shows the questions ${shown} (the rules say ${expected})`);
    loadedLines.push(`step ${step} (${state.bag.length} things, ${state.marks.length} marks, questions ${shown})`);
  }
  // a save with the note and nothing else of the thread, made by hand: the question shows answered, and nothing breaks
  await load({ ...fresh, made: ['keeperNote'] });
  await openBag();
  question = await keeperSeen();
  if (question?.state !== 'answered') s79.push('a hand-made save with the note and no slate or finds does not show the question answered');
  await closeBag();
  await atPost();
  await key('KeyE');
  await wait(300);
  if (!(await said()).includes(keeper.POST_LINES.empty)) s79.push('with a hand-made note the post does not say its box is empty');
  if ((await sceneLights()).join() !== lights.join()) s79.push('the lights changed by the end');
  const errors = pageErrors();
  if (errors.length) s79.push(`page errors: ${errors.join(' | ')}`);

  if (s77.length) for (const problem of s77) fail('S77', `${tag} ${problem}`);
  else pass('S77', `${tag} seed ${SEED}: the ${walkIds.length} walk finds lie at their seeded spots on ground the player stands on; E picks each up and opens its own page with its line of the table, E and G do nothing while it is open; the questions page counts 1, 2 and 3 of ${walkIds.length}; the slate is stood beside at height ${bySlate.pos[1].toFixed(2)} m (the summit is at ${summit.toFixed(2)}, within 1), E opens its page and a second E opens it again with the save unchanged; the weapons' count stays "${countBefore}"; the bag's cards list none of the ${keeperIds.length} thread things; the smallest Read button is ${readSize.toFixed(0)} px (needs 44) and each opens the same title and words`);
  if (s78.length) for (const problem of s78) fail('S78', `${tag} ${problem}`);
  else pass('S78', `${tag} the post is stood beside ${byPost.pos[1].toFixed(2)} m above the sea (0.3 to 4); the pointer stands at ${new Set(heights.map((height) => height.toFixed(2))).size} different heights (${heights.map((height, index) => `${height.toFixed(2)} m for mark ${index + 1}`).join(', ')}), the same anywhere in a part; with 0 and 3 lines E says the reading and how many are known and opens no page; with four the page has 4 buttons, the smallest ${smallest.toFixed(0)} px (needs 44) at 640 x 360, inside the screen, ${overlapping} of them overlapping a touch button's box, and shows the ${difficulty} lines, then the ${other} ones after a switch; closing it changes nothing; waits that are not low water: ${waited.join(', ')}, each saying the box stays shut with the save kept; night after the wait until night ${nights.night.toFixed(2)} (above 0.5), after the wait until morning ${nights.morning.toFixed(2)} (below 0.5); from hour ${inside}, inside low water, choosing ${parts[low].id} sets hour ${parts[low].wait} and opens the note, which answers the question; a later E says the box is empty; a new hunt hides the finds again, forgets the slate and deals a table`);
  if (s79.length) for (const problem of s79) fail('S79', `${tag} ${problem}`);
  else pass('S79', `${tag} the same ${lights.length} light uuids from each load to its end; pipelines before>after: ${compiled.join('; ')}; saves in the shape of dd2cdf8 load unchanged with no keeper thing: ${loadedLines.join(', ')}; a hand-made save with the note alone shows the question answered; no page errors`);
}

// ---- the follower's thread, first part (S88-S92): the seal, the whistle and the rock, in the running game

interface SealSeen { drawn: boolean; mode: string; clip: string; landings: number; at: { x: number; y: number; z: number }; place: { x: number; z: number }; head: number; sea: number; depth: number; ground: number }
interface FollowerState extends GameState { heading: string; seal: SealSeen | null; whistle: { rock: { x: number; y: number; z: number }; notes: number; lines: string[] } }
const followerState = () => ev<FollowerState>('return game.state()');

async function checkFollower(difficulty: 'easy' | 'hard') {
  const { freshSave } = await import('../src/game/Save');
  const follower = await import('../src/game/follower');
  const thread = await import('../src/game/thread');
  const rules = await import('../src/game/rules');
  const story = await import('../src/game/story');
  const { ITEMS, RECIPES, has, pickSpots } = await import('../src/game/items');
  const { MARKS, MOORINGS } = await import('../src/game/voyage');
  const { TOUCH_BUTTONS } = await import('../src/player/Touch');
  type Save = ReturnType<typeof freshSave>;
  const tag = `(${difficulty})`;
  const SEED = difficulty === 'easy' ? 7 : 12;
  const { SEAL } = follower;
  const s88: string[] = [], s89: string[] = [], s90: string[] = [], s91: string[] = [], s92: string[] = [];
  const fresh: Save = { ...freshSave(), seed: SEED, difficulty, finder: false };
  const right = follower.tune(SEED), wrong = [...right].reverse();
  const SEAL_FILE = '**/assets/life/seal.glb';
  const followerIds = [follower.WHISTLE, ...follower.ROCK.gives];
  const sceneLights = () => ev<string[]>('const ids = []; ctx.engine.scene.traverse((o) => { if (o.isLight) ids.push(o.uuid); }); return ids.sort();');
  const compiled: string[] = [];
  let lights: string[] = [], pipelinesAtLoad = 0, loadName = '';
  /** close a page load's account: nothing compiled and no light changed since it was ready */
  const closeLoad = async () => {
    if (!loadName) return;
    await settled();
    const after = await pipelines();
    if (after !== pipelinesAtLoad) s92.push(`${loadName}: ${after - pipelinesAtLoad} pipelines compiled`);
    if ((await sceneLights()).join() !== lights.join()) s92.push(`${loadName}: the light uuids changed`);
    compiled.push(`${loadName} ${pipelinesAtLoad}>${after}`);
  };
  const load = async (name: string, save: unknown) => {
    await closeLoad();
    await loadSave(save);
    loadName = name;
    lights = await sceneLights();
    pipelinesAtLoad = await pipelines();
  };
  const seal = async () => (await followerState()).seal!;
  /** watch her until `done`, for at most `seconds` of game time */
  const until = async (done: (seen: SealSeen) => boolean, seconds: number) => {
    const from = await gameTime();
    const modes: string[] = [], clips = new Set<string>();
    for (;;) {
      const seen = await seal();
      if (modes[modes.length - 1] !== seen.mode) modes.push(seen.mode);
      if (seen.clip) clips.add(seen.clip);
      const took = (await gameTime()) - from;
      if (done(seen) || took > seconds) return { seen, took, modes, clips, ok: done(seen) };
      await wait(100);
    }
  };
  const BEACH = { x: -764, z: 178, yaw: -Math.PI / 2 };
  const afloat = ['rest', 'rise', 'watch', 'settle', 'swim'];
  const landing: string[] = follower.LANDING_MODES;
  const atRock = async () => {
    const stood = await standBeside((await followerState()).whistle.rock, 1.6);
    await wait(300);
    return stood;
  };
  const lockSeen = () => page.evaluate(() => ({
    kind: document.querySelector<HTMLElement>('#hunt .page')?.dataset.lock ?? '',
    lines: [...document.querySelectorAll('#hunt .page .lines li')].map((line) => line.textContent ?? ''),
    slots: document.querySelectorAll('#hunt .page .slots span').length,
    buttons: [...document.querySelectorAll<HTMLButtonElement>('#hunt .page .choices button')].map((button) => ({ hole: Number(button.dataset.lock), off: button.disabled })),
  }));
  const tap = async (notes: number[]) => {
    for (const note of notes) {
      await page.click(`#hunt .page .choices button[data-lock="${note}"]`);
      await wait(150);
    }
    await wait(350);
  };
  /** E at the rock, then the notes */
  const play = async (notes: number[]) => {
    await key('KeyE');
    await wait(200);
    await tap(notes);
  };
  const followerSeen = async () => (await questionsSeen()).find((question) => question.id === 'follower');
  /** a close look at her, from up the beach or over the water */
  const closeShot = async (name: string) => {
    const seen = await seal();
    const cx = seen.at.x + 4.5, cz = seen.at.z - 2.5;
    const floor = await ev<number>(`return Math.max(0, ctx.hf.height(${cx}, ${cz}))`);
    await ev(`ctx.cameraRig.set({ pos: [${cx}, ${floor + 1.2}, ${cz}], target: [${seen.at.x}, ${seen.at.y + 0.5}, ${seen.at.z}] });`);
    await wait(300);
    await page.screenshot({ path: `${out}/${name}.png` });
    await ev("ctx.cameraRig.set('follow');");
  };

  // ---- S89 (a): the whistle's three spots are sand by the sea, where the player can stand
  const item = ITEMS.find((entry) => entry.id === follower.WHISTLE)!;
  await load('a fresh hunt', fresh);
  let state = await followerState();
  if (!state.seal) s88.push('there is no seal');
  const spotLines: string[] = [];
  for (const spot of item.spots) {
    const [x, z] = spot.at;
    const ground = await ev<{ sand: number; shore: number; height: number }>(`return { sand: ctx.hf.sand(${x}, ${z}), shore: ctx.hf.shoreDist(${x}, ${z}), height: ctx.hf.height(${x}, ${z}) }`);
    const stood = await placeAt(x, z);
    if (ground.sand < 0.6 || ground.shore > 12 || ground.shore < 0 || stood.state !== 'ground' || stood.push > 0.3) s89.push(`the spot at ${x}, ${z}: sand ${ground.sand.toFixed(2)}, ${ground.shore.toFixed(1)} m from the sea, ${stood.state}, pushed ${stood.push.toFixed(2)} m`);
    spotLines.push(`${x},${z} sand ${ground.sand.toFixed(2)} ${ground.shore.toFixed(1)} m from the sea`);
  }

  // ---- S88: before the answer she keeps to her water off the west beach
  await placeAt(BEACH.x, BEACH.z, BEACH.yaw);
  const first = await until((seen) => seen.drawn, 30);
  if (!first.ok) s88.push('not drawn within 30 s of the player reaching the west beach');
  const watching = await until((seen) => seen.mode === 'watch', 40);
  await wait(900);
  let seen = await seal();
  const origin = seen.sea - seen.at.y, head = seen.head - seen.sea;
  if (!watching.ok || !(origin > 0) || !(head > 0) || seen.depth < SEAL.floatDepth) s88.push(`upright: ${seen.mode}, origin ${origin.toFixed(2)} m under and head ${head.toFixed(2)} m over the surface, in ${seen.depth.toFixed(2)} m of sea`);
  const fromPlayer = Math.hypot(seen.place.x - BEACH.x, seen.place.z - BEACH.z);
  await page.screenshot({ path: `${out}/seal-upright-${difficulty}-far.png` });
  await closeShot(`seal-upright-${difficulty}`);
  const minute = await until(() => false, 60 - first.took - watching.took);
  const clips = new Set([...first.clips, ...watching.clips, ...minute.clips]);
  if (clips.size < 2) s88.push(`her clip did not change in 60 s (${[...clips]})`);
  // walking and swimming straight at her: she dives before the player is within 6 m
  let nearest = Infinity, divedAt = -1;
  const chaseFrom = await gameTime();
  while ((await gameTime()) - chaseFrom < 50) {
    const now = await seal(), here = await player();
    const gap = Math.hypot(here.pos[0] - now.place.x, here.pos[2] - now.place.z);
    if (now.mode === 'dive' || now.mode === 'hidden') {
      divedAt = gap;
      break;
    }
    if (now.drawn) nearest = Math.min(nearest, gap);
    await ev(`api.act('run', 0.3, ${Math.atan2(now.place.x - here.pos[0], -(now.place.z - here.pos[2]))})`);
    await wait(110);
  }
  if (divedAt < 0 || nearest < 6) s88.push(divedAt < 0 ? 'she did not dive from a player swimming at her for 50 s' : `she let the player within ${nearest.toFixed(1)} m`);
  const upLine = `drawn ${first.took.toFixed(1)} s after the player reached the west beach, ${fromPlayer.toFixed(0)} m off in ${seen.depth.toFixed(2)} m of sea (needs ${SEAL.floatDepth}); upright her origin is ${origin.toFixed(2)} m under the surface and her head ${head.toFixed(2)} m over it; ${clips.size} clips in 60 s (${[...clips].join(', ')}); a player walking and swimming at her gets no nearer than ${nearest.toFixed(1)} m before she dives (needs 6)`;

  // ---- S89 (b): the whistle lies at its seeded spot; E picks it up and opens its page
  const spot = pickSpots(SEED).get(follower.WHISTLE)!;
  state = await followerState();
  const lying = state.hidden.find((entry) => entry.id === follower.WHISTLE);
  if (!lying || lying.x !== spot.at[0] || lying.z !== spot.at[1]) s89.push(`the whistle lies at ${lying?.x}, ${lying?.z}, not at its seeded spot ${spot.at}`);
  await placeAt(spot.at[0] + 0.5, spot.at[1]);
  let before = await savedText();
  await key('KeyE');
  await wait(300);
  state = await followerState();
  let shown = await pageSeen();
  if (!state.found.includes(follower.WHISTLE) || !state.reading || shown.heading !== follower.WHISTLE_PAGE.heading || shown.text !== follower.WHISTLE_PAGE.text || before === (await savedText())) s89.push(`E at the whistle: found ${state.found}, reading ${state.reading}, heading "${shown.heading}"`);
  await closePage();
  // (c) the rock with the whistle and no letter
  const byRock = await atRock();
  if (byRock.state !== 'ground' || byRock.push > 0.3) s89.push(`beside the rock the player is ${byRock.state}, pushed ${byRock.push.toFixed(2)} m`);
  if ((await promptText()) !== 'Play the bone whistle') s89.push(`the rock's prompt is "${await promptText()}"`);
  before = await savedText();
  let notes = (await followerState()).whistle.notes;
  await key('KeyE');
  let lock = await lockSeen();
  state = await followerState();
  if (!state.locking || lock.kind !== 'whistle' || lock.buttons.length !== 4 || lock.slots !== 4 || lock.lines.length !== 0) s89.push(`with the whistle and no letter the page is "${lock.kind}" with ${lock.buttons.length} buttons, ${lock.slots} slots, ${lock.lines.length} lines`);
  await tap(wrong.slice(0, 2));
  lock = await lockSeen();
  if (lock.buttons.filter((button) => button.off).length !== 2) s89.push('a hole played is not used up');
  await tap(wrong.slice(2));
  let line = await said();
  state = await followerState();
  if (line !== follower.needTuneLine([false, false]) || state.locking || state.whistle.notes !== notes + 4 || (await savedText()) !== before) s89.push(`with no letter four notes said "${line}" and sounded ${state.whistle.notes - notes}`);
  // (d) one letter: its line shows, the other letter is named
  const withWhistle = rules.collectItem(fresh, follower.WHISTLE).save;
  const one: Save = { ...withWhistle, made: ['keeperNote'] };
  await load('the whistle and the note', one);
  await atRock();
  before = await savedText();
  await key('KeyE');
  lock = await lockSeen();
  if (lock.lines.join('|') !== follower.whistleLines(one).join('|') || lock.lines.length !== 1) s89.push(`with the note only the page shows "${lock.lines.join(' / ')}"`);
  await tap(right);
  line = await said();
  if (line !== follower.needTuneLine([false, true]) || (await savedText()) !== before) s89.push(`with the note only the right tune said "${line}"`);
  // (e) both letters: the page's sizes at 640 x 360, then a wrong tune
  const ready: Save = { ...withWhistle, made: ['confession', 'keeperNote'] };
  await load('the whistle and both letters', ready);
  await atRock();
  before = await savedText();
  notes = (await followerState()).whistle.notes;
  await key('KeyE');
  lock = await lockSeen();
  if (lock.lines.join('|') !== follower.whistleLines(ready).join('|') || lock.lines.length !== 2) s89.push(`with both letters the page shows "${lock.lines.join(' / ')}"`);
  let smallest = Infinity;
  {
    await page.setViewportSize({ width: 640, height: 360 });
    await wait(400);
    const boxes = await page.evaluate(() => {
      document.querySelector('#hunt .page .choices')?.scrollIntoView({ block: 'center' });
      return [...document.querySelectorAll('#hunt .page .choices button')].map((node) => {
        const box = node.getBoundingClientRect();
        return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      });
    });
    const touch = TOUCH_BUTTONS.map((button) => ({ label: button.label, left: 640 - button.right - button.size / 2, right: 640 - button.right + button.size / 2, top: 360 - button.bottom - button.size / 2, bottom: 360 - button.bottom + button.size / 2 }));
    if (boxes.length !== 4) s89.push(`at 640 x 360 the tune's page has ${boxes.length} buttons`);
    for (const box of boxes) {
      smallest = Math.min(smallest, box.right - box.left, box.bottom - box.top);
      if (box.left < 0 || box.top < 0 || box.right > 640 || box.bottom > 360) s89.push(`at 640 x 360 a hole's button lies outside the screen (${box.left.toFixed(0)}, ${box.top.toFixed(0)} to ${box.right.toFixed(0)}, ${box.bottom.toFixed(0)})`);
      for (const button of touch) if (box.left < button.right && box.right > button.left && box.top < button.bottom && box.bottom > button.top) s89.push(`at 640 x 360 a hole's button lies under the ${button.label} touch button`);
    }
    if (!(smallest >= 44)) s89.push(`at 640 x 360 the smallest hole's button is ${smallest.toFixed(0)} px`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await wait(300);
  }
  await tap(wrong);
  line = await said();
  state = await followerState();
  if (line !== `${follower.WHISTLE_LINES.quiet} ${follower.WHISTLE_LINES.wrong}` || state.whistle.notes !== notes + 4 || (await savedText()) !== before) s89.push(`with both letters a wrong tune said "${line}"`);
  await wait(2600);

  // ---- S90: the right tune brings her up the sand, and her page opens by itself, once
  const tuneAt = await gameTime();
  await play(right);
  line = await said();
  let save = JSON.parse(await savedText()) as Save;
  if (line !== follower.WHISTLE_LINES.comes || save.made.filter((id) => id === 'sealAnswer').length !== 1 || save.made.length !== ready.made.length + 1) s90.push(`the right tune said "${line}", made ${save.made}`);
  const landed = await until((now) => now.mode === 'ashore', SEAL.landWithin);
  const landedAfter = (await gameTime()) - tuneAt;
  await wait(500);
  state = await followerState();
  seen = state.seal!;
  const rock = state.whistle.rock;
  const fromRock = Math.hypot(seen.at.x - rock.x, seen.at.z - rock.z), overGround = seen.at.y - seen.ground;
  if (!landed.ok || fromRock > 8 || Math.abs(overGround) > 0.2) s90.push(`${landed.ok ? 'ashore' : `not ashore (${seen.mode})`} ${landedAfter.toFixed(1)} s after the tune, ${fromRock.toFixed(1)} m from the rock, origin ${overGround.toFixed(2)} m from the ground`);
  shown = await pageSeen();
  if (!state.reading || shown.heading !== follower.SEAL_ANSWER.heading || shown.text !== follower.SEAL_ANSWER.text) s90.push(`her page did not open by itself (reading ${state.reading}, heading "${shown.heading}")`);
  await closePage();
  await wait(400);
  await page.screenshot({ path: `${out}/seal-ashore-${difficulty}-far.png` });
  await closeShot(`seal-ashore-${difficulty}`);
  // it does not open again while she stays; it is on the questions page with a Read button
  const stayed = await until((now) => now.mode !== 'ashore', 20);
  state = await followerState();
  if (stayed.ok) s90.push(`she left ${stayed.took.toFixed(1)} s after landing with the player beside her`);
  if (state.reading) s90.push('her page opened a second time');
  await openBag();
  let question = await followerSeen();
  if (question?.state !== 'answered' || question.reads.map((read) => read.id).join() !== `${follower.WHISTLE},sealAnswer`) s90.push(`the questions page shows the follower's question ${question?.state} with Read buttons ${question?.reads.map((read) => read.id)}`);
  await page.click('#hunt .questions button.read[data-read="sealAnswer"]');
  await wait(300);
  shown = await pageSeen();
  if (shown.title !== follower.SEAL_ANSWER.title) s90.push(`Read on the questions page opens "${shown.title}"`);
  await closePage();
  await closeBag();
  // she goes back to the sea when the player walks away
  await placeAt(rock.x + 45, rock.z, -Math.PI / 2);
  const left = await until((now) => now.drawn && afloat.includes(now.mode), 40);
  if (!left.ok || left.seen.depth < SEAL.floatDepth) s90.push(`after the player walked away she is ${left.seen.mode} in ${left.seen.depth.toFixed(2)} m of sea`);
  // the tune again: she comes again, the save unchanged, no page
  await atRock();
  before = await savedText();
  const againAt = await gameTime();
  await play(right);
  const againLine = await said();
  const again = await until((now) => now.mode === 'ashore', SEAL.landWithin);
  const againAfter = (await gameTime()) - againAt;
  await wait(600);
  state = await followerState();
  if (!again.ok || againLine !== follower.WHISTLE_LINES.comes || state.reading || (await savedText()) !== before || state.seal!.landings !== 2) s90.push(`the tune again: ${again.ok ? 'ashore' : state.seal!.mode}, said "${againLine}", reading ${state.reading}, landings ${state.seal!.landings}`);

  // ---- S91: she follows: on three other shores she is near in the sea; inland she is not drawn
  const followLines: string[] = [];
  for (const shore of item.spots) {
    const [x, z] = shore.at;
    await placeAt(x, z);
    const near = await until((now) => now.drawn && afloat.includes(now.mode) && Math.hypot(now.place.x - x, now.place.z - z) <= 150, 40);
    const gap = Math.hypot(near.seen.place.x - x, near.seen.place.z - z);
    if (!near.ok || gap < 4 || near.seen.depth < SEAL.floatDepth) s91.push(`at ${x}, ${z}: ${near.ok ? `${gap.toFixed(0)} m off in ${near.seen.depth.toFixed(2)} m of sea` : `not drawn near in 40 s (${near.seen.mode}, ${gap.toFixed(0)} m)`}`);
    followLines.push(`${x},${z}: ${gap.toFixed(0)} m off after ${near.took.toFixed(1)} s`);
  }
  const inland = (await followerState()).slate;
  await standBeside(inland);
  const parked = await until((now) => !now.drawn, 15);
  await wait(1500);
  if (!parked.ok || (await seal()).drawn) s91.push(`with the player inland she is still drawn (${parked.seen.mode})`);

  // ---- S92 (a): draw calls at the west beach, her drawn against her parked, the camera held in one place
  const BEACH_VIEW = `ctx.cameraRig.set({ pos: [-775, 2.5, 178], target: [${SEAL.home[0]}, 0, ${SEAL.home[1]}] });`;
  const draws = () => ev<number>('let most = 0; for (let i = 0; i < 20; i++) { await new Promise((done) => requestAnimationFrame(done)); most = Math.max(most, ctx.engine.stats().drawCalls); } return most;');
  const frameTime = () => ev<number>('const times = []; let last = performance.now(); for (let i = 0; i < 120; i++) { await new Promise((done) => requestAnimationFrame(done)); const now = performance.now(); times.push(now - last); last = now; } times.sort((a, b) => a - b); return times[60];');
  await ev(BEACH_VIEW);
  await wait(800);
  const drawsParked = (await seal()).drawn ? -1 : await draws();
  const frameParked = await frameTime();
  if ((await seal()).drawn) s92.push('she was drawn while the parked draw calls were counted');
  await placeAt(BEACH.x, BEACH.z, BEACH.yaw);
  await until((now) => now.drawn && afloat.includes(now.mode) && Math.hypot(now.place.x - SEAL.home[0], now.place.z - SEAL.home[1]) < 60, 40);
  await ev(BEACH_VIEW);
  await wait(800);
  const drawnNow = (await seal()).drawn;
  const drawsDrawn = await draws();
  const frameDrawn = await frameTime();
  if (!drawnNow || !(await seal()).drawn) s92.push('she was not drawn while the drawn draw calls were counted');
  await ev("ctx.cameraRig.set('follow');");
  if (drawsDrawn - drawsParked > 6) s92.push(`drawn she adds ${drawsDrawn - drawsParked} draw calls`);
  // (b) a new hunt: she is as before the answer
  await ev('game.newHunt()');
  await wait(600);
  state = await followerState();
  save = JSON.parse(await savedText()) as Save;
  if (save.made.length || save.found.length || state.seal!.landings !== 0) s92.push(`after a new hunt: made ${save.made}, found ${save.found}, landings ${state.seal!.landings}`);
  await placeAt(BEACH.x, BEACH.z, BEACH.yaw);
  const afresh = await until((now) => now.drawn && afloat.includes(now.mode), 30);
  if (!afresh.ok || Math.hypot(afresh.seen.place.x - SEAL.home[0], afresh.seen.place.z - SEAL.home[1]) > 14) s92.push(`after a new hunt she is ${afresh.seen.mode}, ${Math.hypot(afresh.seen.place.x - SEAL.home[0], afresh.seen.place.z - SEAL.home[1]).toFixed(0)} m from her own water`);
  const shy = await until((now) => landing.includes(now.mode), 4);
  if (shy.ok) s92.push('after a new hunt she lands without a tune');

  // (c) her model withheld: the game starts, the tune still gives her answer, and the page opens at the tune
  await closeLoad();
  loadName = '';
  await page.route(SEAL_FILE, (route) => route.abort());
  await loadSave(ready);
  loadName = 'her model withheld';
  lights = await sceneLights();
  pipelinesAtLoad = await pipelines();
  state = await followerState();
  if (state.seal !== null) s92.push('with her file refused there is still a seal');
  await standBeside(state.slate);
  await ev(BEACH_VIEW);
  await wait(800);
  const drawsWithout = await draws();
  await ev("ctx.cameraRig.set('follow');");
  if (drawsParked !== drawsWithout) s92.push(`parked she costs ${drawsParked} draw calls, a load without her ${drawsWithout}`);
  await atRock();
  await play(right);
  state = await followerState();
  shown = await pageSeen();
  save = JSON.parse(await savedText()) as Save;
  if (!save.made.includes('sealAnswer') || !state.reading || shown.heading !== follower.SEAL_ANSWER.heading) s92.push(`without her model the tune gave made ${save.made}, reading ${state.reading}, heading "${shown.heading}"`);
  await closePage();
  await page.unroute(SEAL_FILE);

  // (d) saves with no follower thing, at steps 0, 5 and 13, made as the keeper's check makes them: they load and play
  const context = (old: Save) => {
    const lockKind = story.STEPS[old.step]?.lock;
    return { night: 1, facing: story.SIGHT_BEARING, pick: story.DIAL[old.difficulty].answer, code: lockKind ? story.lockAnswer(old.seed, lockKind) : undefined };
  };
  const build = (old: Save, id: string): Save => {
    if (has(old).includes(id)) return old;
    if (ITEMS.some((entry) => entry.id === id)) return rules.collectItem(old, id).save;
    const recipe = RECIPES.find((entry) => entry.output === id)!;
    for (const input of recipe.inputs) old = build(old, input);
    return rules.combine(old, recipe.inputs[0], recipe.inputs[1]).save;
  };
  const oldSaves: Record<number, Save> = { 0: fresh };
  for (let old = fresh, guard = 0; guard < 100 && !rules.storyDone(old); guard++) {
    const step = rules.nextStep(old)!;
    if (step.needs) {
      old = build(old, step.needs.thing);
      if (step.needs.how === 'held') old = { ...old, equipped: step.needs.thing };
      if (step.needs.how === 'berthed') old = rules.bringRaft(old, MOORINGS.find((mooring) => mooring.id === 'skerryMooring')!.id).save;
    }
    let outcome = step.kind === 'combine' ? rules.combine(old, 'tornLeft', 'tornRight') : rules.actStep(old, step.id, context(old));
    if (step.kind === 'marks') {
      const unseen = MARKS.find((mark) => !old.marks.includes(mark.id))!;
      outcome = rules.seeMark(old, unseen.id, unseen.kind === 'far' ? { scoped: true, torch: false, night: 0 } : { scoped: false, torch: true, night: 1 });
    } else if (!outcome.ok && outcome.message === 'needLens') outcome = { ...rules.combine(old, 'ring', 'lens'), ok: false };
    else if (!outcome.ok && outcome.message === 'needKey') outcome = { ...rules.combine(old, 'keyA', 'keyB'), ok: false };
    if (outcome.save === old) throw new Error(`the rules are stuck at ${step.id}`);
    old = outcome.save;
    if (old.step === 5 || old.step === 13) oldSaves[old.step] = old;
  }
  const loadedLines: string[] = [];
  for (const step of [0, 5, 13]) {
    const old = oldSaves[step];
    if (!old) {
      s92.push(`no save could be made at step ${step}`);
      continue;
    }
    await load(`an old save at step ${step}`, old);
    state = await followerState();
    await openBag();
    const questions = await questionsSeen();
    await closeBag();
    const bag = [...has(old)].sort().join();
    const expected = thread.questionsView(old).map((entry) => `${entry.id}:${entry.answered ? 'answered' : entry.untold ? 'untold' : 'open'}`).join();
    const seenQuestions = questions.map((entry) => `${entry.id}:${entry.state}`).join();
    if (state.step !== step || [...state.bag].sort().join() !== bag || state.bag.some((id) => followerIds.includes(id)) || !state.hidden.some((entry) => entry.id === follower.WHISTLE) || !state.seal) s92.push(`an old save at step ${step} loads at step ${state.step} with ${state.bag.length} things (the rules say ${has(old).length}), the whistle hidden ${state.hidden.some((entry) => entry.id === follower.WHISTLE)}`);
    if (seenQuestions !== expected || questions.some((entry) => entry.id === 'follower')) s92.push(`an old save at step ${step} shows the questions ${seenQuestions} (the rules say ${expected})`);
    // it plays: E at the rock only looks at it
    await atRock();
    await key('KeyE');
    await wait(300);
    if ((await said()) !== follower.WHISTLE_LINES.none) s92.push(`an old save at step ${step}: E at the rock said "${await said()}"`);
    loadedLines.push(`step ${step} (${state.bag.length} things, questions ${seenQuestions})`);
  }
  // edge case 8: her answer without the whistle, made by hand: the question shows answered, she follows, nothing breaks
  await load('a hand-made save', { ...fresh, made: ['sealAnswer'] });
  await openBag();
  question = await followerSeen();
  if (question?.state !== 'answered') s92.push('a hand-made save with her answer and no whistle does not show the question answered');
  await closeBag();
  await placeAt(item.spots[0].at[0], item.spots[0].at[1]);
  const handFollow = await until((now) => now.drawn && afloat.includes(now.mode), 40);
  if (!handFollow.ok) s92.push('with a hand-made answer she does not follow');
  await closeLoad();
  loadName = '';
  const errors = pageErrors();
  if (errors.length) s92.push(`page errors: ${errors.join(' | ')}`);

  if (s88.length) for (const problem of s88) fail('S88', `${tag} ${problem}`);
  else pass('S88', `${tag} seed ${SEED}: ${upLine}; screenshots seal-upright-${difficulty}.png and seal-upright-${difficulty}-far.png`);
  if (s89.length) for (const problem of s89) fail('S89', `${tag} ${problem}`);
  else pass('S89', `${tag} the whistle's ${item.spots.length} spots are sand by the sea where the player stands (${spotLines.join('; ')}); it lies at its seeded spot ${spot.at}, E picks it up and opens "${follower.WHISTLE_PAGE.title}"; the player stands beside the rock; E opens the tune's page with 4 slots and 4 buttons, the smallest ${smallest.toFixed(0)} px at 640 x 360 (needs 44), inside the screen and under no touch button; a hole is used once and each tap sounds one note (counted while muted); with no letter, with the note only and with a wrong tune the save is unchanged and a line says why; the page shows 0, 1 and 2 lines, exactly those known`);
  if (s90.length) for (const problem of s90) fail('S90', `${tag} ${problem}`);
  else pass('S90', `${tag} with both letters the right tune adds sealAnswer; she is ashore ${landedAfter.toFixed(1)} s later (limit ${SEAL.landWithin}), ${fromRock.toFixed(1)} m from the rock (limit 8), her origin ${overGround.toFixed(2)} m from the ground (limit 0.2); her page opens by itself once, then is on the questions page with a Read button; she stays over 20 s with the player beside her and is back in the sea ${left.took.toFixed(1)} s after the player walks 45 m away; the tune again brings her ashore in ${againAfter.toFixed(1)} s, the save unchanged and no page; screenshots seal-ashore-${difficulty}.png and seal-ashore-${difficulty}-far.png`);
  if (s91.length) for (const problem of s91) fail('S91', `${tag} ${problem}`);
  else pass('S91', `${tag} after the answer, on three other shores she is drawn in sea at least ${SEAL.floatDepth} m deep between 4 and 150 m from the player within 40 s (${followLines.join('; ')}); with the player inland by the keeper's slate she is parked after ${parked.took.toFixed(1)} s`);
  if (s92.length) for (const problem of s92) fail('S92', `${tag} ${problem}`);
  else pass('S92', `${tag} the same ${lights.length} light uuids from each load to its end; pipelines before>after: ${compiled.join('; ')}; draw calls at the west beach over 20 frames: parked ${drawsParked}, her model withheld ${drawsWithout}, drawn ${drawsDrawn} (adds ${drawsDrawn - drawsParked}, limit 6); median frame time drawn ${frameDrawn.toFixed(1)} ms, parked ${frameParked.toFixed(1)} ms (reported for S93, not gated); with her model withheld the game starts, the tune adds sealAnswer and her page opens at the tune; saves with no follower thing load and play: ${loadedLines.join(', ')}; a hand-made save with her answer alone shows the question answered and she follows; after a new hunt she is back in her own water and lands for no one; no page errors`);
}

// ---- the follower's thread, second part (S101-S103): the sea cave, the seal coat and the choice, in the running game

interface CaveState extends FollowerState {
  hour: number; sailing: boolean;
  cave: { at: { x: number; y: number; z: number }; water: number; low: boolean; prompt: string };
  coat: { held: boolean; worn: boolean; given: boolean };
}
const caveState = () => ev<CaveState>('return game.state()');

async function checkCave() {
  const { freshSave } = await import('../src/game/Save');
  const follower = await import('../src/game/follower');
  const cave = await import('../src/game/cave');
  const keeper = await import('../src/game/keeper');
  const rules = await import('../src/game/rules');
  const { TOUCH_BUTTONS } = await import('../src/player/Touch');
  type Save = ReturnType<typeof freshSave>;
  const { SEAL } = follower;
  const { CAVE } = cave;
  const s102: string[] = [], s103: string[] = [];
  const SEAL_FILE = '**/assets/life/seal.glb';
  const CAVE_PROMPT = 'Go into the sea cave', OFF_PROMPT = 'Step off the raft';
  const partOfLow = (seed: number) => keeper.tideMarks(seed).indexOf(1);
  const seeds = Array.from({ length: 200 }, (_, i) => i + 1);
  const DAY_SEED = seeds.find((seed) => keeper.TIDE_PARTS[partOfLow(seed)].id === 'midday')!;
  const NIGHT_SEED = seeds.find((seed) => keeper.TIDE_PARTS[partOfLow(seed)].id === 'night')!;
  const sceneLights = () => ev<string[]>('const ids = []; ctx.engine.scene.traverse((o) => { if (o.isLight) ids.push(o.uuid); }); return ids.sort();');
  const compiled: string[] = [];
  let lights: string[] = [], pipelinesAtLoad = 0, loadName = '', compiledInPlay = 0, lightCount = 0;
  /** close a page load's account: nothing compiled and no light changed since it was ready */
  const closeLoad = async () => {
    if (!loadName) return;
    await settled();
    const after = await pipelines();
    compiledInPlay += after - pipelinesAtLoad;
    if (after !== pipelinesAtLoad) s103.push(`${loadName}: ${after - pipelinesAtLoad} pipelines compiled`);
    if ((await sceneLights()).join() !== lights.join()) s103.push(`${loadName}: the light uuids changed`);
    compiled.push(`${loadName} ${pipelinesAtLoad}>${after}`);
    loadName = '';
  };
  const load = async (name: string, save: unknown) => {
    await closeLoad();
    await loadSave(save);
    loadName = name;
    lights = await sceneLights();
    lightCount = lights.length;
    pipelinesAtLoad = await pipelines();
  };
  const setHour = async (hour: number) => {
    await ev(`api.setTime(${hour}, true)`);
    await wait(500);
  };
  /** the raft, with the player aboard, `along` metres out from the mouth and looking at it */
  const ride = async (along: number) => {
    const [x, z] = cave.cavePoint(0, along);
    const bearing = Math.atan2(CAVE.at[0] - x, -(CAVE.at[1] - z));
    const at = await ev<[number, number]>(`const at = window.__voyage.put(${x}, ${z}, ${bearing}); ctx.cameraRig.snapBehind(${bearing}); return at;`);
    await wait(500);
    return Math.hypot(at[0] - CAVE.at[0], at[1] - CAVE.at[1]);
  };
  const ashore = async () => {
    await ev('game.sailing = false;');
  };
  const lockSeen = () => page.evaluate(() => {
    const node = document.querySelector<HTMLElement>('#hunt .page');
    const on = !!document.querySelector('#hunt .book.on');
    return {
      kind: on ? node?.dataset.lock ?? '' : '', sub: node?.querySelector('.sub')?.textContent ?? '',
      buttons: on ? [...(node?.querySelectorAll<HTMLButtonElement>('.choices button') ?? [])].map((button) => {
        const box = button.getBoundingClientRect();
        return { text: button.textContent ?? '', left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      }) : [],
    };
  });
  /** the two buttons of a choice page at 640 x 360: their words, the smaller side of the smaller one, and what is wrong with them */
  const smallScreen = async (words: string[], into: string[], name: string) => {
    await page.setViewportSize({ width: 640, height: 360 });
    await wait(400);
    const lock = await lockSeen();
    await page.screenshot({ path: `${out}/${name}-640x360.png` });
    const touch = TOUCH_BUTTONS.map((button) => ({ label: button.label, left: 640 - button.right - button.size / 2, right: 640 - button.right + button.size / 2, top: 360 - button.bottom - button.size / 2, bottom: 360 - button.bottom + button.size / 2 }));
    let smallest = Infinity;
    if (lock.kind !== 'choice' || lock.buttons.map((button) => button.text).join('|') !== words.join('|')) into.push(`${name}: the page is "${lock.kind}" with buttons ${lock.buttons.map((button) => button.text).join(' / ') || 'none'}`);
    for (const box of lock.buttons) {
      smallest = Math.min(smallest, box.right - box.left, box.bottom - box.top);
      if (box.left < 0 || box.top < 0 || box.right > 640 || box.bottom > 360) into.push(`${name}: "${box.text}" lies outside 640 x 360 (${box.left.toFixed(0)}, ${box.top.toFixed(0)} to ${box.right.toFixed(0)}, ${box.bottom.toFixed(0)})`);
      for (const button of touch) if (box.left < button.right && box.right > button.left && box.top < button.bottom && box.bottom > button.top) into.push(`${name}: "${box.text}" lies under the ${button.label} touch button`);
    }
    if (!(smallest >= 44)) into.push(`${name}: the smaller button is ${smallest.toFixed(0)} px on its short side`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await wait(300);
    return smallest;
  };
  const pick = async (choice: number) => {
    await page.click(`#hunt .page .choices button[data-lock="${choice}"]`);
    await wait(500);
  };
  const seal = async () => (await caveState()).seal!;
  /** watch her, the game stepped half a second at a time, until `done` or for `seconds` of game time */
  const watch = async (done: (seen: SealSeen) => boolean, seconds: number, each?: (seen: SealSeen) => void) => {
    for (let took = 0; ; took += 0.5) {
      const seen = await seal();
      each?.(seen);
      if (done(seen) || took >= seconds) return { seen, took, ok: done(seen) };
      await stepGame(15);
    }
  };
  const landing: string[] = follower.LANDING_MODES;
  const atRock = async () => {
    await standBeside((await caveState()).whistle.rock, 1.6);
    await wait(300);
  };
  /** E at the rock, then the notes if the tune's page opens */
  const play = async (notes: number[]) => {
    await key('KeyE');
    await wait(200);
    for (const note of notes) {
      await page.click(`#hunt .page .choices button[data-lock="${note}"]`);
      await wait(150);
    }
    await wait(350);
  };
  /** metres a second swum over three seconds of game time, out to sea from the west beach */
  const swimSpeed = async () => {
    const deep = await ev<[number, number]>(`for (let x = ${SEAL.home[0]}; x > -990; x -= 5) if (ctx.hf.height(x, ${SEAL.home[1]}) < -4 && ctx.hf.height(x - 30, ${SEAL.home[1]}) < -4) return [x, ${SEAL.home[1]}]; return [0, 0];`);
    if (!deep[0]) s102.push('no deep water west of her home to swim in');
    await ashore();
    await placeAt(deep[0], deep[1], -Math.PI / 2);
    await stepGame(30);
    await ev(`api.act('run', 30, ${-Math.PI / 2})`);
    await stepGame(45);
    const from = await player(), t0 = await gameTime();
    await stepGame(90);
    const to = await player(), t1 = await gameTime();
    await ev("api.act('idle', 0.1)");
    await stepGame(3);
    if (from.state !== 'swim' || to.state !== 'swim') s102.push(`the swim was measured ${from.state} to ${to.state}`);
    return Math.hypot(to.pos[0] - from.pos[0], to.pos[2] - from.pos[2]) / (t1 - t0);
  };

  // ---- S101: the cave, on a seed with low water by day and one with low water at night
  let baseSwim = 0;
  for (const SEED of [DAY_SEED, NIGHT_SEED]) {
    const problems: string[] = [];
    const marks = keeper.tideMarks(SEED), low = marks.indexOf(1), high = marks.indexOf(4);
    const lowPart = keeper.TIDE_PARTS[low], highHour = keeper.TIDE_PARTS[high].wait;
    const fresh: Save = { ...freshSave(), seed: SEED, difficulty: 'easy', finder: false };
    await load(`seed ${SEED}, no note`, fresh);
    // the plain swim, measured before anyone has ridden the raft in this load
    if (SEED === DAY_SEED) baseSwim = await swimSpeed();
    // on foot and swimming at the mouth: no cave prompt
    const afoot: string[] = [];
    for (const along of [0.3, 6]) {
      const [x, z] = cave.cavePoint(0, along);
      const stood = await placeAt(x, z, 0);
      await wait(300);
      const prompt = await promptText();
      afoot.push(stood.state);
      if (prompt.includes('cave')) problems.push(`${stood.state} ${along} m from the mouth the prompt is "${prompt}"`);
    }
    if (!afoot.includes('swim') || afoot.every((state) => state === 'swim')) problems.push(`at the mouth the player was ${afoot.join(' and ')}, not once on foot and once swimming`);
    // nobody walks into the cave: from the mouth and from the cliff foot on either side, three seconds of running at
    // the middle of the dark inside never put the player within its walls
    let deepest = Infinity;
    if (SEED === DAY_SEED) {
      const inside = cave.CAVE_BLOCKS.find((block) => block.part === 'inside')!;
      const [tx, tz] = cave.cavePoint(inside.across, inside.along);
      const sine = Math.sin(CAVE.out), cosine = Math.cos(CAVE.out);
      for (const [across, along] of [[0, 0.3], [-5.5, -1.9], [5.5, -1.9], [-3.3, -3], [3.3, -3], [inside.across, inside.along]]) {
        const [x, z] = cave.cavePoint(across, along);
        await placeAt(x, z, Math.atan2(tx - x, -(tz - z)));
        await ev(`api.act('run', 3, ${Math.atan2(tx - x, -(tz - z))})`);
        for (let i = 0; i < 9; i++) {
          await stepGame(10);
          const p = await player();
          const dx = p.pos[0] - CAVE.at[0], dz = p.pos[2] - CAVE.at[1];
          const pAcross = dx * cosine - dz * sine - inside.across, pAlong = dx * sine + dz * cosine - inside.along;
          // how far outside the block's footprint the player's middle is (negative: within it), below its top
          const outside = Math.max(Math.abs(pAcross) - inside.width / 2, Math.abs(pAlong) - inside.depth / 2);
          if (p.pos[1] < inside.top) deepest = Math.min(deepest, outside);
        }
        await ev("api.act('idle', 0.1)");
        await stepGame(3);
      }
      // (the ground behind the arch stands as high as the block's top, so a walker there brushes its back edge)
      if (!(deepest >= -0.1)) problems.push(`a walker got ${(-deepest).toFixed(2)} m inside the cave's dark block`);
    }
    // riding: within reach the prompt is the cave's; 20 m off it is the raft's own
    const nearBy = await ride(7);
    const nearPrompt = await promptText();
    if (nearBy > CAVE.reach || nearPrompt !== CAVE_PROMPT) problems.push(`riding ${nearBy.toFixed(1)} m from the mouth the prompt is "${nearPrompt}"`);
    // the water in the mouth over the four parts of the day
    const heights: number[] = [];
    for (let part = 0; part < keeper.TIDE_PARTS.length; part++) {
      await setHour(keeper.TIDE_PARTS[part].wait);
      const seen = await caveState();
      heights.push(seen.cave.water);
      if (seen.cave.low !== (part === low)) problems.push(`in the ${keeper.TIDE_PARTS[part].id} the game says low water ${seen.cave.low}`);
      if (part === low || part === high) await page.screenshot({ path: `${out}/cave-seed${SEED}-mark${marks[part]}-${keeper.TIDE_PARTS[part].id}.png` });
    }
    if (new Set(heights.map((height) => height.toFixed(2))).size !== 4 || heights.indexOf(Math.min(...heights)) !== low) problems.push(`the water stands at ${heights.map((height) => height.toFixed(2)).join(', ')} m, not four heights with the lowest at low water`);
    // high water without the note: the line, and nothing kept
    await setHour(highHour);
    let before = await savedText();
    await key('KeyE');
    await wait(300);
    let line = await said();
    let state = await caveState();
    if (line !== `${cave.CAVE_LINES.full} ${cave.CAVE_LINES.post}` || state.locking || state.reading || (await savedText()) !== before) problems.push(`at high water without the note the action said "${line}" (page open ${state.locking || state.reading})`);
    const farBy = await ride(20);
    const farPrompt = await promptText();
    if (farBy < 19 || farPrompt !== OFF_PROMPT) problems.push(`riding ${farBy.toFixed(1)} m from the mouth the prompt is "${farPrompt}"`);

    // with the keeper's note: the wait page, the wait, the coat
    await load(`seed ${SEED}, the note`, { ...fresh, made: ['keeperNote'] });
    await ride(7);
    await setHour(highHour);
    before = await savedText();
    await key('KeyE');
    await wait(300);
    const smallest = await smallScreen(cave.WAIT_CHOICES, problems, `cave-wait-seed${SEED}`);
    await pick(0);
    state = await caveState();
    line = await said();
    if (!state.cave.low || keeper.TIDE_PARTS.findIndex((part) => part.wait === state.hour) !== low || (await savedText()) !== before) problems.push(`"${cave.WAIT_CHOICES[0]}" left the clock at ${state.hour} (low water ${state.cave.low}), said "${line}"`);
    await page.screenshot({ path: `${out}/cave-seed${SEED}-after-the-wait.png` });
    await key('KeyE');
    await wait(400);
    state = await caveState();
    const shown = await pageSeen();
    const save = JSON.parse(await savedText()) as Save;
    if (!state.reading || shown.heading !== cave.COAT_PAGE.heading || shown.text !== cave.COAT_PAGE.text || save.made.filter((id) => id === 'sealCoat').length !== 1 || !state.coat.held) problems.push(`at low water the action gave made ${save.made}, reading ${state.reading}, heading "${shown.heading}"`);
    if (SEED === DAY_SEED) await page.screenshot({ path: `${out}/cave-coat-page.png` });
    await closePage();
    await openBag();
    const question = (await questionsSeen()).find((entry) => entry.id === 'coat');
    if (question?.state !== 'answered') problems.push(`the coat question shows ${question?.state ?? 'nothing'}`);
    await closeBag();
    // again at low water: nothing more to find
    before = await savedText();
    await key('KeyE');
    await wait(300);
    line = await said();
    if (line !== cave.CAVE_LINES.empty || (await savedText()) !== before) problems.push(`a second visit said "${line}"`);

    if (problems.length) for (const problem of problems) fail('S101', `(seed ${SEED}) ${problem}`);
    else pass('S101', `(seed ${SEED}, low water at ${lowPart.id}) on foot and swimming at the mouth (${afoot.join(', ')}) there is no cave prompt; riding ${nearBy.toFixed(1)} m off (reach ${CAVE.reach} m) the prompt is "${nearPrompt}" and ${farBy.toFixed(1)} m off (20 m) it is "${farPrompt}"; at high water without the note the action says the line and keeps the save; with the note the page has 2 buttons, the smaller ${smallest.toFixed(0)} px on its short side (at least 44) inside 640 x 360, and "${cave.WAIT_CHOICES[0]}" moves the clock to ${lowPart.id} with the save unchanged; the water in the mouth stands at 4 heights (${heights.map((height, part) => `${keeper.TIDE_PARTS[part].id} ${height.toFixed(2)}`).join(', ')} m), lowest at low water; at low water the action gives the coat once and opens its page; the coat question shows answered${Number.isFinite(deepest) ? `; run at from the mouth, both sides, behind both pillars and its own middle, a walker's middle is never more than ${Math.max(0, -deepest).toFixed(2)} m within the dark block's edge (allowed 0.10)` : ''}`);
  }

  // ---- S102: the choice
  const SEED = DAY_SEED;
  const right = follower.tune(SEED);
  const fresh: Save = { ...freshSave(), seed: SEED, difficulty: 'easy', finder: false };
  const withWhistle = rules.collectItem(fresh, follower.WHISTLE).save;
  const answered: Save = { ...withWhistle, made: ['confession', 'keeperNote', ...follower.ROCK.gives] };
  const withCoat: Save = { ...answered, made: [...answered.made, ...CAVE.gives] };
  await load('the coat in the bag', withCoat);
  const beforeChoosing = (await swimSpeed()) / baseSwim;
  await atRock();
  await play(right);
  let landed = await watch((now) => now.mode === 'ashore', SEAL.landWithin);
  await wait(500);
  let state = await caveState();
  if (!landed.ok || !state.locking) s102.push(`the tune with the coat: she is ${landed.seen.mode} after ${landed.took.toFixed(0)} s, a page open ${state.locking}`);
  const lock = await lockSeen();
  if (lock.sub !== cave.CHOICE_LINES.ask) s102.push(`the choice page asks "${lock.sub}"`);
  await page.screenshot({ path: `${out}/cave-choice.png` });
  const smallest = await smallScreen(cave.COAT_CHOICES, s102, 'cave-choice');
  let before = await savedText();
  await pick(1);
  let line = await said();
  state = await caveState();
  let save = JSON.parse(await savedText()) as Save;
  if (line !== cave.CHOICE_LINES.keep || state.locking || !state.coat.worn || save.made.length !== withCoat.made.length + 1 || !save.made.includes('coatKept')) s102.push(`"${cave.COAT_CHOICES[1]}" said "${line}", worn ${state.coat.worn}, made ${save.made}`);
  const afterKeeping = (await swimSpeed()) / baseSwim;
  if (!(beforeChoosing > 0.97 && beforeChoosing < 1.03)) s102.push(`before choosing the swim is ${beforeChoosing.toFixed(2)} times the plain swim`);
  if (!(afterKeeping >= 1.5 && afterKeeping <= 1.7)) s102.push(`wearing the coat the swim is ${afterKeeping.toFixed(2)} times the plain swim`);
  // she has left; called again, she is asked about again
  const left = await watch((now) => !landing.includes(now.mode), 60);
  if (!left.ok) s102.push(`with the player out at sea she is still ${left.seen.mode} after 60 s`);
  await atRock();
  await play(right);
  landed = await watch((now) => now.mode === 'ashore', SEAL.landWithin);
  await wait(500);
  state = await caveState();
  if (!landed.ok || !state.locking || (await lockSeen()).kind !== 'choice') s102.push(`called again she is ${landed.seen.mode} and the choice page is ${state.locking ? 'open' : 'not open'}`);
  before = await savedText();
  await pick(0);
  state = await caveState();
  const last = await pageSeen();
  save = JSON.parse(await savedText()) as Save;
  if (!state.reading || last.heading !== cave.LAST_PAGE.heading || last.text !== cave.LAST_PAGE.text || !state.coat.given || state.coat.held || !save.made.includes('coatGiven')) s102.push(`"${cave.COAT_CHOICES[0]}" opened "${last.heading}", given ${state.coat.given}, made ${save.made}`);
  await page.screenshot({ path: `${out}/cave-last-page.png` });
  await closePage();
  const toSea = await watch((now) => !['walkUp', 'ashore', 'walkDown'].includes(now.mode) && now.depth > 0, 30);
  await page.screenshot({ path: `${out}/cave-going-home.png` });
  const toGone = await watch((now) => !now.drawn, 60);
  if (!toSea.ok) s102.push(`30 s after the gift she is ${toSea.seen.mode} in ${toSea.seen.depth.toFixed(2)} m of sea`);
  if (!toGone.ok) s102.push(`${(toSea.took + 60).toFixed(0)} s after the gift she is still drawn (${toGone.seen.mode})`);
  const afterGiving = (await swimSpeed()) / baseSwim;
  if (!(afterGiving > 0.97 && afterGiving < 1.03)) s102.push(`after giving the swim is ${afterGiving.toFixed(2)} times the plain swim`);
  await atRock();
  before = await savedText();
  const landingsBefore = (await seal()).landings;
  await play(right);
  line = await said();
  let landedAfter = false;
  const quiet = await watch(() => false, 60, (now) => { landedAfter ||= landing.includes(now.mode); });
  if (line !== follower.WHISTLE_LINES.home || (await savedText()) !== before || landedAfter || quiet.seen.landings !== landingsBefore) s102.push(`the tune after the gift said "${line}"; landings ${quiet.seen.landings - landingsBefore}, a landing begun ${landedAfter}`);
  if (s102.length) for (const problem of s102) fail('S102', problem);
  else pass('S102', `(seed ${SEED}) with the coat the tune brings her ashore and the choice page opens: 2 buttons, the smaller ${smallest.toFixed(0)} px on its short side (at least 44), inside 640 x 360 and clear of the touch buttons; plain swim ${baseSwim.toFixed(2)} m/s; before choosing ${beforeChoosing.toFixed(2)} times that (1); after "${cave.COAT_CHOICES[1]}" ${afterKeeping.toFixed(2)} times (1.5 to 1.7); called again the choice opens again; "${cave.COAT_CHOICES[0]}" opens the last page, she is in the sea ${toSea.took.toFixed(1)} s later (at most 30) and not drawn ${(toSea.took + toGone.took).toFixed(1)} s after the gift (at most 60 more); after giving the swim is ${afterGiving.toFixed(2)} times (1); the tune again says the gone-home line and ${quiet.seen.landings - landingsBefore} landings follow in 60 s`);

  // ---- S103: her afterwards, the mouth kept clear, no model, a new hunt, the cost
  // by day a seal is seen in her home water from the west beach; at night none
  await setHour(12.5);
  await placeAt(-764, 178, -Math.PI / 2);
  const homeGap = (seen: SealSeen) => Math.hypot(seen.place.x - SEAL.home[0], seen.place.z - SEAL.home[1]);
  const byDay = await watch((now) => now.drawn && homeGap(now) <= SEAL.homeWater, 60);
  if (!byDay.ok) s103.push(`by day after the gift no seal is drawn within ${SEAL.homeWater} m of her home in 60 s (${byDay.seen.mode}, ${homeGap(byDay.seen).toFixed(0)} m)`);
  await page.screenshot({ path: `${out}/cave-home-by-day.png` });
  await setHour(22);
  const dived = await watch((now) => !now.drawn, 30);
  let drawnAtNight = 0;
  await watch(() => false, 60, (now) => { if (now.drawn) drawnAtNight++; });
  if (!dived.ok || drawnAtNight) s103.push(`at night after the gift she is drawn (${dived.ok ? `${drawnAtNight} of 120 looks` : `still up after 30 s`})`);
  // a new hunt after the gift: everything as at the start
  await setHour(12.5);
  await openBag();
  await page.click('#hunt [data-action="newHunt"]');
  await page.click('#hunt [data-action="newHunt"]');
  await wait(600);
  await closeBag();
  save = JSON.parse(await savedText()) as Save;
  state = await caveState();
  const factor = await ev<number>('return game.d.player.swimFactor');
  const newHigh = keeper.TIDE_PARTS[keeper.tideMarks(save.seed).indexOf(4)].wait;
  await ride(7);
  await setHour(newHigh);
  before = await savedText();
  await key('KeyE');
  await wait(300);
  line = await said();
  if (save.made.some((id) => cave.isCaveThing(id) || cave.isCoatMarker(id)) || state.coat.held || state.coat.worn || state.coat.given || factor !== 1 || line !== `${cave.CAVE_LINES.full} ${cave.CAVE_LINES.post}` || (await savedText()) !== before) s103.push(`after a new hunt: made ${save.made}, coat ${JSON.stringify(state.coat)}, swim factor ${factor}, the cave said "${line}"`);
  await ashore();
  // after her answer, a rider at the mouth for 60 s: she keeps clear of it
  await load('her answer, riding at the mouth', answered);
  await ride(7);
  let least = Infinity, looks = 0;
  await watch(() => false, 60, (now) => {
    if (!now.drawn) return;
    looks++;
    least = Math.min(least, Math.hypot(now.place.x - CAVE.at[0], now.place.z - CAVE.at[1]));
  });
  await page.screenshot({ path: `${out}/cave-rider-and-seal.png` });
  if (!looks) s103.push('with the rider at the mouth she was never drawn in 60 s, so nothing was measured');
  if (least < 12) s103.push(`with the rider at the mouth she came ${least.toFixed(1)} m from it`);
  await ashore();
  // her model withheld: the first right tune reads her answer, the next asks about the coat
  await closeLoad();
  await page.route(SEAL_FILE, (route) => route.abort());
  await loadSave({ ...withWhistle, made: ['confession', 'keeperNote', ...CAVE.gives] });
  loadName = 'her model withheld';
  lights = await sceneLights();
  pipelinesAtLoad = await pipelines();
  state = await caveState();
  if (state.seal !== null) s103.push('with her file refused there is still a seal');
  await atRock();
  await play(right);
  state = await caveState();
  const first = await pageSeen();
  if (!state.reading || first.heading !== follower.SEAL_ANSWER.heading) s103.push(`without her model the first tune opened "${first.heading}" (reading ${state.reading})`);
  await closePage();
  await play(right);
  const second = await lockSeen();
  if (second.kind !== 'choice' || second.buttons.map((button) => button.text).join('|') !== cave.COAT_CHOICES.join('|')) s103.push(`without her model the next tune opened "${second.kind}" with ${second.buttons.map((button) => button.text).join(' / ') || 'no buttons'}`);
  await pick(0);
  state = await caveState();
  if (!state.reading || !state.coat.given) s103.push(`without her model "${cave.COAT_CHOICES[0]}" left reading ${state.reading}, given ${state.coat.given}`);
  await closePage();
  await closeLoad();
  await page.unroute(SEAL_FILE);
  const errors = pageErrors();
  if (errors.length) s103.push(`page errors: ${errors.join(' | ')}`);
  if (s103.length) for (const problem of s103) fail('S103', problem);
  else pass('S103', `after the gift, by day a seal is drawn ${homeGap(byDay.seen).toFixed(0)} m from her home (at most ${SEAL.homeWater}) ${byDay.took.toFixed(1)} s after the player stands on the west beach (at most 60); at night she is under ${dived.took.toFixed(1)} s after dark and drawn in 0 of 120 looks over the next 60 s; a new hunt after the gift leaves no coat, swim factor ${factor} and the cave shut at high water as at the start; with the rider at the mouth for 60 s after her answer she is drawn in ${looks} of 121 looks and never nearer than ${Number.isFinite(least) ? least.toFixed(1) : 'any'} m to it (at least 12); with her model withheld the first right tune opens her answer page and the next opens the choice at the rock; pipelines compiled after load ${compiledInPlay} (${compiled.join('; ')}); the same ${lightCount} light uuids from each load to its end; page errors ${errors.length}`);
}


try {
  if (a.get('only', '') === 'raft') {
    await boot('tod=noon');
    await raftAndTools();
    writeFileSync(`${out}/measurements-raft.json`, JSON.stringify(measurements, null, 2));
  } else if (a.get('only', '') === 'pulse') {
    await boot('tod=noon');
    await checkPulse('hard');
    await checkPulse('easy');
    await checkLights();
  } else if (a.get('only', '') === 'spine') {
    await boot('tod=noon');
    // (--difficulty easy or hard plays one of the two)
    for (const difficulty of a.has('difficulty') ? [a.get('difficulty', 'easy') as 'easy' | 'hard'] : (['easy', 'hard'] as const)) await playStory(difficulty, true);
    await checkSpine();
    reportSpine();
    const errors = pageErrors();
    if (errors.length) fail('walk', `page errors in the spine section: ${errors.join(' | ')}`);
  } else if (a.get('only', '') === 'torch') {
    await boot('tod=noon');
    const save = await voyageSave();
    await loadSave({ ...save, made: [...new Set([...save.made, 'torch', 'spyglass'])] });
    await checkTorch(async (_name, action) => { await action(); }, {});
  } else if (a.has('record-motion') || a.get('only', '') === 'motion') {
    await checkMotion();
  } else if (a.get('only', '') === 'thread') {
    // (--difficulty easy or hard walks one of the two)
    await boot('tod=noon');
    for (const difficulty of a.has('difficulty') ? [a.get('difficulty', 'easy') as 'easy' | 'hard'] : (['easy', 'hard'] as const)) await checkThread(difficulty);
  } else if (a.get('only', '') === 'keeper') {
    // (--difficulty easy or hard walks one of the two)
    await boot('tod=noon');
    for (const difficulty of a.has('difficulty') ? [a.get('difficulty', 'easy') as 'easy' | 'hard'] : (['easy', 'hard'] as const)) await checkKeeper(difficulty);
  } else if (a.get('only', '') === 'cave') {
    await boot('tod=noon');
    await checkCave();
  } else if (a.get('only', '') === 'follower') {
    // (--difficulty easy or hard walks one of the two)
    await boot('tod=noon');
    for (const difficulty of a.has('difficulty') ? [a.get('difficulty', 'easy') as 'easy' | 'hard'] : (['easy', 'hard'] as const)) await checkFollower(difficulty);
  } else if (a.get('only', '') === 'spots') {
    // every hide spot and landmark stood on, without playing the story
    await boot('tod=noon');
    await checkSpots(await game());
  } else if (a.has('smoke')) {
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
    await checkMotion();
    await raftAndTools();
    await checkPulse('hard');
    await checkPulse('easy');
    await checkLights();
    await checkSpine();
    reportSpine();
    await checkThread('easy');
    await checkThread('hard');
    await checkKeeper('easy');
    await checkKeeper('hard');
    await checkFollower('easy');
    await checkFollower('hard');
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
  if (process.env.WALK_TRACE) console.log((e as Error).message);
  for (const line of L.console.slice(-10)) console.log(line);
} finally {
  await L.browser.close();
  server.stop();
}
process.exit(failed ? 1 : 0);
