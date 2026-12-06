/**
 * The raft: a log hull that floats on the sea, is steered like walking, and carries the player. It is only ever on
 * open water (voyage.ts isSea), clear of jetties, piles, rocks and boats, so it cannot run aground or get stuck: any
 * move that would break that is simply not made.
 *
 * Built once (the boot-time shader priming covers it); with no raft afloat it waits far under the ground.
 */
import * as THREE from 'three/webgpu';
import type { Colliders } from '../world/Colliders';
import { KitBuilder, box, cylinder, flat, pbr } from '../world/kit';
import { RAFT_RADIUS, isSea } from './voyage';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** where the raft waits when nobody has one (still drawn, so its shaders are ready) */
const PARKED = -200;
/** the deck (the tops of the logs) above the waterline, m */
const DECK = 0.16;
/** how fast the raft turns toward where it is steered (rad/s), speeds up and slows down (m/s2) */
const TURN = 1.9, GAIN = 4, BRAKE = 6;
/** how close the raft may come to a moored boat's hull, m */
const BOAT_CLEAR = 0.3;
/** half the width and half the length of a village boat, m (Village.ts) */
const BOAT_HALF = { x: 0.75, z: 3.1 };
/** the ways tried when the way ahead is shut, radians off the heading */
const SLIDE = [0, 0.5, -0.5, 1, -1, 1.4, -1.4];
/** the rim points checked besides the centre */
const RIM = Array.from({ length: 8 }, (_, i) => [Math.sin((i / 8) * Math.PI * 2), Math.cos((i / 8) * Math.PI * 2)] as const);

export interface RaftWorld {
  /** terrain height (the sea bed, under water) */
  bed(x: number, z: number): number;
  waterLevel(x: number, z: number): number;
  colliders: Colliders;
  boats: readonly { x: number; z: number; rot: number; moored: boolean }[];
  /** the height of the sea surface where the raft is */
  sea(x: number, z: number): number;
}

export class Raft {
  readonly group = new THREE.Group();
  private sailGroup = new THREE.Group();
  x = 0;
  z = 0;
  /** compass heading, radians: 0 = north (-z), a quarter turn = east (+x) */
  heading = 0;
  speed = 0;
  /** in the water somewhere (false: nobody has a raft) */
  afloat = false;
  /** the height the rider's feet stand at */
  deckY = DECK;
  private clock = 0;

  constructor(private world: RaftWorld) {
    this.group.name = 'raft';
    const hull = new KitBuilder(), rig = new KitBuilder();
    const logs = pbr('wood'), planks = pbr('planks'), cloth = flat([0.9, 0.86, 0.74], 0.95), rope = flat([0.55, 0.43, 0.26], 0.95);
    for (let i = 0; i < 6; i++) {
      const across = (i - 2.5) * 0.36;
      hull.add(logs, cylinder(0.17, 0.19, 2.5 + (i % 2) * 0.2, V(across, -0.02, (i % 3) * 0.05 - 0.05), [Math.PI / 2, 0, 0], 8, 1.2, 0.85 + (i % 2) * 0.1));
    }
    for (const along of [-0.85, 0.85]) {
      hull.add(planks, box(2.15, 0.06, 0.22, V(0, DECK + 0.01, along), [0, 0, 0], 1));
      for (const across of [-0.9, 0, 0.9]) hull.add(rope, box(0.07, 0.09, 0.26, V(across, DECK + 0.02, along)));
    }
    hull.build(this.group, { castShadow: true });
    rig.add(logs, cylinder(0.045, 0.06, 2.9, V(0, DECK + 1.45, -0.55), [0, 0, 0], 6, 1, 0.8));
    rig.add(logs, cylinder(0.03, 0.03, 1.9, V(0, DECK + 2.7, -0.55), [0, 0, Math.PI / 2], 6, 1, 0.8));
    rig.add(cloth, box(1.8, 1.9, 0.03, V(0, DECK + 1.72, -0.6)));
    rig.build(this.sailGroup, { castShadow: true });
    this.group.add(this.sailGroup);
    this.rig(false);
    this.put(null);
  }

  /** the mast and sail, up or (too small to see, still drawn) not */
  rig(up: boolean) {
    this.sailGroup.scale.setScalar(up ? 1 : 1e-3);
  }

  /** float at a pose (x, z, heading), or with null wait out of sight */
  put(pose: readonly [number, number, number] | null) {
    this.afloat = pose !== null;
    this.speed = 0;
    if (pose) [this.x, this.z, this.heading] = pose;
    this.settle(0);
  }

