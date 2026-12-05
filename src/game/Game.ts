/**
 * The hunt and the story. The items of items.ts are hidden round the island, each bobbing over a glowing ring until
 * the player walks up and picks it up (E, or the Grab button on touch). Found things go in the bag (J / Bag), where
 * a tap puts a weapon in the hero's right hand and two things can be put together. A soft beep gets faster as an
 * unfound item gets nearer. Under the hunt runs the keeper's log (story.ts): one step at a time, at the landmarks of
 * Landmarks.ts, with the same key. What may happen is decided in rules.ts; this file draws it. Progress is saved.
 *
 * Nothing here can be failed: no health, no timer, nothing lost.
 */
import * as THREE from 'three/webgpu';
import { loadGLTF } from '../core/Assets';
import type { Heightfield } from '../world/Heightfield';
import type { Colliders } from '../world/Colliders';
import type { Player } from '../player/Player';
import type { Input } from '../player/Input';
import type { AudioSystem } from '../audio/Audio';
import type { TimeOfDay } from '../sky/TimeOfDay';
import type { Sky } from '../sky/Sky';
import type { Lighthouse } from '../world/Lighthouse';
import { ITEMS, MADE, HIDDEN_WEAPONS, has, holdable, kindOf, pickSpots, thing, type ItemDef, type HideSpot, type Thing } from './items';
import { buildPlaceholder } from './placeholders';
import { Journal, type JournalEntry } from './Journal';
import { Compass } from './Compass';
import { Landmarks } from './Landmarks';
import { freshSave, loadSave, storeSave, type Difficulty, type SaveData } from './Save';
import { actStep, collectItem, combine, helperPlace, nextStep, storyDone } from './rules';
import {
  DIAL, KEY_HALVES, MESSAGES, NOTE, PLACES, REST_UNTIL, RESTS, SKERRY_BEARING, STEPS, bearingToBeamAngle, entryText, pictureClue,
  pointBearing, type PlaceId, type StoryStep,
} from './story';

/** how close (m) the player must be to pick an item up, and how far away the beeps start */
const REACH = 2.6;
const HEAR = 160;
/** hidden items are drawn bigger than life so they read from across a beach */
const SHOW_SCALE = 2.4;
/** brightness of the ring and light shaft (the scene is exposed for a sunlit beach, so 1 would look grey) */
const BEACON = 5;
/** height (m) of the light shaft: taller than the jungle canopy, so it shows from a hill or across the bay */
const SHAFT = 45;
/** a landmark can be used only from about its own level: not from the lighthouse stair under the watch-room floor */
const LEVEL = 1.2;
/** where the story's things wait, out of sight, until their step comes (they stay drawn, so their shaders are ready) */
const PARKED = -200;
/** the story steps whose thing is picked up off the ground or the water, and the stand-in each shows */
const STORY_PICKUPS: Record<string, string> = { bottle: 'bottle', tornLeft: 'tornLeft', tin: 'tin', lens: 'lens' };
/** how many steps are done when the lamp has been set and the captain's shelter not yet opened */
const BEAM_HELD_AT = STEPS.findIndex((step) => step.kind === 'dial') + 1;
/** seconds the beam rests on a wrong setting before it turns again */
const WRONG_SETTING_HOLD = 12;

export interface GameDeps {
  scene: THREE.Scene;
  camera: THREE.Camera;
  hf: Heightfield;
  colliders: Colliders;
  player: Player;
  input: Input;
  audio: AudioSystem;
  tod: TimeOfDay;
  sky: Sky;
  lighthouse: Lighthouse;
  /** false while the HUD is hidden (hud=0, or the harness): the game's overlays hide with it */
  hudVisible: () => boolean;
}

interface Pickup {
  def: ItemDef;
  spot: HideSpot;
  group: THREE.Group;
  item: THREE.Group;
  ring: THREE.Mesh;
  phase: number;
}

/** what the grab key would do right now */
type Target =
  | { kind: 'item'; pickup: Pickup; prompt: string; distance: number }
  | { kind: 'step'; step: StoryStep; prompt: string; distance: number }
  | { kind: 'rest'; prompt: string; distance: number };

