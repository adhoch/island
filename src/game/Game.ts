/**
 * The weapon hunt: the items of items.ts hidden round the island, each bobbing over a glowing ring until the player
 * walks up and picks it up (E, or the Grab button on touch). Found items go in the bag (J / Bag), where a tap puts
 * one in the hero's right hand. A soft beep gets faster as an unfound item gets nearer. Progress is saved.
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
import { ITEMS, type ItemDef, type HideSpot } from './items';
import { buildPlaceholder } from './placeholders';
import { Journal } from './Journal';
import { freshSave, loadSave, storeSave, rng, type SaveData } from './Save';

/** how close (m) the player must be to pick an item up, and how far away the beeps start */
const REACH = 2.6;
const HEAR = 160;
/** hidden items are drawn bigger than life so they read from across a beach */
const SHOW_SCALE = 2.4;
/** brightness of the ring and light shaft (the scene is exposed for a sunlit beach, so 1 would look grey) */
const BEACON = 5;
/** height (m) of the light shaft: taller than the jungle canopy, so it shows from a hill or across the bay */
const SHAFT = 45;

export interface GameDeps {
  scene: THREE.Scene;
  camera: THREE.Camera;
  hf: Heightfield;
  colliders: Colliders;
  player: Player;
  input: Input;
  audio: AudioSystem;
}

interface Pickup {
  def: ItemDef;
  spot: HideSpot;
  group: THREE.Group;
  item: THREE.Group;
  ring: THREE.Mesh;
  phase: number;
}

export class Game {
  private save: SaveData;
  private pickups: Pickup[] = [];
  private world = new THREE.Group();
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
    });
    this.save = loadSave();
    // an item that no longer exists (the list was edited) is simply forgotten
    this.save.found = this.save.found.filter((id) => ITEMS.some((i) => i.id === id));
    this.attachHand();
    this.hide();
    this.equip(this.save.equipped, false);
    this.changed(false);
  }

  /** per frame. `playing` is false in photo mode: the hunt pauses and hides its prompt */
  update(dt: number, t: number, playing: boolean) {
    const { input, player } = this.d;
    this.journal.update(dt);
    if (input.hit('KeyJ')) this.journal.toggle();
    let near: Pickup | null = null;
    let nearD = Infinity;
    for (const p of this.pickups) {
      p.item.rotation.y = t * 1.4 + p.phase;
      p.item.position.y = Math.sin(t * 2 + p.phase) * 0.12;
      const pulse = 1 + Math.sin(t * 3 + p.phase) * 0.12;
      p.ring.scale.set(pulse, pulse, 1);
      const dx = p.group.position.x - player.pos.x, dz = p.group.position.z - player.pos.z, dy = p.group.position.y - player.pos.y;
      // (height counts for less: an item bobbing a metre up is still within reach)
      const dist = Math.hypot(dx, dz, dy * 0.5);
      if (dist < nearD) {
        nearD = dist;
        near = p;
      }
    }
    const can = playing && !this.journal.open && near !== null && nearD < REACH;
    this.journal.setPrompt(can ? near!.def.name : null, this.touch());
    // the helper arrow: which way the nearest hidden item lies, relative to where the camera looks
    if (playing && this.save.finder && near && !this.journal.open) {
      this.d.camera.getWorldDirection(this.fwd);
      const dx = near.group.position.x - player.pos.x, dz = near.group.position.z - player.pos.z;
      const fx = this.fwd.x, fz = this.fwd.z;
      this.journal.setHelper(Math.atan2(dx * -fz + dz * fx, dx * fx + dz * fz), Math.hypot(dx, dz));
    } else this.journal.setHelper(null, 0);
    if (can && input.hit('KeyE')) this.collect(near!);
    else if (playing && this.save.finder && near) this.finder(dt, nearD);
  }

  /** on a touch screen the labels name the on-screen buttons, not keys */
  private touch() {
    return this.d.input.touch.active || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  }

  /** for the test harness and the console */
  state() {
    return {
      found: [...this.save.found],
      equipped: this.save.equipped,
      hidden: this.pickups.map((p) => ({ id: p.def.id, x: p.group.position.x, y: p.group.position.y, z: p.group.position.z })),
    };
  }

  /** tune how the held item sits in the hand, from the console: __island.game.grip(x, y, z, rx, ry, rz) */
  grip(x: number, y: number, z: number, rx: number, ry: number, rz: number) {
    if (!this.held) return 'hold something first';
    this.held.position.set(x, y, z);
    this.held.rotation.set(rx, ry, rz);
    return `grip: { pos: [${x}, ${y}, ${z}], rot: [${rx}, ${ry}, ${rz}] }`;
  }

  newHunt() {
    const finder = this.save.finder;
    this.save = { ...freshSave(), finder };
    this.equip(null, false);
    this.hide();
    this.changed();
    this.journal.toggle(false);
  }

  // ---- hiding

  /** (re)place every unfound item at the spot this hunt's seed gives it */
  private hide() {
    this.world.clear();
    this.pickups = [];
    const rand = rng(this.save.seed);
    for (const def of ITEMS) {
      // (drawn for every item, found or not, so finding one never moves another)
      const spot = def.spots[Math.floor(rand() * def.spots.length)];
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

  /** the placeholder at once; the real model in its place when a GLB is named and arrives */
  private visual(def: ItemDef) {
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
      }, (e) => console.warn(`hunt: ${def.model} did not load, keeping the placeholder`, e));
    }
    return g;
  }

  // ---- finding

  private collect(p: Pickup) {
    this.world.remove(p.group);
    this.pickups = this.pickups.filter((q) => q !== p);
    this.save.found.push(p.def.id);
    this.equip(p.def.id, false);
    this.journal.celebrate(p.def.name, ITEMS.length - this.save.found.length);
    this.fanfare();
    this.changed();
  }

  private equip(id: string | null, store = true) {
    const def = id && this.save.found.includes(id) ? ITEMS.find((i) => i.id === id) : undefined;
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
    if (store) storeSave(this.save);
    const picked = new Map<string, HideSpot>();
    const rand = rng(this.save.seed);
    for (const def of ITEMS) picked.set(def.id, def.spots[Math.floor(rand() * def.spots.length)]);
    this.journal.render(
      ITEMS.map((def) => ({ def, found: this.save.found.includes(def.id), equipped: this.save.equipped === def.id, clue: picked.get(def.id)?.clue ?? '' })),
      this.save.finder,
      this.touch(),
    );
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