  /** the raft may float with its middle here: open sea under all of it, nothing solid in it, no deck over it */
  canFloat(x: number, z: number) {
    const { bed, waterLevel, colliders } = this.world;
    if (!isSea(bed(x, z), waterLevel(x, z), x, z) || colliders.surfaceAt(x, z, 1e9)) return false;
    for (const [sx, sz] of RIM) {
      const px = x + sx * RAFT_RADIUS, pz = z + sz * RAFT_RADIUS;
      if (!isSea(bed(px, pz), waterLevel(px, pz), px, pz) || colliders.surfaceAt(px, pz, 1e9)) return false;
    }
    if (colliders.overlaps(x, -0.3, z, RAFT_RADIUS)) return false;
    return this.boatGap(x, z) >= RAFT_RADIUS + BOAT_CLEAR;
  }

  /** distance from a point to the nearest moored boat's hull (moored boats have no collider of their own) */
  boatGap(x: number, z: number) {
    let gap = Infinity;
    for (const boat of this.world.boats) {
      if (!boat.moored) continue;
      const c = Math.cos(-boat.rot), s = Math.sin(-boat.rot);
      const dx = x - boat.x, dz = z - boat.z;
      const lx = dx * c + dz * s, lz = -dx * s + dz * c;
      gap = Math.min(gap, Math.hypot(Math.max(0, Math.abs(lx) - BOAT_HALF.x), Math.max(0, Math.abs(lz) - BOAT_HALF.z)));
    }
    return gap;
  }

  /** the nearest place to (x, z) where the raft may float, searching outward to `reach` metres; null when there is none */
  nearestFloat(x: number, z: number, reach = 30): [number, number] | null {
    if (this.canFloat(x, z)) return [x, z];
    for (let radius = 1; radius <= reach; radius += 1) {
      for (let i = 0; i < 16; i++) {
        const angle = (i / 16) * Math.PI * 2;
        const px = x + Math.sin(angle) * radius, pz = z - Math.cos(angle) * radius;
        if (this.canFloat(px, pz)) return [px, pz];
      }
    }
    return null;
  }

  /**
   * Steer: `moveX`, `moveY` are the stick (right, ahead) seen from `yaw`. The raft turns toward the wish and runs
   * ahead; a move into anything is not made (it slides past if there is a way round, else it stops).
   */
  steer(dt: number, moveX: number, moveY: number, yaw: number, topSpeed: number) {
    const push = Math.min(1, Math.hypot(moveX, moveY));
    let want = 0;
    if (push > 0.1) {
      const wishX = Math.sin(yaw) * moveY + Math.cos(yaw) * moveX, wishZ = -Math.cos(yaw) * moveY + Math.sin(yaw) * moveX;
      const wish = Math.atan2(wishX, -wishZ);
      const off = Math.atan2(Math.sin(wish - this.heading), Math.cos(wish - this.heading));
      this.heading += THREE.MathUtils.clamp(off, -TURN * dt, TURN * dt);
      // full ahead once it points the way it is steered
      want = push * topSpeed * Math.max(0, Math.cos(off));
    }
    this.speed += THREE.MathUtils.clamp(want - this.speed, -BRAKE * dt, GAIN * dt);
    if (this.speed < 1e-4) return;
    // straight ahead if it can; else the nearest way round (along a shore, past a post), slower the more it turns
    for (const aside of SLIDE) {
      const way = this.heading + aside, far = this.speed * dt * Math.cos(aside);
      const x = this.x + Math.sin(way) * far, z = this.z - Math.cos(way) * far;
      if (!this.canFloat(x, z)) continue;
      this.x = x;
      this.z = z;
      return;
    }
    this.speed = 0;
  }

  /** ride the water: every frame, steered or not */
  settle(dt: number) {
    this.clock += dt;
    if (!this.afloat) {
      this.group.position.set(0, PARKED, 0);
      return;
    }
    const t = this.clock;
    const y = this.world.sea(this.x, this.z) + Math.sin(t * 1.3) * 0.015;
    this.deckY = y + DECK;
    this.group.position.set(this.x, y, this.z);
    this.group.rotation.set(Math.sin(t * 1.1) * 0.02, -this.heading, Math.sin(t * 1.7 + 1) * 0.025, 'YXZ');
  }
}