export class Game {
  private save: SaveData;
  private pickups: Pickup[] = [];
  private world = new THREE.Group();
  /** the story's own things: outside `world`, which every new hunt empties */
  private story = new THREE.Group();
  private landmarks: Landmarks;
  private compass = new Compass();
  /** where each story step happens */
  private stepPoints = new Map<PlaceId, THREE.Vector3>();
  /** models of things that are made, not found: drawn in the hand, too small to see, for a few frames as they arrive, so holding one later compiles nothing */
  private warming: { group: THREE.Group; frames: number }[] = [];
  /** the things lying at the pickup steps, by step id; all but the waiting one are parked */
  private storyThings = new Map<string, THREE.Group>();
  /** the ring and shaft that mark the waiting step */
  private beacon = new THREE.Group();
  private beaconShaft: THREE.Mesh;
  private wrongSetting = { angle: 0, seconds: 0 };
  private hand: THREE.Group | null = null;
  private held: THREE.Group | null = null;
  private journal: Journal;
  private beepIn = 0;
  private fwd = new THREE.Vector3();
  private ringMat: THREE.MeshBasicNodeMaterial;
  private shaftMat: THREE.MeshBasicNodeMaterial;

  constructor(private d: GameDeps) {
    this.world.name = 'hunt';
    d.scene.add(this.world);
    const glow = (opacity: number) => {
      const m = new THREE.MeshBasicNodeMaterial();
      m.color.setRGB(1.0 * BEACON, 0.78 * BEACON, 0.3 * BEACON);
      m.transparent = true;
      m.opacity = opacity;
      m.depthWrite = false;
      m.side = THREE.DoubleSide;
      m.blending = THREE.AdditiveBlending;
      return m;
    };
    this.ringMat = glow(0.55);
    this.shaftMat = glow(0.07);
    this.journal = new Journal({
      equip: (id) => this.equip(id),
      setFinder: (on) => {
        this.save.finder = on;
        this.changed();
      },
      newHunt: () => this.newHunt(),
      closed: () => undefined,
      combine: (a, b) => this.join(a, b),
      setDifficulty: (difficulty) => this.setDifficulty(difficulty),
    });
    this.save = loadSave();
    // an item that no longer exists (the list was edited) is simply forgotten; made and used things are left alone
    this.save.found = this.save.found.filter((id) => ITEMS.some((i) => i.id === id));
    this.save.step = Math.min(this.save.step, STEPS.length);
    this.landmarks = new Landmarks(d.hf, d.colliders, d.lighthouse);
    this.story.name = 'story';
    this.story.add(this.landmarks.group);
    d.scene.add(this.story);
    this.beaconShaft = this.buildStory();

    this.attachHand();
    for (const def of MADE) {
      if (!def.model || !this.hand) continue;
      const entry = { group: new THREE.Group(), frames: -1 };
      entry.group = this.visual(def, () => (entry.frames = 0));
      entry.group.scale.setScalar(1e-3);
      this.hand.add(entry.group);
      this.warming.push(entry);
    }
    this.hide();
    this.equip(this.save.equipped, false);
    this.changed(false);
  }

  /** per frame. `playing` is false in photo mode: the hunt pauses and hides everything it draws on screen */
  update(dt: number, t: number, playing: boolean) {
    const { input, player, camera } = this.d;
    const shown = playing && this.d.hudVisible();
    this.journal.show(shown);
    this.compass.show(shown);
    this.journal.update(dt);
    this.warm();
    if (shown && input.hit('KeyJ')) this.journal.toggle();
    camera.getWorldDirection(this.fwd);
    const facing = (Math.atan2(this.fwd.x, -this.fwd.z) * 180) / Math.PI;
    this.compass.set(facing, this.save.difficulty === 'hard');
    this.holdBeam(dt);

    let near: Pickup | null = null;
    let nearD = Infinity;
    for (const p of this.pickups) {
      p.item.rotation.y = t * 1.4 + p.phase;
      p.item.position.y = Math.sin(t * 2 + p.phase) * 0.12;
      const pulse = 1 + Math.sin(t * 3 + p.phase) * 0.12;
      p.ring.scale.set(pulse, pulse, 1);
      const dist = this.reach(p.group.position);
      if (dist < nearD) {
        nearD = dist;
        near = p;
      }
    }
    const step = nextStep(this.save);
    const stepAt = step?.place ? this.stepPoints.get(step.place) : undefined;
    const lying = step ? this.storyThings.get(step.id) : undefined;
    if (lying && stepAt) {
      lying.rotation.y = t * 1.4;
      lying.position.y = stepAt.y + this.lift(step!.id) + Math.sin(t * 2) * 0.12;
    }

    const active = shown && !this.journal.open;
    const target = active ? this.target(near, nearD, step, stepAt) : null;
    this.journal.setPrompt(target ? target.prompt : null, this.touch());
    // the helper arrow: on Easy it leads to the story's next place; otherwise to the nearest hidden item
    const lead = active && this.save.finder ? (helperPlace(this.save) && stepAt ? stepAt : near?.group.position) : undefined;
    if (lead) {
      const dx = lead.x - player.pos.x, dz = lead.z - player.pos.z;
      const fx = this.fwd.x, fz = this.fwd.z;
      this.journal.setHelper(Math.atan2(dx * -fz + dz * fx, dx * fx + dz * fz), Math.hypot(dx, dz));
    } else this.journal.setHelper(null, 0);
    if (target && input.hit('KeyE')) this.use(target, facing);
    else if (active && this.save.finder && near) this.finder(dt, nearD);
  }

