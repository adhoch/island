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
import type { Input, Intent } from '../player/Input';
import type { CameraRig } from '../player/CameraRig';
import { Raft } from './Raft';
import { PULSE_READY, nearestOnMap, pressPulse, pulseCharge, pulseRefusal, pulseWanted, stepPulse, type PulseState } from './pulse';
import { MARKS, MOORINGS, NIGHT_FOR_TORCH, TORCH_LIGHT, RAFT_RADIUS, RAFT_SPEED, SCOPE_FOV, markOrder, type Mooring } from './voyage';
import { Scope } from './Scope';
import type { AudioSystem } from '../audio/Audio';
import type { TimeOfDay } from '../sky/TimeOfDay';
import type { Sky } from '../sky/Sky';
import type { Lighthouse } from '../world/Lighthouse';
import { ITEMS, MADE, HIDDEN_WEAPONS, has, holdable, kindOf, pickSpots, thing, type ItemDef, type HideSpot, type Thing } from './items';
import { BELL_CHOICES, bellLines, isCrewFind, isThreadThing, questionsView, ringBell, threadPage, type ThreadPage } from './thread';
import { CAVE, CAVE_LINES, CHOICE_LINES, COAT_CHOICES, LAST_PAGE, WAIT_CHOICES, choiceOffered, chooseCoat, coatGiven, enterCave, holdsCoat, swimFactor, wearsCoat, type CoatChoice } from './cave';
import { POST_CHOICES, TIDE_PARTS, isWalkFind, lowWater, postLines, readPost, readSlate, tideMark } from './keeper';
import { HOLES, ROCK, SEAL, WHISTLE, WHISTLE_LINES, answered as sealAnswered, blowWhistle, hasWhistle, sealDrawn, sealStart, sealStep, whistleLines, type SealState } from './follower';
import type { Seal } from './Seal';
import { buildPlaceholder } from './placeholders';
import { Journal, type JournalEntry, type LockView, type LogEntry } from './Journal';
import { Compass } from './Compass';
import { Landmarks } from './Landmarks';
import { freshSave, loadSave, storeSave, type Difficulty, type SaveData } from './Save';
import { actStep, collectItem, combine, nextStep, settle, storyDone, bringRaft, seeMark, type SeeContext } from './rules';
import {
  DIAL, KEY_HALVES, MESSAGES, NOTE, PLACES, REST_UNTIL, RESTS, SKERRY_BEARING, STEPS, bearingToBeamAngle, chestCode, entrySigns, entryText,
  lockChoices, pictureClue, pointBearing, type LockKind, type PlaceId, type StoryStep, type V2,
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
/** how many steps are done when the story waits for the captain's marks */
const MARKS_AT = STEPS.findIndex((step) => step.kind === 'marks');
/** seconds the beam rests on a wrong setting before it turns again */
const WRONG_SETTING_HOLD = 12;
/** a board counts as seen when the view is at least this far from edge-on (the cosine between the view and the board's facing) */
const BOARD_FACED = 0.3;
/** a far mark stands on something solid (a rock, the tower): this near the mark, solid things do not hide it */
const OWN_PERCH = 8;
/** how far up the torch its flame is, in the torch's own metres (placeholders.ts) */
const TORCH_FLAME = 0.66;
/** a near mark shows to a torch within this many metres */
const NEAR_MARK = 3.5;
/** a far mark counts once it has been within this angle of the middle of the spyglass (2.5 degrees) for this long */
const SIGHT_COS = Math.cos((2.5 * Math.PI) / 180), SIGHT_SECONDS = 0.6;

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
  /** the height of the sea surface at the raft (main.ts keeps a wave probe there) */
  sea: (x: number, z: number) => number;
  /** the seal, or null when her model could not be had; and the height of the sea surface at her (a wave probe of her own) */
  seal: Seal | null;
  sealSea: (x: number, z: number) => number;
  /** the village's boats: the raft keeps clear of the moored ones */
  boats: readonly { x: number; z: number; rot: number; moored: boolean }[];
  /** the camera's exposure now: the torch's light and the near marks' paint are held steady against it */
  exposure: () => number;
  rig: CameraRig;
  /** the torch's light: made before the materials (main.ts), dark until the torch is held at night */
  torchLight: THREE.PointLight;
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
  | { kind: 'rest'; prompt: string; distance: number }
  | { kind: 'bell'; prompt: string; distance: number }
  | { kind: 'slate'; prompt: string; distance: number }
  | { kind: 'post'; prompt: string; distance: number }
  | { kind: 'rock'; prompt: string; distance: number }
  | { kind: 'cave'; prompt: string; distance: number }
  | { kind: 'board'; prompt: string; distance: number }
  | { kind: 'mooring'; mooring: Mooring; prompt: string; distance: number }
  | { kind: 'stepOff'; prompt: string; distance: number };

export class Game {
  private save: SaveData;
  private pickups: Pickup[] = [];
  private world = new THREE.Group();
  /** the story's own things: outside `world`, which every new hunt empties */
  private story = new THREE.Group();
  private landmarks: Landmarks;
  private compass = new Compass();
  private raft: Raft;
  private scope = new Scope();
  /** the Find pulse: ready, showing the way, or recharging. Not saved: a reload starts ready */
  private pulse: PulseState = PULSE_READY;
  /** the near marks' paint is showing */
  private marksLit = false;
  /** riding the raft */
  private sailing = false;
  /** the far mark in the middle of the spyglass, and for how long */
  private sighting = { id: '', seconds: 0 };
  /** where the rider stands, handed to the player each frame while sailing */
  private deck = { x: 0, y: 0, z: 0, heading: 0 };
  private raftSpeed: number = RAFT_SPEED.plain;
  private up = new THREE.Vector3();
  private ray = new THREE.Vector3();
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
  /** bell strokes asked of the sound so far, counted whether or not anything can be heard (for the test harness) */
  private strokes = 0;
  /** whistle notes asked of the sound so far, counted as the bell's strokes are */
  private toots = 0;
  /** what the seal is doing (follower.ts); not saved: every page load and every new hunt starts her afresh */
  private sealState: SealState = sealStart(0);
  /** the right tune was played since she last took a step */
  private sealCalled = false;
  /** the tune that gave her answer was played in this page load: her page opens the first time she lands after it */
  private answerDue = false;
  /** the depth of the sea for her: none on land, in the pool and the river, where a deck or a rock stands, or by the sea cave */
  private sealDepth = (x: number, z: number) =>
    this.d.hf.waterLevel(x, z) !== 0 || this.d.colliders.surfaceAt(x, z, 1e9) || Math.hypot(x - CAVE.at[0], z - CAVE.at[1]) < CAVE.keepOff ? 0 : -this.d.hf.height(x, z);
  private groundAt = (x: number, z: number) => this.d.hf.height(x, z);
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
      read: (id) => this.read(id),
    });
    this.save = loadSave();
    // an item that no longer exists (the list was edited) is simply forgotten; made and used things are left alone
    this.save.found = this.save.found.filter((id) => ITEMS.some((i) => i.id === id));
    this.save.step = Math.min(this.save.step, STEPS.length);
    // (a save from before the marks and the chest were steps of the story may already be past them)
    this.save = settle(this.save);
    this.sealState = sealStart(this.save.seed);
    this.landmarks = new Landmarks(d.hf, d.colliders, d.lighthouse);
    this.story.name = 'story';
    this.story.add(this.landmarks.group);
    d.scene.add(this.story);
    this.beaconShaft = this.buildStory();
    this.raft = new Raft({ bed: (x, z) => d.hf.height(x, z), waterLevel: (x, z) => d.hf.waterLevel(x, z), colliders: d.colliders, boats: d.boats, sea: d.sea });
    this.story.add(this.raft.group);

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

  /** called before the player moves each frame: moves the raft and whoever rides it */
  sail(dt: number, intent: Intent, cameraYaw: number) {
    const { raft } = this;
    if (this.sailing) {
      // (the stick is the bag's while the bag is open)
      const steering = !this.journal.open;
      raft.steer(dt, steering ? intent.moveX : 0, steering ? intent.moveY : 0, intent.worldYaw ?? cameraYaw, this.raftSpeed);
    }
    raft.settle(dt);
    if (this.sailing) {
      const { deck } = this;
      deck.x = raft.x; deck.y = raft.deckY; deck.z = raft.z; deck.heading = raft.heading;
      this.d.player.ride = deck;
    }
  }

  /** per frame. `playing` is false in photo mode: the hunt pauses and hides everything it draws on screen */
  update(dt: number, t: number, playing: boolean) {
    const { input, player, camera } = this.d;
    const shown = playing && this.d.hudVisible();
    this.journal.show(shown);
    this.compass.show(shown);
    this.journal.update(dt);
    this.warm();
    this.landmarks.setTide(tideMark(this.save.seed, this.d.tod.hour));
    this.d.player.swimFactor = swimFactor(this.save);
    if (shown && input.hit('KeyJ')) this.journal.toggle();
    camera.getWorldDirection(this.fwd);
    const facing = (Math.atan2(this.fwd.x, -this.fwd.z) * 180) / Math.PI;
    this.compass.set(facing, this.save.difficulty === 'hard');
    this.holdBeam(dt);
    const looking = this.look(shown && !this.journal.open);
    this.follow(dt, shown && !this.journal.open && !looking);
    this.watchMarks(dt);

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
    // (with the story over, its last place stays: the captain's chest can still be looked into)
    const step = nextStep(this.save) ?? STEPS[STEPS.length - 1];
    const stepAt = step.place ? this.stepPoints.get(step.place) : undefined;
    const lying = this.storyThings.get(step.id);
    if (lying && stepAt) {
      lying.rotation.y = t * 1.4;
      lying.position.y = stepAt.y + this.lift(step.id) + Math.sin(t * 2) * 0.12;
    }

    const active = shown && !this.journal.open;
    // on the raft the grab control steps off, or at the mouth of the sea cave goes in, and nothing else
    const target: Target | null = !active ? null : this.sailing ? this.riderTarget() : this.target(near, nearD, step, stepAt);
    // the grab control's prompt comes first; the look control is named only when nothing is in reach and it would work
    if (target) this.journal.setPrompt(target.prompt, this.touch());
    else if (looking || (active && this.save.equipped === 'spyglass' && this.d.rig.canScope)) this.journal.setPrompt(looking ? 'Put the spyglass down' : 'Look through the spyglass', this.touch(), 'look');
    else this.journal.setPrompt(null, this.touch());
    // the Find pulse: a press shows the way to the nearest thing to find for a few seconds, then it recharges. Its
    // clock runs whatever is on screen; the press and the arrow need the game in front
    if (active && input.hit('KeyG') && this.pulse.phase === 'ready') {
      if (this.pulseLead()) this.pulse = pressPulse(this.pulse, true);
      else this.journal.tell(MESSAGES[pulseRefusal(this.save)]);
    }
    const found = this.pulse.phase === 'showing' ? this.pulseLead() : null;
    this.pulse = stepPulse(this.pulse, dt, found !== null, this.save.difficulty);
    this.journal.setPulse(this.pulse.phase === 'ready', pulseCharge(this.pulse, this.save.difficulty), this.touch());
    const lead = active && this.pulse.phase === 'showing' ? found : null;
    if (lead) {
      const dx = lead.x - player.pos.x, dz = lead.z - player.pos.z;
      const fx = this.fwd.x, fz = this.fwd.z;
      this.journal.setHelper(Math.atan2(dx * -fz + dz * fx, dx * fx + dz * fz), Math.hypot(dx, dz));
    } else this.journal.setHelper(null, 0);
    if (target && input.hit('KeyE')) this.use(target, facing);
    else if (active && this.save.finder && near) this.finder(dt, nearD);
  }

  /** where the Find pulse leads from here: the nearest on the map of the waiting story place and the hidden things */
  private pulseLead(): THREE.Vector3 | null {
    const wanted = pulseWanted(this.save);
    const candidates: { at: V2; point: THREE.Vector3 }[] = [];
    for (const pickup of this.pickups) {
      if (wanted.items.includes(pickup.def.id)) candidates.push({ at: [pickup.group.position.x, pickup.group.position.z], point: pickup.group.position });
    }
    const place = wanted.place ? this.stepPoints.get(wanted.place) : undefined;
    if (place) candidates.push({ at: [place.x, place.z], point: place });
    for (const markId of wanted.marks) {
      const point = this.landmarks.points.get(markId)!;
      candidates.push({ at: [point.x, point.z], point });
    }
    const { pos } = this.d.player;
    return nearestOnMap([pos.x, pos.z], candidates)?.point ?? null;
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
      if (closer(distance) && (lying || Math.abs(p.y - stepAt.y) <= LEVEL)) best = { kind: 'step', step, prompt: storyDone(this.save) ? "Look in the captain's chest" : step.prompt, distance };
    }
    for (const rest of RESTS) {
      const at = this.landmarks.points.get(rest.id)!;
      const distance = this.reach(at);
      if (closer(distance) && Math.abs(p.y - at.y) <= LEVEL) best = { kind: 'rest', prompt: this.d.tod.night > 0.5 ? 'Rest until sunrise' : 'Rest until nightfall', distance };
    }
    const bell = this.landmarks.points.get('bell')!;
    const bellDistance = this.reach(bell);
    if (closer(bellDistance) && Math.abs(p.y - bell.y) <= LEVEL) best = { kind: 'bell', prompt: "Ring the ship's bell", distance: bellDistance };
    const rockPrompt = hasWhistle(this.save) ? 'Play the bone whistle' : 'Look at the flat rock';
    for (const [id, kind, prompt] of [['slate', 'slate', "Read the keeper's slate"], ['tidePost', 'post', 'Read the tide post'], ['sealRock', 'rock', rockPrompt]] as const) {
      const at = this.landmarks.points.get(id)!;
      const distance = this.reach(at);
      if (closer(distance) && Math.abs(p.y - at.y) <= LEVEL) best = { kind, prompt, distance };
    }
    for (const mooring of MOORINGS) {
      const distance = this.reach(this.landmarks.points.get(mooring.id)!);
      if (closer(distance)) best = { kind: 'mooring', mooring, prompt: has(this.save).includes('raft') ? 'Call your raft to this post' : 'Look at the mooring post', distance };
    }
    // the raft, from the shallows beside it or swimming up to it (not in mid-jump)
    if (this.raft.afloat && this.d.player.state !== 'air') {
      const distance = Math.max(0, Math.hypot(this.raft.x - p.x, this.raft.z - p.z) - RAFT_RADIUS);
      if (closer(distance) && Math.abs(p.y - this.raft.deckY) <= 2.5) best = { kind: 'board', prompt: 'Climb onto your raft', distance };
    }
    return best;
  }

  /** what the grab control does for a rider: within reach of the sea cave's mouth it goes in; anywhere else it steps off */
  private riderTarget(): Target {
    const distance = Math.hypot(this.raft.x - CAVE.at[0], this.raft.z - CAVE.at[1]);
    return distance <= CAVE.reach ? { kind: 'cave', prompt: 'Go into the sea cave', distance } : { kind: 'stepOff', prompt: 'Step off the raft', distance: 0 };
  }

  private use(target: Target, facing: number) {
    if (target.kind === 'item') this.collect(target.pickup);
    else if (target.kind === 'rest') this.rest();
    else if (target.kind === 'bell') this.ring();
    else if (target.kind === 'slate') this.readSlate();
    else if (target.kind === 'post') this.readPost();
    else if (target.kind === 'rock') this.blow();
    else if (target.kind === 'cave') this.enter();
    else if (target.kind === 'board') this.board();
    else if (target.kind === 'stepOff') this.stepOff();
    else if (target.kind === 'mooring') this.callRaft(target.mooring);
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
      /** the raft and the captain's marks */
      sailing: this.sailing,
      raft: this.raft.afloat ? { x: this.raft.x, y: this.raft.deckY, z: this.raft.z, heading: this.raft.heading, speed: this.raft.speed } : null,
      raftAt: this.save.raftAt,
      marks: [...this.save.marks],
      scoped: this.d.rig.scoped,
      /** the book shows a new page of the log, or a chest's lock */
      reading: this.journal.reading,
      locking: this.journal.locking,
      /** the Find pulse */
      pulse: { phase: this.pulse.phase, charge: pulseCharge(this.pulse, this.save.difficulty) },
      /** the torch light's intensity now, and where it is */
      torch: this.d.torchLight.intensity,
      torchAt: at(this.d.torchLight.position),
      moorings: Object.fromEntries(MOORINGS.map((mooring) => [mooring.id, at(this.landmarks.points.get(mooring.id)!)])),
      markPlaces: Object.fromEntries(MARKS.map((mark) => [mark.id, at(this.landmarks.points.get(mark.id)!)])),
      /** the picture each mark was built with in the world, and whether the near marks' paint is lit */
      markCells: Object.fromEntries(this.landmarks.cells),
      marksLit: this.marksLit,
      captainChest: at(this.landmarks.points.get('captainChest')!),
      /** the ship's bell: where it stands, the strokes rung so far, and the heading of the page being read */
      bell: at(this.landmarks.points.get('bell')!),
      strokes: this.strokes,
      heading: this.journal.reading ? this.journal.heading : '',
      /** the keeper's thread: the slate, the tide post, its pointer (height above the sea, and the mark it stands at) and the hour */
      slate: at(this.landmarks.points.get('slate')!),
      tidePost: at(this.landmarks.points.get('tidePost')!),
      pointer: { y: this.landmarks.pointerHeight, mark: tideMark(this.save.seed, this.d.tod.hour) },
      hour: this.d.tod.hour,
      /** the sea cave: its mouth, the height of the water in it, whether it is low water now, and what the grab control would do */
      cave: { at: at(this.landmarks.points.get('seaCave')!), water: this.landmarks.caveWaterHeight, low: lowWater(this.save.seed, this.d.tod.hour), prompt: this.sailing ? this.riderTarget().prompt : '' },
      /** the seal coat: in the bag, worn (kept), given back */
      coat: { held: holdsCoat(this.save), worn: wearsCoat(this.save), given: coatGiven(this.save) },
      /** the follower's thread: the flat rock, the whistle notes sounded so far, and the halves of the tune its page would show */
      whistle: { rock: at(this.landmarks.points.get('sealRock')!), notes: this.toots, lines: whistleLines(this.save) },
      /** the seal (null when her model could not be had): what she is doing, where, and the sea and the ground there */
      seal: this.d.seal && {
        drawn: sealDrawn(this.sealState) && this.d.seal.root.visible,
        mode: this.sealState.mode,
        clip: this.d.seal.clip,
        landings: this.sealState.landings,
        at: at(this.d.seal.root.position),
        place: { x: this.sealState.x, z: this.sealState.z },
        head: this.d.seal.headHeight,
        sea: this.d.sealSea(this.sealState.x, this.sealState.z),
        depth: this.sealDepth(this.sealState.x, this.sealState.z),
        ground: this.groundAt(this.sealState.x, this.sealState.z),
      },
    };
  }

  /** tune how the held item sits in the hand, from the console: __island.game.grip(x, y, z, rx, ry, rz) */
  grip(x: number, y: number, z: number, rx: number, ry: number, rz: number) {
    if (!this.held) return 'hold something first';
    this.held.position.set(x, y, z);
    this.held.rotation.set(rx, ry, rz);
    return `grip: { pos: [${x}, ${y}, ${z}], rot: [${rx}, ${ry}, ${rz}] }`;
  }

  /** hide everything again and start the story over; the beeps' switch and the difficulty stay as they were set */
  newHunt() {
    const { finder, difficulty } = this.save;
    if (this.sailing) this.ashore(this.nearestMooring(this.raft.x, this.raft.z));
    this.save = { ...freshSave(), finder, difficulty };
    this.sealState = sealStart(this.save.seed);
    this.sealCalled = this.answerDue = false;
    this.wrongSetting.seconds = 0;
    this.equip(null, false);
    this.hide();
    this.changed();
    this.journal.toggle(false);
  }

  /** where the raft is: main.ts keeps a wave probe there */
  get raftPlace() {
    return this.raft;
  }

  /** where the seal is, drawn or not, for her wave probe */
  get sealPlace(): { x: number; z: number } {
    return this.sealState;
  }

  /**
   * The seal's frame: her rule takes a step whatever is on screen (photo mode and the spyglass see her as she is),
   * and her model is drawn where it leaves her. `free`: nothing is open and the game is in front, so a page may open.
   */
  private follow(dt: number, free: boolean) {
    const { seal, player } = this.d;
    if (!seal) return;
    const landings = this.sealState.landings;
    const hour = this.d.tod.hour;
    this.sealState = sealStep(this.sealState, {
      player: [player.pos.x, player.pos.z], answered: sealAnswered(this.save), called: this.sealCalled, depth: this.sealDepth,
      gone: coatGiven(this.save), night: hour < 6 || hour >= 20,
    }, dt);
    this.sealCalled = false;
    const { x, z } = this.sealState;
    seal.place(this.sealState, this.d.sealSea(x, z), this.groundAt, player.pos, dt);
    if (this.sealState.landings === landings) return;
    // she has just landed. The first time since the tune that gave her answer, her page opens by itself if the player
    // is standing by with nothing else open (otherwise it waits on the questions page). At any other landing,
    // someone standing by with the seal coat is asked what to do with it.
    const near = Math.hypot(player.pos.x - x, player.pos.z - z) <= SEAL.leaveAt;
    const standingBy = free && near && !this.sailing && player.state === 'ground';
    if (this.answerDue) {
      this.answerDue = false;
      const page = threadPage(this.save, ROCK.gives[0]);
      if (page && standingBy) this.openThreadPage(page);
      return;
    }
    if (standingBy && choiceOffered(this.save, true)) this.offerCoat();
  }

  /** the choice page: give the seal coat back, or keep it for now */
  private offerCoat() {
    const choices: CoatChoice[] = ['give', 'keep'];
    this.journal.openLock({
      kind: 'choice', title: 'The seal coat', choices: [0, 1], slots: 1, letters: false, answer: null, pictures: null, labels: COAT_CHOICES,
      sub: CHOICE_LINES.ask,
    }, ([picked]) => this.choose(choices[picked]));
  }

  /** give the coat back (the last page opens, and she goes home) or keep it (a line; she can be asked again) */
  private choose(choice: CoatChoice) {
    const outcome = chooseCoat(this.save, choice);
    if (outcome.gave.length) {
      this.save = outcome.save;
      this.changed();
    }
    if (!outcome.given) {
      this.journal.tell(outcome.line);
      return;
    }
    this.fanfare();
    this.openThreadPage(LAST_PAGE);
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
    const page = isCrewFind(p.def.id) || isWalkFind(p.def.id) || p.def.id === WHISTLE ? threadPage(this.save, p.def.id) : null;
    if (page) {
      // something the crew or the keeper left, or the whistle: its page opens to be read, as a page of the log does
      this.fanfare();
      this.changed();
      this.openThreadPage(page);
      return;
    }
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
    const page = this.save.step > stepBefore;
    if (!page) this.journal.announce(`You made the ${made?.name ?? 'new thing'}!`, made?.blurb ?? '');
    this.fanfare();
    this.changed();
    // joining them was a step of the story: its page takes the bag's place
    if (page) this.journal.openPage(this.logEntry(stepBefore));
  }

  /** the page step `index` adds to the keeper's log, as this hunt and this difficulty tell it */
  private logEntry(index: number): LogEntry {
    const { difficulty, seed } = this.save;
    return { title: STEPS[index].title, text: entryText(index, difficulty, seed), clue: difficulty === 'easy' ? pictureClue(index) : null, signs: entrySigns(index, difficulty, seed) };
  }

  /** a chest's lock as the journal draws it: Easy shows what to copy, Hard leaves the working out to the player */
  private lockView(lock: LockKind): LockView {
    const { difficulty, seed } = this.save;
    const easy = difficulty === 'easy';
    const choices = lockChoices(seed, lock, difficulty);
    if (lock === 'signs') {
      const code = chestCode(seed);
      return {
        kind: lock, title: "The sea chest's lock", choices, slots: code.signs.length, letters: !easy, answer: easy ? code.signs : null, pictures: null,
        sub: easy ? "Tap these three signs from the first stone's page, in this order." : `Three letters open it. The stone said: ${code.riddle}`,
      };
    }
    return {
      kind: lock, title: "The captain's chest", choices, slots: MARKS.length, letters: false, answer: null,
      pictures: MARKS.map((mark) => ({ picture: mark.picture, label: easy ? mark.place.replace(/^the /, '') : null })),
      sub: easy ? `Tap the five pictures in the letter's order: ${markOrder(seed).map((mark) => MARKS[mark].place).join(', ')}.` : "Tap the five marks' pictures in the order the captain's letter gives.",
    };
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
    this.floatRaft();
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
    // (the ship's thread keeps its things on the questions page)
    const given = MADE.filter((def) => save.made.includes(def.id) && !save.used.includes(def.id) && !isThreadThing(def.id)).map((def): JournalEntry => ({
      def, found: true, equipped: save.equipped === def.id, clue: '', holdable: holdable(def),
    }));
    const easy = save.difficulty === 'easy';
    const held = has(save);
    this.journal.render(HIDDEN_WEAPONS.map(hidden), save.finder, this.touch(), {
      others: [...given, ...ITEMS.filter((def) => kindOf(def) !== 'weapon' && !isThreadThing(def.id)).map(hidden)],
      questions: questionsView(save),
      log: STEPS.slice(0, save.step).map((_, index) => this.logEntry(index)),
      difficulty: save.difficulty,
      note: held.includes('note') ? (easy ? [NOTE.easy] : NOTE.hard) : null,
      key: easy ? null : held.includes('cipherKey') ? [...KEY_HALVES.keyA, ...KEY_HALVES.keyB] : held.includes('keyA') ? [...KEY_HALVES.keyA] : null,
      marks: save.step >= MARKS_AT ? MARKS.map((mark) => ({ hint: mark.hint, seen: save.marks.includes(mark.id), name: mark.name, picture: mark.picture })) : null,
    });
  }

  // ---- the raft

  private nearestMooring(x: number, z: number) {
    return MOORINGS.reduce((best, mooring) => (Math.hypot(mooring.at[0] - x, mooring.at[1] - z) < Math.hypot(best.at[0] - x, best.at[1] - z) ? mooring : best));
  }

  /** where the raft floats at a mooring: its berth, or the nearest open water to it */
  private berth(mooring: Mooring): [number, number, number] {
    const [x, z] = this.raft.nearestFloat(mooring.berth[0], mooring.berth[1]) ?? mooring.berth;
    return [x, z, mooring.berth[2]];
  }

  /**
   * Keep the hull where the save says. A raft just made (or saved somewhere the sea no longer is) goes to the
   * mooring nearest the player, so it is never out of reach; with no raft the hull waits out of sight.
   */
  private floatRaft() {
    const owned = has(this.save).includes('raft');
    const sail = has(this.save).includes('sail');
    this.raft.rig(owned && sail);
    this.raftSpeed = sail ? RAFT_SPEED.sail : RAFT_SPEED.plain;
    if (!owned) {
      this.raft.put(null);
      return;
    }
    if (this.sailing) return;
    const at = this.save.raftAt;
    if (!at || !this.raft.canFloat(at[0], at[1])) {
      const p = this.d.player.pos;
      this.save.raftAt = this.berth(this.nearestMooring(p.x, p.z));
      storeSave(this.save);
    }
    this.raft.put(this.save.raftAt);
  }

  private board() {
    this.sailing = true;
    this.blip(392, 0, 0.18, 0.07);
    this.blip(523, 0.1, 0.25, 0.07);
  }

  /**
   * Step off onto the nearest ground that can be stood on: dry or under a metre of water, and no higher than a jetty.
   * Far from any, the raft keeps its rider (and says why).
   */
  private stepOff() {
    const { hf, colliders, player } = this.d;
    const { raft } = this;
    const probe = new THREE.Vector3();
    for (let radius = RAFT_RADIUS + 0.4; radius <= 6; radius += 0.5) {
      for (let i = 0; i < 16; i++) {
        const angle = raft.heading + (i / 16) * Math.PI * 2;
        const x = raft.x + Math.sin(angle) * radius, z = raft.z - Math.cos(angle) * radius;
        const top = Math.max(hf.height(x, z), colliders.surfaceAt(x, z, 1e9)?.y ?? -1e9);
        if (top > 2 || top <= -1 || hf.waterLevel(x, z) !== 0) continue;
        if (colliders.resolve(probe.set(x, top, z), 0.4)) continue;
        this.sailing = false;
        player.ride = null;
        player.place(x, z, angle);
        this.save.raftAt = [raft.x, raft.z, raft.heading];
        raft.put(this.save.raftAt);
        this.changed();
        return;
      }
    }
    this.journal.tell(MESSAGES.deepWater);
  }

  /** put the rider down on the shore by a mooring post (a new hunt takes the raft away) */
  private ashore(mooring: Mooring) {
    const { player } = this.d;
    const [x, z] = mooring.at;
    // the side of the post away from its berth is the land
    const away = Math.hypot(x - mooring.berth[0], z - mooring.berth[1]) || 1;
    this.sailing = false;
    player.ride = null;
    player.place(x + ((x - mooring.berth[0]) / away) * 1.5, z + ((z - mooring.berth[1]) / away) * 1.5, mooring.berth[2] + Math.PI);
  }

  private callRaft(mooring: Mooring) {
    const outcome = bringRaft(this.save, mooring.id);
    if (!outcome.ok) {
      if (outcome.message) this.journal.tell(MESSAGES[outcome.message]);
      return;
    }
    this.save = { ...outcome.save, raftAt: this.berth(mooring) };
    this.journal.announce('Your raft is here.', 'Walk into the water and climb on.');
    this.blip(659, 0, 0.3, 0.08);
    this.changed();
  }

  // ---- the spyglass, the torch and the captain's marks

  /**
   * The look control raises and lowers the spyglass while it is in the hand; it comes down by itself when the hand
   * changes, the bag opens, photo mode starts or the HUD is hidden (`allowed` false). Returns whether it is up.
   */
  private look(allowed: boolean) {
    const { rig, input, player } = this.d;
    const able = allowed && this.save.equipped === 'spyglass';
    const pressed = input.hit('KeyR');
    if (!able) rig.setScope(0);
    else if (pressed) rig.setScope(rig.scoped ? 0 : SCOPE_FOV);
    // (every frame while it is up: a model that arrives late joins the hidden ones)
    if (rig.scoped || this.scope.shown) player.seen(!rig.scoped);
    this.scope.show(rig.scoped);
    return rig.scoped;
  }

  /** nothing between the eye and a far mark: the terrain, sampled along the line, and anything solid short of the mark's own rock or tower */
  private clearTo(from: THREE.Vector3, to: THREE.Vector3) {
    const { hf, colliders } = this.d;
    const distance = from.distanceTo(to);
    if (colliders.raycast(from, this.ray.copy(to).sub(from).normalize(), distance) < distance - OWN_PERCH) return false;
    for (let i = 1; i < 24; i++) {
      const k = i / 24;
      const x = from.x + (to.x - from.x) * k, z = from.z + (to.z - from.z) * k;
      if (hf.height(x, z) > from.y + (to.y - from.y) * k) return false;
    }
    return true;
  }

  /** the board's cross can be made out from here: not edge-on, and not from behind when something solid backs it */
  private faced(markId: string, toMark: THREE.Vector3) {
    const board = this.landmarks.boards.get(markId)!;
    const across = Math.hypot(toMark.x, toMark.z);
    const front = across < 1e-3 ? 0 : -(toMark.x * board.x + toMark.z * board.z) / across;
    return (board.backed ? front : Math.abs(front)) >= BOARD_FACED;
  }

  private watchMarks(dt: number) {
    const { rig, camera, player, tod, torchLight } = this.d;
    const exposure = Math.max(this.d.exposure(), 1e-3);
    // the torch's light: at the flame while the torch is in the hand, on land or on the raft (it goes out in the
    // water), coming up with the night
    const torch = this.save.equipped === 'torch' && player.state !== 'swim' ? this.held : null;
    const fade = torch ? THREE.MathUtils.smoothstep(tod.night, TORCH_LIGHT.fade[0], TORCH_LIGHT.fade[1]) : 0;
    torchLight.intensity = (TORCH_LIGHT.shown * fade) / exposure;
    if (torch && fade > 0) {
      torch.updateWorldMatrix(true, false);
      torch.localToWorld(torchLight.position.set(0, TORCH_FLAME, 0));
      torchLight.position.y += TORCH_LIGHT.lift;
    }
    // the near marks' paint shows by torchlight, by its own rule
    const torchLit = this.save.equipped === 'torch' && tod.night >= NIGHT_FOR_TORCH && !this.sailing && player.state === 'ground';
    // the marks are a chapter of the story: until it comes the paint stays dark and nothing is looked for
    const wanted = this.save.step >= MARKS_AT;
    if (torchLit && wanted) this.landmarks.lightMarks(0.5 / exposure);
    else if (this.marksLit) this.landmarks.lightMarks(0);
    this.marksLit = torchLit && wanted;

    let sighted = '';
    for (const mark of MARKS) {
      if (!wanted || this.save.marks.includes(mark.id)) continue;
      const at = this.landmarks.points.get(mark.id)!;
      if (mark.kind === 'near') {
        if (torchLit && this.reach(at) < NEAR_MARK) this.record(mark.id, { scoped: false, torch: true, night: tod.night });
      } else if (rig.scoped) {
        const toMark = this.up.copy(at).sub(camera.position);
        const distance = toMark.length();
        if (distance > 1 && toMark.dot(this.fwd) / distance >= SIGHT_COS && this.faced(mark.id, toMark) && this.clearTo(camera.position, at)) sighted = mark.id;
      }
    }
    if (!sighted || sighted !== this.sighting.id) {
      this.sighting.id = sighted;
      this.sighting.seconds = 0;
    } else if ((this.sighting.seconds += dt) >= SIGHT_SECONDS) this.record(sighted, { scoped: true, torch: false, night: tod.night });
  }

  private record(markId: string, context: SeeContext) {
    const outcome = seeMark(this.save, markId, context);
    if (!outcome.ok) return;
    this.save = outcome.save;
    this.sighting = { id: '', seconds: 0 };
    const seen = this.save.marks.length;
    this.fanfare();
    this.changed();
    // the fifth ends the chapter: its page says where the chest is
    if (seen >= MARKS.length) this.journal.openPage(this.logEntry(MARKS_AT));
    else this.journal.announce("You found one of the captain's marks!", `${seen} of ${MARKS.length} seen. Its picture is in your bag.`);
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
  private act(step: StoryStep, facing: number, pick?: number, code?: number[]) {
    const outcome = actStep(this.save, step.id, { night: this.d.tod.night, facing, pick, code });
    if (outcome.message === 'chooseLock' && step.lock) {
      this.journal.openLock(this.lockView(step.lock), (set) => this.act(step, facing, undefined, set));
      return;
    }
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
    this.fanfare();
    this.changed();
    // the page the step earned, in front of the player to read
    this.journal.openPage(this.logEntry(STEPS.indexOf(step)));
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

  // ---- the ship's thread

  private openThreadPage(page: ThreadPage) {
    this.journal.openPage({ title: page.title, text: page.text, clue: null, signs: null }, page.heading);
  }

  /** read again, from the questions page, a thread thing: what the crew or the keeper left, the confession, the slate, the note, the whistle, the seal's answer */
  private read(id: string) {
    const page = threadPage(this.save, id);
    if (page) this.openThreadPage(page);
  }

  /**
   * Ring the ship's bell. Until all four of the crew's things are found, and again once it has given up the
   * confession, it only tolls. In between it opens its page: each tap rings that many bells, and the fourth tries
   * the order.
   */
  private ring(code?: number[]) {
    const outcome = ringBell(this.save, code);
    if (outcome.choose) {
      const easy = this.save.difficulty === 'easy';
      this.journal.openLock({
        kind: 'bell', title: "The ship's bell", choices: BELL_CHOICES, slots: BELL_CHOICES.length, letters: false, answer: null, pictures: null, lines: bellLines(this.save),
        sub: easy ? 'Ring the four watches in order. Tap how many bells each sailor rang, first watch first.' : 'Ring the four watches in order. Work out who kept each watch: the first is the sailor nobody woke.',
      }, (set) => this.ring(set), (count) => this.toll(count));
      return;
    }
    if (!outcome.ok) {
      // (a wrong order has already been rung, tap by tap)
      if (!code) this.toll(1);
      this.journal.tell(outcome.line);
      return;
    }
    this.save = outcome.save;
    this.fanfare();
    this.changed();
    const page = threadPage(this.save, outcome.gave[0]);
    if (page) this.openThreadPage(page);
  }

  // ---- the keeper's thread

  /** read the slate by the keeper's house: the first read puts its line of the tide table in the bag */
  private readSlate() {
    const outcome = readSlate(this.save);
    if (outcome.gave.length) {
      this.save = outcome.save;
      this.fanfare();
      this.changed();
    }
    this.openThreadPage(outcome.page);
  }

  /**
   * Read the tide post. It always tells the part of the day and its mark. With the whole table known it opens its
   * page, which asks what part of the day to wait for; a wait moves the clock as a rest on a bench does, and at low
   * water the tin box gives up the keeper's last note.
   */
  private readPost(wait?: number) {
    const { tod, sky, scene } = this.d;
    const outcome = readPost(this.save, tod.hour, wait);
    if (outcome.choose) {
      const easy = this.save.difficulty === 'easy';
      this.journal.openLock({
        kind: 'tide', title: 'The tide post', choices: POST_CHOICES, slots: 1, letters: false, answer: null, pictures: null, lines: postLines(this.save), labels: TIDE_PARTS.map((part) => part.name),
        sub: easy ? `${outcome.line} The tin box opens when the water is at its lowest. Wait here until:` : `${outcome.line} The tin box opens at mark 1. Work out when that is, and wait here until:`,
      }, ([part]) => this.readPost(part));
      return;
    }
    if (outcome.hour !== null) {
      tod.setHour(outcome.hour);
      sky.update(0, scene, true);
      this.landmarks.setTide(tideMark(this.save.seed, tod.hour));
    }
    if (!outcome.ok) {
      this.journal.tell(outcome.line);
      return;
    }
    this.save = outcome.save;
    this.fanfare();
    this.changed();
    const page = threadPage(this.save, outcome.gave[0]);
    if (page) this.openThreadPage(page);
  }

  /**
   * Take the raft into the sea cave, or (`wait`) wait at its mouth for low water. At any other water the cave says
   * why not; someone with the keeper's last note is asked whether to wait, and a wait moves the clock as the tide
   * post's does. At low water the seal coat is found, once, and its page opens.
   */
  private enter(wait = false) {
    const { tod, sky, scene } = this.d;
    const outcome = enterCave(this.save, { riding: this.sailing, hour: tod.hour }, wait);
    if (outcome.offerWait) {
      this.journal.openLock({
        kind: 'choice', title: 'The sea cave', choices: [0, 1], slots: 1, letters: false, answer: null, pictures: null, labels: WAIT_CHOICES,
        sub: `${outcome.line} ${CAVE_LINES.ask}`,
      }, ([picked]) => {
        if (picked === 0) this.enter(true);
      });
      return;
    }
    if (outcome.hour !== null) {
      tod.setHour(outcome.hour);
      sky.update(0, scene, true);
      this.landmarks.setTide(tideMark(this.save.seed, tod.hour));
    }
    if (!outcome.ok) {
      this.journal.tell(outcome.line);
      return;
    }
    this.save = outcome.save;
    this.fanfare();
    this.changed();
    this.read(outcome.gave[0]);
  }

  // ---- the follower's thread

  /**
   * Play the bone whistle from the flat rock. Without the whistle the rock is only looked at. With it the rock opens
   * the tune's page: each tap sounds that hole's note, and the fourth tries the tune. The right tune, played by
   * someone who has read both halves of it, brings the seal; the first time, that gives her answer, and her page
   * opens when she has come up the sand (follow).
   */
  private blow(notes?: number[]) {
    const outcome = blowWhistle(this.save, notes);
    if (outcome.choose) {
      const easy = this.save.difficulty === 'easy';
      this.journal.openLock({
        kind: 'whistle', title: 'The bone whistle', choices: HOLES, slots: HOLES.length, letters: false, answer: null, pictures: null, lines: whistleLines(this.save),
        sub: easy ? 'Play the four notes of her tune in order. Tap a hole to play its note.' : 'Play the four notes of her tune in order. Work out each note from the one before it.',
      }, (set) => this.blow(set), (hole) => this.toot(hole));
      return;
    }
    if (!outcome.ok) {
      this.journal.tell(outcome.line);
      return;
    }
    this.sealCalled = true;
    if (outcome.gave.length) {
      this.save = outcome.save;
      this.fanfare();
      this.changed();
      // with no seal to come, her page opens at the tune
      if (!this.d.seal) return this.read(outcome.gave[0]);
      this.answerDue = true;
    } else if (!this.d.seal && choiceOffered(this.save, true)) {
      // with no seal to land, the tune itself asks about the coat
      return this.offerCoat();
    }
    this.journal.tell(this.d.seal && this.sealState.mode === 'ashore' ? WHISTLE_LINES.here : outcome.line);
  }

  /** one note of the whistle: a clear tone with a breath of the octave above, higher for a higher hole */
  private toot(hole: number) {
    this.toots += 1;
    const pitch = [587, 698, 784, 932][hole - 1] ?? 587;
    this.blip(pitch, 0, 0.5, 0.09);
    this.blip(pitch * 2, 0, 0.3, 0.02);
  }

  /** `count` strokes of the bell, one after another: each a low note and two fainter, higher partials that die away */
  private toll(count: number) {
    this.strokes += count;
    for (let stroke = 0; stroke < count; stroke++) {
      const at = stroke * 0.55;
      this.blip(392, at, 1.6, 0.1);
      this.blip(392 * 2.4, at, 0.9, 0.035);
      this.blip(392 * 3.76, at, 0.5, 0.02);
    }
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