  /** distance for reaching: height counts for less (an item bobbing a metre up is still within reach) */
  private reach(at: THREE.Vector3) {
    const p = this.d.player.pos;
    return Math.hypot(at.x - p.x, at.z - p.z, (at.y - p.y) * 0.5);
  }

  /** the nearest thing in reach: a hidden item, the waiting story step, or a bench */
  private target(near: Pickup | null, nearD: number, step: StoryStep | null, stepAt: THREE.Vector3 | undefined): Target | null {
    const p = this.d.player.pos;
    let best: Target | null = near && nearD < REACH ? { kind: 'item', pickup: near, prompt: `Pick up the ${near.def.name}`, distance: nearD } : null;
    const closer = (distance: number) => distance < REACH && (!best || distance < best.distance);
    if (step && stepAt) {
      const lying = STORY_PICKUPS[step.id] !== undefined;
      const distance = this.reach(stepAt);
      if (closer(distance) && (lying || Math.abs(p.y - stepAt.y) <= LEVEL)) best = { kind: 'step', step, prompt: step.prompt, distance };
    }
    for (const rest of RESTS) {
      const at = this.landmarks.points.get(rest.id)!;
      const distance = this.reach(at);
      if (closer(distance) && Math.abs(p.y - at.y) <= LEVEL) best = { kind: 'rest', prompt: this.d.tod.night > 0.5 ? 'Rest until sunrise' : 'Rest until nightfall', distance };
    }
    return best;
  }

  private use(target: Target, facing: number) {
    if (target.kind === 'item') this.collect(target.pickup);
    else if (target.kind === 'rest') this.rest();
    else this.act(target.step, facing);
  }

  /** on a touch screen the labels name the on-screen buttons, not keys */
  private touch() {
    return this.d.input.touch.active || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  }

  /** for the test harness and the console */
  state() {
    const at = (v: THREE.Vector3) => ({ x: v.x, y: v.y, z: v.z });
    const step = nextStep(this.save);
    return {
      found: [...this.save.found],
      equipped: this.save.equipped,
      hidden: this.pickups.map((p) => ({ id: p.def.id, ...at(p.group.position) })),
      /** what is in the bag now */
      bag: has(this.save),
      difficulty: this.save.difficulty,
      /** story steps done, the waiting step, and where every step and bench is */
      step: this.save.step,
      next: step?.id ?? null,
      done: storyDone(this.save),
      places: Object.fromEntries([...this.stepPoints].map(([id, v]) => [id, at(v)])),
      rests: Object.fromEntries(RESTS.map((rest) => [rest.id, at(this.landmarks.points.get(rest.id)!)])),
      beamHeld: this.d.lighthouse.hold !== null,
    };
  }

  /** tune how the held item sits in the hand, from the console: __island.game.grip(x, y, z, rx, ry, rz) */
  grip(x: number, y: number, z: number, rx: number, ry: number, rz: number) {
    if (!this.held) return 'hold something first';
    this.held.position.set(x, y, z);
    this.held.rotation.set(rx, ry, rz);
    return `grip: { pos: [${x}, ${y}, ${z}], rot: [${rx}, ${ry}, ${rz}] }`;
  }

  /** hide everything again and start the story over; the helper and the difficulty stay as they were set */
  newHunt() {
    const { finder, difficulty } = this.save;
    this.save = { ...freshSave(), finder, difficulty };
    this.wrongSetting.seconds = 0;
    this.equip(null, false);
    this.hide();
    this.changed();
    this.journal.toggle(false);
  }

  private setDifficulty(difficulty: Difficulty) {
    this.save.difficulty = difficulty;
    this.changed();
  }

  // ---- hiding

  /** (re)place every unfound item at the spot this hunt's seed gives it */
  private hide() {
    this.world.clear();
    this.pickups = [];
    const picked = pickSpots(this.save.seed);
    for (const def of ITEMS) {
      const spot = picked.get(def.id);
      if (!spot || this.save.found.includes(def.id)) continue;
      this.pickups.push(this.place(def, spot));
    }
  }

  private place(def: ItemDef, spot: HideSpot): Pickup {
    const { hf, colliders } = this.d;
    const [x, z] = spot.at;
    const ground = Math.max(hf.height(x, z), colliders.surfaceAt(x, z, 1e9)?.y ?? -1e9);
    const y = spot.float ? hf.waterLevel(x, z) : ground;
    const group = new THREE.Group();
    group.position.set(x, y + (spot.float ? 0.7 : 1.15), z);
    const item = new THREE.Group();
    const visual = this.visual(def);
    visual.scale.setScalar(SHOW_SCALE);
    // lean it over so the silhouette reads from the side as well as from above
    visual.rotation.z = 0.35;
    visual.position.y = -0.3;
    item.add(visual);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.75, 0.95, 40), this.ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = group.position.y > y ? y - group.position.y + 0.08 : 0.08;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.8, SHAFT, 20, 1, true), this.shaftMat);
    shaft.position.y = ring.position.y + SHAFT / 2;
    group.add(item, ring, shaft);
    this.world.add(group);
    return { def, spot, group, item, ring, phase: (x * 0.37 + z * 0.11) % 6.28 };
  }

  /** a made thing's model, once loaded, is drawn unculled for a few frames, then taken away */
  private warm() {
    for (const entry of this.warming) {
      if (entry.frames < 0) continue;
      if (entry.frames === 0) entry.group.traverse((o) => (o.frustumCulled = false));
      if (++entry.frames > 4) this.hand?.remove(entry.group);
    }
    if (this.warming.some((entry) => entry.frames > 4)) this.warming = this.warming.filter((entry) => entry.frames <= 4);
  }

  /** the placeholder at once; the real model in its place when a GLB is named and arrives */
  private visual(def: Thing, arrived?: () => void) {
    const g = new THREE.Group();
    g.add(buildPlaceholder(def.id));
    if (def.model) {
      loadGLTF(def.model).then((gltf) => {
        const m = gltf.scene.clone(true);
        m.scale.setScalar(def.modelScale ?? 1);
        m.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) o.castShadow = true;
        });
        g.clear();
        g.add(m);
        arrived?.();
      }, (e) => console.warn(`hunt: ${def.model} did not load, keeping the placeholder`, e));
    }
    return g;
  }

  // ---- finding

  private collect(p: Pickup) {
    const outcome = collectItem(this.save, p.def.id);
    if (!outcome.ok) return;
    this.save = outcome.save;
    this.world.remove(p.group);
    this.pickups = this.pickups.filter((q) => q !== p);
    this.equip(this.save.equipped, false);
    if (kindOf(p.def) === 'weapon') this.journal.celebrate(p.def.name, HIDDEN_WEAPONS.filter((weapon) => !this.save.found.includes(weapon.id)).length);
    else this.journal.announce(`You found the ${p.def.name}!`, 'It is in your bag. It might fit together with something.');
    this.fanfare();
    this.changed();
  }

  /** put two things from the bag together (the bag's "Put two things together") */
  private join(a: string, b: string) {
    const outcome = combine(this.save, a, b);
    if (!outcome.ok) {
      if (outcome.message) this.journal.tell(MESSAGES[outcome.message]);
      return;
    }
    const stepBefore = this.save.step;
    this.save = outcome.save;
    this.equip(this.save.equipped, false);
    const made = thing(outcome.gave[0]);
    this.journal.announce(`You made the ${made?.name ?? 'new thing'}!`, this.save.step > stepBefore ? "A new page is in the keeper's log." : (made?.blurb ?? ''));
    this.fanfare();
    this.changed();
  }

  private equip(id: string | null, store = true) {
    const candidate = id && has(this.save).includes(id) ? thing(id) : undefined;
    const def = candidate && holdable(candidate) ? candidate : undefined;
    this.save.equipped = def ? def.id : null;
    if (this.held) this.hand?.remove(this.held);
    this.held = null;
    if (def && this.hand) {
      this.held = this.visual(def);
      this.held.position.set(...def.grip.pos);
      this.held.rotation.set(...def.grip.rot);
      this.hand.add(this.held);
    }
    if (store) this.changed();
  }

  /** a holder on the right-hand bone, scaled back to metres (the skeleton is in centimetres) */
  private attachHand() {
    let bone: THREE.Object3D | null = null;
    this.d.player.root.traverse((o) => {
      if (!bone && o.name.replace(/[ _]/g, '') === 'Bip01RHand') bone = o;
    });
    if (!bone) {
      console.warn('hunt: no right-hand bone, held items will not show');
      return;
    }
    const b = bone as THREE.Object3D;
    b.updateWorldMatrix(true, false);
    const s = b.getWorldScale(new THREE.Vector3());
    this.hand = new THREE.Group();
    this.hand.name = 'held';
    this.hand.scale.set(1 / (s.x || 1), 1 / (s.y || 1), 1 / (s.z || 1));
    b.add(this.hand);
  }

  private changed(store = true) {
    const save = this.save;
    if (store) storeSave(save);
    this.arrange();
    const picked = pickSpots(save.seed);
    const hidden = (def: ItemDef): JournalEntry => ({
      def,
      found: save.found.includes(def.id),
      used: save.used.includes(def.id),
      equipped: save.equipped === def.id,
      clue: picked.get(def.id)?.clue ?? '',
      holdable: holdable(def),
    });
    const given = MADE.filter((def) => save.made.includes(def.id) && !save.used.includes(def.id)).map((def): JournalEntry => ({
      def, found: true, equipped: save.equipped === def.id, clue: '', holdable: holdable(def),
    }));
    const easy = save.difficulty === 'easy';
    const held = has(save);
    this.journal.render(HIDDEN_WEAPONS.map(hidden), save.finder, this.touch(), {
      others: [...given, ...ITEMS.filter((def) => kindOf(def) !== 'weapon').map(hidden)],
      log: STEPS.slice(0, save.step).map((step, index) => ({ title: step.title, text: entryText(index, save.difficulty), clue: easy ? pictureClue(index) : null })),
      difficulty: save.difficulty,
      note: held.includes('note') ? (easy ? [NOTE.easy] : NOTE.hard) : null,
      key: !easy && held.includes('cipherKey') ? [...KEY_HALVES.keyA, ...KEY_HALVES.keyB] : null,
    });
  }

  // ---- the story

  /**
   * Build, once, everything the story can show: the things lying at the pickup steps and the ring and shaft that
   * mark the waiting step. Nothing is created later; things not in play are parked far under the ground, still drawn.
   */
  private buildStory() {
    const { hf, colliders } = this.d;
    for (const [id, place] of Object.entries(PLACES) as [PlaceId, (typeof PLACES)[PlaceId]][]) {
      const landmark = this.landmarks.points.get(id);
      if (landmark) this.stepPoints.set(id, landmark);
      else {
        const [x, z] = place.at;
        const ground = Math.max(hf.height(x, z), colliders.surfaceAt(x, z, 1e9)?.y ?? -1e9);
        this.stepPoints.set(id, new THREE.Vector3(x, 'float' in place ? hf.waterLevel(x, z) : ground, z));
      }
    }
    for (const [stepId, standIn] of Object.entries(STORY_PICKUPS)) {
      const group = new THREE.Group();
      const visual = buildPlaceholder(standIn);
      visual.scale.setScalar(SHOW_SCALE);
      visual.rotation.z = 0.35;
      group.add(visual);
      this.storyThings.set(stepId, group);
      this.story.add(group);
    }
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.75, 0.95, 40), this.ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.08;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.8, SHAFT, 20, 1, true), this.shaftMat);
    shaft.position.y = SHAFT / 2;
    this.beacon.add(ring, shaft);
    this.story.add(this.beacon);
    return shaft;
  }

  /** how high a story thing hovers over its place: the lens sits above the signal stand's bracket */
  private lift(stepId: string) {
    return stepId === 'lens' ? 1.95 : 0.95;
  }

  /** put the waiting step's thing and the beacon in place, and park the rest */
  private arrange() {
    const step = nextStep(this.save);
    const at = step?.place ? this.stepPoints.get(step.place) : undefined;
    for (const [stepId, group] of this.storyThings) {
      if (step?.id === stepId && at) group.position.set(at.x, at.y + this.lift(stepId), at.z);
      else group.position.set(0, PARKED, 0);
    }
    if (at) this.beacon.position.copy(at);
    else this.beacon.position.set(0, PARKED, 0);
    // on Hard the story's places have a ring and no shaft: the directions in the log are the way to find them.
    // Nor in the lighthouse watch room, where the shaft would fill the little room (the tower is its own landmark)
    const inWatchRoom = step?.place ? 'watchRoom' in PLACES[step.place] : false;
    this.beaconShaft.scale.setScalar(this.save.difficulty === 'easy' && !inWatchRoom ? 1 : 1e-4);
  }

  /** try the waiting story step, here */
  private act(step: StoryStep, facing: number, pick?: number) {
    const outcome = actStep(this.save, step.id, { night: this.d.tod.night, facing, pick });
    if (outcome.message === 'chooseDial') {
      const easy = this.save.difficulty === 'easy';
      const dial = DIAL[this.save.difficulty];
      this.journal.openDial(dial.points, easy ? [NOTE.easy] : NOTE.hard, easy ? null : [...KEY_HALVES.keyA, ...KEY_HALVES.keyB], (index) => this.act(step, facing, index));
      return;
    }
    if (!outcome.ok) {
      if (outcome.message) this.journal.tell(MESSAGES[outcome.message]);
      // a wrong setting still swings the light there for a while: open sea, nothing more
      if (outcome.message === 'wrongPoint' && pick !== undefined) this.wrongSetting = { angle: bearingToBeamAngle(pointBearing(pick, DIAL[this.save.difficulty].points)), seconds: WRONG_SETTING_HOLD };
      return;
    }
    this.save = outcome.save;
    this.wrongSetting.seconds = 0;
    const names = outcome.gave.map((id) => thing(id)?.name ?? id);
    this.journal.announce(step.title, storyDone(this.save)
      ? `In your bag: ${names.join(' and ')}. You solved the keeper's mystery!`
      : names.length ? `In your bag: ${names.join(' and ')}. The keeper's log has a new page.` : "The keeper's log has a new page.");
    this.fanfare();
    this.changed();
  }

  /** the lamp stops on the skerry once the dial is set, until the captain's shelter is opened; then it turns again */
  private holdBeam(dt: number) {
    if (this.wrongSetting.seconds > 0) this.wrongSetting.seconds -= dt;
    this.d.lighthouse.hold = this.save.step === BEAM_HELD_AT ? bearingToBeamAngle(SKERRY_BEARING) : this.wrongSetting.seconds > 0 ? this.wrongSetting.angle : null;
  }

  /** sit out the day, or the night. Only the clock moves; the sky is redrawn at once, as after any jump in time */
  private rest() {
    const { tod, sky, scene } = this.d;
    const toMorning = tod.night > 0.5;
    tod.setHour(toMorning ? REST_UNTIL.morning : REST_UNTIL.night);
    sky.update(0, scene, true);
    this.journal.announce('You had a good rest.', toMorning ? 'The sun is coming up.' : 'Night has fallen. The lighthouse is lit.');
  }

  // ---- sound: a few sine blips through the game's audio context (silent until the first tap starts audio)

  private blip(freq: number, at: number, dur: number, vol: number) {
    const { audio } = this.d;
    const ctx = audio.ctx;
    if (!ctx || audio.muted) return;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    const t0 = ctx.currentTime + at;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  }

  /** getting warmer: slow, low beeps far off; quick, high ones close by */
  private finder(dt: number, dist: number) {
    if (dist > HEAR) {
      this.beepIn = 0;
      return;
    }
    this.beepIn -= dt;
    if (this.beepIn > 0) return;
    const k = 1 - THREE.MathUtils.clamp((dist - REACH) / (HEAR - REACH), 0, 1);
    this.beepIn = THREE.MathUtils.lerp(2.6, 0.28, k * k);
    this.blip(THREE.MathUtils.lerp(520, 1150, k), 0, 0.16, 0.05);
  }

  private fanfare() {
    [523, 659, 784, 1047].forEach((f, i) => this.blip(f, i * 0.11, 0.4, 0.09));
  }
}
