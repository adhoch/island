/**
 * The places the keeper's log leads to, built once from the building kit: two carved marker stones, the sea chest in
 * the village's open house, the signal stand on the north cliffs, the shelf with the keeper's book and the lamp dial
 * in the lighthouse watch room, the captain's driftwood shelter on the skerry, and two benches to rest on. And for the
 * raft and the captain's marks: mooring posts, the captain's chest, three far marks on boards and two near marks in
 * a paint that only torchlight shows.
 *
 * Everything is made in the constructor and never again, so the boot-time shader priming covers it, and nothing here
 * is a light: the dial's glow is an emissive material.
 */
import * as THREE from 'three/webgpu';
import type { Heightfield } from '../world/Heightfield';
import type { Colliders } from '../world/Colliders';
import type { Lighthouse } from '../world/Lighthouse';
import { KitBuilder, box, cylinder, flat, pbr } from '../world/kit';
import { LIGHTHOUSE } from '../world/layout';
import { PLACES, RESTS, type V2 } from './story';
import { CHEST, MARKS, MOORINGS } from './voyage';
import { BELL } from './thread';
import { POST, SLATE } from './keeper';
import { ROCK } from './follower';
import { CAVE, CAVE_BLOCKS, CAVE_WATER, cavePoint } from './cave';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** how far the watch-room shelf's middle stands from the tower's axis (the wall is at 1.7 m) */
const SHELF_RADIUS = 1.52;

export class Landmarks {
  readonly group = new THREE.Group();
  /** where the player uses each landmark: by place id (story.ts PLACES) and rest id (RESTS) */
  readonly points = new Map<string, THREE.Vector3>();
  private kit = new KitBuilder();
  /** the tide post's pointer: the one landmark that moves (see setTide) */
  private pointerKit = new KitBuilder();
  private tidePointer = new THREE.Group();
  /** the water in the sea cave's mouth: it rises and falls with the pointer (see setTide) */
  private caveKit = new KitBuilder();
  private caveWater = new THREE.Group();
  /** the height above the sea of the pointer at mark 1, and how far apart the marks are */
  private pointerBase = 0;
  static readonly MARK_STEP = 0.34;
  private stone = pbr('stone');
  private wood = pbr('wood');
  private planks = pbr('planks');
  private grey = pbr('planks_grey');
  private iron = pbr('rust');
  private brass = flat([0.79, 0.64, 0.23], 0.3, 0.9);
  private dark = flat([0.1, 0.08, 0.06], 0.9);
  private paper = flat([0.94, 0.89, 0.75], 0.9);
  private red = flat([0.72, 0.1, 0.07], 0.8);
  /** the near marks' paint: nothing by day, glowing by torchlight (see lightMarks) */
  private paint = new THREE.MeshBasicNodeMaterial();

  constructor(private hf: Heightfield, private colliders: Colliders, lighthouse: Lighthouse) {
    this.group.name = 'landmarks';
    this.markerStone('stone1', PLACES.stone1.at, 0.5);
    this.markerStone('stone2', PLACES.stone2.at, -0.9);
    this.seaChest('chest', PLACES.chest.at);
    this.signalStand(PLACES.signalStand.at);
    this.shelter(PLACES.shelter.at);
    this.bench(RESTS[0].id, RESTS[0].at, 0.4);
    this.bench(RESTS[1].id, RESTS[1].at, -0.8);
    this.watchRoom(lighthouse);
    for (const mooring of MOORINGS) this.mooringPost(mooring.id, mooring.at);
    this.seaChest('captainChest', CHEST.at);
    this.shipBell(BELL.at);
    this.slate(SLATE.at, lighthouse);
    this.tidePost(POST.at);
    this.sealRock(ROCK.at);
    this.seaCave();
    this.paint.transparent = true;
    this.paint.depthWrite = false;
    this.paint.fog = false;
    this.paint.polygonOffset = true;
    this.paint.polygonOffsetFactor = -2;
    this.paint.polygonOffsetUnits = -4;
    this.lightMarks(0);
    this.marks(lighthouse);
    this.kit.build(this.group);
    this.pointerKit.build(this.tidePointer);
    this.group.add(this.tidePointer);
    this.caveKit.build(this.caveWater);
    this.group.add(this.caveWater);
  }

  /** the ground, or the deck or floor standing on it */
  private ground(x: number, z: number) {
    const terrain = this.hf.height(x, z);
    return Math.max(terrain, this.colliders.surfaceAt(x, z, terrain + 2.5)?.y ?? -1e9);
  }

  /** a leaning slab with a dark panel of signs cut into its face */
  private markerStone(id: string, [x, z]: V2, turn: number) {
    const y = this.ground(x, z);
    this.kit.add(this.stone, box(0.75, 1.7, 0.38, V(x, y + 0.75, z), [0.06, turn, 0.04], 1.2));
    this.kit.add(this.stone, box(1.1, 0.25, 0.7, V(x, y + 0.05, z), [0, turn, 0], 1.2, 0.8));
    this.kit.add(this.dark, box(0.5, 0.7, 0.02, V(x + Math.sin(turn) * 0.2, y + 1.05, z + Math.cos(turn) * 0.2), [0.06, turn, 0.04]));
    this.colliders.circle(x, z, 0.5, y - 1, y + 1.7);
    this.points.set(id, V(x, y, z));
  }

  private seaChest(id: string, [x, z]: V2) {
    const y = this.ground(x, z);
    this.kit.add(this.planks, box(0.95, 0.5, 0.55, V(x, y + 0.25, z), [0, 0.3, 0], 1));
    this.kit.add(this.planks, cylinder(0.275, 0.275, 0.95, V(x, y + 0.5, z), [0, 0.3, Math.PI / 2], 10, 1, 0.85));
    for (const along of [-0.34, 0.34]) this.kit.add(this.iron, box(0.06, 0.56, 0.58, V(x + Math.cos(0.3) * along, y + 0.27, z - Math.sin(0.3) * along), [0, 0.3, 0], 1));
    this.kit.add(this.brass, box(0.1, 0.12, 0.04, V(x + Math.sin(0.3) * 0.28, y + 0.42, z + Math.cos(0.3) * 0.28), [0, 0.3, 0]));
    this.colliders.box(x, z, 0.5, 0.3, -0.3, y - 1, y + 0.8);
    this.points.set(id, V(x, y, z));
  }

  /** a stone plinth with an iron post and an empty bracket: the lens rested here */
  private signalStand([x, z]: V2) {
    const y = this.ground(x, z);
    this.kit.add(this.stone, cylinder(0.42, 0.55, 0.9, V(x, y + 0.45, z), [0, 0, 0], 8, 1.2));
    this.kit.add(this.iron, cylinder(0.035, 0.035, 0.7, V(x, y + 1.25, z), [0, 0, 0], 6));
    this.kit.add(this.brass, cylinder(0.16, 0.16, 0.04, V(x, y + 1.62, z), [Math.PI / 2, 0, 0], 12));
    this.colliders.circle(x, z, 0.6, y - 1, y + 1.7);
    this.points.set('signalStand', V(x, y, z));
  }

  /** the ship's bell, hung from a beam between two posts on the cliff top */
  private shipBell([x, z]: V2) {
    const y = this.ground(x, z);
    for (const side of [-0.65, 0.65]) {
      this.kit.add(this.wood, cylinder(0.07, 0.09, 2.3, V(x + side, y + 1.05, z), [0, 0, 0], 8, 1, 0.8));
      this.colliders.circle(x + side, z, 0.12, y - 1, y + 2.2);
    }
    this.kit.add(this.wood, box(1.6, 0.12, 0.14, V(x, y + 2.12, z), [0, 0, 0], 1));
    this.kit.add(this.iron, cylinder(0.02, 0.02, 0.22, V(x, y + 1.96, z), [0, 0, 0], 6));
    this.kit.add(this.brass, cylinder(0.11, 0.24, 0.36, V(x, y + 1.68, z), [0, 0, 0], 12));
    this.kit.add(this.brass, cylinder(0.25, 0.25, 0.035, V(x, y + 1.5, z), [0, 0, 0], 12));
    this.kit.add(this.iron, cylinder(0.035, 0.035, 0.12, V(x, y + 1.44, z), [0, 0, 0], 6));
    this.colliders.circle(x, z, 0.3, y - 1, y + 2.2);
    this.points.set('bell', V(x, y, z));
  }

  /** the keeper's slate: a dark board with chalk lines, on a short post beside the keeper's house, facing the tower */
  private slate([x, z]: V2, lighthouse: Lighthouse) {
    const y = this.ground(x, z);
    const turn = Math.atan2(lighthouse.lampPos.x - x, lighthouse.lampPos.z - z);
    const fx = Math.sin(turn), fz = Math.cos(turn);
    this.kit.add(this.wood, cylinder(0.05, 0.06, 1.3, V(x, y + 0.55, z), [0, 0, 0], 6, 1, 0.8));
    this.kit.add(this.dark, box(0.62, 0.46, 0.04, V(x + fx * 0.07, y + 1.2, z + fz * 0.07), [0, turn, 0]));
    for (const [up, width] of [[0.12, 0.44], [0.02, 0.36], [-0.1, 0.48]]) this.kit.add(this.paper, box(width, 0.022, 0.01, V(x + fx * 0.095, y + 1.2 + up, z + fz * 0.095), [0, turn, 0]));
    this.colliders.circle(x, z, 0.14, y - 1, y + 1.5);
    this.points.set('slate', V(x, y, z));
  }

  /**
   * The keeper's tide post on the west beach: a tall post with a board of four marks (one to four studs, lowest at
   * the bottom), a brass pointer that stands at the mark for the hour, and a tin box clamped under the lowest mark.
   * The board faces east, up the beach, where the walk from the lighthouse comes down.
   */
  private tidePost([x, z]: V2) {
    const y = this.ground(x, z);
    const step = Landmarks.MARK_STEP, first = y + 1.0;
    this.kit.add(this.wood, cylinder(0.09, 0.12, 3.1, V(x, y + 1.25, z), [0, 0, 0], 8, 1, 0.8));
    this.kit.add(this.grey, box(0.05, 1.5, 0.34, V(x + 0.12, first + step * 1.5, z), [0, 0, 0], 1));
    for (let mark = 0; mark < 4; mark++) {
      this.kit.add(this.paper, box(0.012, 0.02, 0.3, V(x + 0.148, first + step * mark - 0.07, z), [0, 0, 0]));
      for (let stud = 0; stud <= mark; stud++) this.kit.add(this.paper, box(0.014, 0.04, 0.04, V(x + 0.15, first + step * mark + 0.02, z + 0.12 - stud * 0.065), [0, 0, 0]));
    }
    this.kit.add(this.iron, box(0.16, 0.16, 0.22, V(x + 0.2, first - 0.28, z), [0, 0, 0], 1));
    // the pointer: an arm across the board and a block riding the board's edge, built at the lowest mark
    this.pointerKit.add(this.brass, box(0.03, 0.035, 0.44, V(x + 0.17, first + 0.02, z), [0, 0, 0]));
    this.pointerKit.add(this.brass, box(0.07, 0.09, 0.06, V(x + 0.15, first + 0.02, z - 0.2), [0, 0, 0]));
    this.pointerBase = first + 0.02;
    this.colliders.circle(x, z, 0.24, y - 1, y + 2.8);
    this.points.set('tidePost', V(x, y, z));
  }

  /** the flat rock at the waterline of the west beach, where the whistle is played: a low, wide stone with a step */
  private sealRock([x, z]: V2) {
    const y = Math.max(this.ground(x, z), 0);
    this.kit.add(this.stone, cylinder(0.95, 1.15, 0.5, V(x, y + 0.15, z), [0, 0.3, 0], 9, 1.5, 0.9));
    this.kit.add(this.stone, cylinder(0.5, 0.62, 0.3, V(x + 0.75, y + 0.02, z + 0.55), [0, 1.1, 0], 7, 1.5, 0.8));
    this.colliders.circle(x, z, 1.0, y - 1, y + 0.4);
    this.points.set('sealRock', V(x, y, z));
  }

  /**
   * The sea cave under the west cliffs (cave.ts): an arch of stone against the cliff, a dark inside that is solid
   * just behind the arch, and the water in the mouth, a dark slab with a pale line of foam along its top.
   */
  private seaCave() {
    for (const block of CAVE_BLOCKS) {
      const [x, z] = cavePoint(block.across, block.along);
      const height = block.top - block.bottom;
      this.kit.add(block.part === 'inside' ? this.dark : this.stone, box(block.width, height, block.depth, V(x, block.bottom + height / 2, z), [0, CAVE.out, 0], 2.5));
      this.colliders.box(x, z, block.width / 2, block.depth / 2, -CAVE.out, block.bottom, block.top);
    }
    const [x, z] = cavePoint(0, CAVE_WATER.along);
    const deep = 3;
    this.caveKit.add(this.dark, box(CAVE_WATER.width, deep, CAVE_WATER.depth, V(x, CAVE_WATER.low - deep / 2, z), [0, CAVE.out, 0]));
    this.caveKit.add(this.paper, box(CAVE_WATER.width, 0.07, CAVE_WATER.depth + 0.04, V(x, CAVE_WATER.low, z), [0, CAVE.out, 0]));
    this.points.set('seaCave', V(CAVE.at[0], 0, CAVE.at[1]));
  }

  /** stand the tide post's pointer, and the water in the sea cave's mouth, at a water mark, 1 (the lowest) to 4 */
  setTide(mark: number) {
    this.tidePointer.position.y = (mark - 1) * Landmarks.MARK_STEP;
    this.caveWater.position.y = (mark - 1) * CAVE_WATER.step;
  }

  /** the height above the sea of the top of the water in the sea cave's mouth */
  get caveWaterHeight() {
    return CAVE_WATER.low + this.caveWater.position.y;
  }

  /** the height above the sea the pointer stands at */
  get pointerHeight() {
    return this.pointerBase + this.tidePointer.position.y;
  }

  /** a lean-to of grey driftwood over a sea locker */
  private shelter([x, z]: V2) {
    const y = this.ground(x, z);
    const posts: [number, number, number][] = [[-1.3, -0.9, 1.9], [1.3, -0.9, 1.9], [-1.3, 0.9, 1.2], [1.3, 0.9, 1.2]];
    for (const [px, pz, height] of posts) {
      this.kit.add(this.grey, cylinder(0.06, 0.08, height + 0.4, V(x + px, y + height / 2 - 0.2, z + pz), [0, 0, 0], 6, 1, 0.8));
      this.colliders.circle(x + px, z + pz, 0.1, y - 1, y + height);
    }
    this.kit.add(this.grey, box(3, 0.07, 2.2, V(x, y + 1.58, z), [-0.37, 0, 0], 1));
    this.kit.add(this.planks, box(0.9, 0.45, 0.5, V(x, y + 0.22, z - 0.5), [0, 0, 0], 1));
    this.kit.add(this.iron, box(0.94, 0.06, 0.54, V(x, y + 0.46, z - 0.5), [0, 0, 0], 1));
    this.colliders.box(x, z - 0.5, 0.47, 0.27, 0, y - 1, y + 0.6);
    this.points.set('shelter', V(x, y, z - 0.5));
  }

  /** a stout post at the water's edge with a turn of rope round it */
  private mooringPost(id: string, [x, z]: V2) {
    const y = Math.max(this.ground(x, z), 0);
    this.kit.add(this.wood, cylinder(0.1, 0.13, 2.4, V(x, y + 0.2, z), [0, 0, 0], 8, 1, 0.8));
    this.kit.add(this.paper, cylinder(0.15, 0.15, 0.16, V(x, y + 1.05, z), [0, 0, 0], 10));
    this.kit.add(this.red, cylinder(0.12, 0.12, 0.12, V(x, y + 1.42, z), [0, 0, 0], 8));
    this.colliders.circle(x, z, 0.16, y - 3, y + 1.5);
    this.points.set(id, V(x, y, z));
  }

  /** a white board with the mark's picture in red, on a post: seen from far off it is a speck, through the spyglass it is plain */
  private board(id: string, picture: string[], x: number, y: number, z: number, turn: number, post: number, size = 1.5, backed = false) {
    this.boards.set(id, { x: Math.sin(turn), z: Math.cos(turn), backed });
    if (post > 0) this.kit.add(this.wood, cylinder(0.06 * size, 0.08 * size, post, V(x, y - post / 2, z), [0, 0, 0], 6, 1, 0.8));
    this.kit.add(this.paper, box(size, size, 0.06, V(x, y, z), [0, turn, 0]));
    // (to the right as the board is looked at from in front, and up)
    const cell = (size * 0.92) / 5, rightX = Math.cos(turn), rightZ = -Math.sin(turn);
    this.picture(id, picture, this.red, (right, up) => box(cell, cell, 0.1, V(x + rightX * right * cell, y + up * cell, z + rightZ * right * cell), [0, turn, 0]));
    this.points.set(id, V(x, y, z));
  }

  /** a mark's picture: one small box for each lit cell. `cellBox` makes the cell `right` cells right and `up` cells up of the middle */
  private picture(id: string, picture: string[], material: THREE.Material, cellBox: (right: number, up: number) => THREE.BufferGeometry) {
    const built = picture.map((row, r) => [...row].map((cell, c) => {
      if (cell !== '#') return '.';
      this.kit.add(material, cellBox(c - 2, 2 - r));
      return '#';
    }).join(''));
    this.cells.set(id, built);
  }

  /** the picture each mark was built with, cell for cell (voyage.ts gives the same rows) */
  readonly cells = new Map<string, string[]>();

  /** which way each far mark's board faces (a unit vector on the ground); `backed`: something solid stands behind it, so only its front shows */
  readonly boards = new Map<string, { x: number; z: number; backed: boolean }>();

  /** the captain's five marks (voyage.ts MARKS): boards for the far ones, torch paint for the near ones */
  private marks(lighthouse: Lighthouse) {
    for (const mark of MARKS) {
      const [x, z] = mark.at;
      if (mark.id === 'towerMark') {
        // on the gallery rail, a quarter turn round from the gallery door (the west side is kept clear: the view of the stack)
        const angle = lighthouse.galleryDoorA + Math.PI / 2;
        const ux = Math.cos(angle), uz = Math.sin(angle);
        this.board(mark.id, mark.picture, x + ux * 3.3, lighthouse.galleryY + 2.1, z + uz * 3.3, Math.atan2(ux, uz), 2.1, 1.5, true);
      } else if (mark.kind === 'far') {
        const { size, seenFrom } = mark.board ?? { size: 1.5, seenFrom: [0, 0] as V2 };
        this.board(mark.id, mark.picture, x, this.hf.height(x, z) + mark.height, z, Math.atan2(seenFrom[0] - x, seenFrom[1] - z), Math.min(mark.height, 6), size);
      }
      else if (mark.id === 'houseMark') {
        const { at, out } = lighthouse.keeperWall;
        const face = V(at.x + out[0] * 0.03, at.y + 1.25, at.z + out[1] * 0.03);
        const turn = Math.atan2(out[0], out[1]);
        // on the wall, upright
        const cell = 0.17, rightX = Math.cos(turn), rightZ = -Math.sin(turn);
        this.picture(mark.id, mark.picture, this.paint, (right, up) => box(cell, cell, 0.02, V(face.x + rightX * right * cell, face.y + up * cell, face.z + rightZ * right * cell), [0, turn, 0]));
        this.points.set(mark.id, V(at.x + out[0] * 1.2, at.y - 0.35, at.z + out[1] * 1.2));
      } else {
        // painted on the deck (or the ground) underfoot
        const y = Math.max(this.hf.height(x, z), this.colliders.surfaceAt(x, z, 1e9)?.y ?? -1e9);
        // flat, its top to the north
        const cell = 0.19;
        this.picture(mark.id, mark.picture, this.paint, (right, up) => box(cell, 0.02, cell, V(x + right * cell, y + 0.02, z - up * cell), [0, 0, 0]));
        this.points.set(mark.id, V(x, y, z));
      }
    }
  }

  /** how brightly the near marks' paint shows: 0 by day and without the torch */
  lightMarks(level: number) {
    this.paint.opacity = level > 0 ? 1 : 0;
    this.paint.color.setRGB(1.0 * level, 0.72 * level, 0.3 * level);
  }

  private bench(id: string, [x, z]: V2, turn: number) {
    const y = this.ground(x, z);
    this.kit.add(this.planks, box(1.5, 0.06, 0.42, V(x, y + 0.45, z), [0, turn, 0], 1));
    for (const along of [-0.6, 0.6]) this.kit.add(this.wood, box(0.08, 0.45, 0.38, V(x + Math.cos(turn) * along, y + 0.22, z - Math.sin(turn) * along), [0, turn, 0], 1, 0.8));
    this.colliders.box(x, z, 0.75, 0.21, -turn, y - 1, y + 0.5);
    this.points.set(id, V(x, y, z));
  }

  /**
   * A shelf on the watch-room wall with the keeper's book on it and the brass lamp dial above. It is wall-mounted and
   * shallow, so it needs no collider, and it sits on solid floor clear of the gallery door, the hole in the floor and
   * the top of the stair.
   */
  private watchRoom(lighthouse: Lighthouse) {
    const [cx, cz] = LIGHTHOUSE.p;
    const y = lighthouse.galleryY;
    // the floor is solid from the stair's arrival round to the far edge of its hole, with the gallery door in the
    // middle of that arc: the shelf goes halfway between the door and the hole's far edge, away from the arrival
    const solidArc = Math.PI * 2 - lighthouse.holeA;
    const angle = lighthouse.galleryDoorA + solidArc / 4;
    const ux = Math.cos(angle), uz = Math.sin(angle);
    // the kit's boxes turn about y so that their own z axis lies along (sin t, cos t): this lays it along the radius
    const turn = Math.PI / 2 - angle;
    const x = cx + ux * SHELF_RADIUS, z = cz + uz * SHELF_RADIUS;
    this.kit.add(this.wood, box(0.7, 0.05, 0.3, V(x, y + 0.82, z), [0, turn, 0], 1));
    this.kit.add(this.paper, box(0.26, 0.05, 0.2, V(x - uz * 0.16, y + 0.87, z + ux * 0.16), [0, turn + 0.2, 0]));
    this.kit.add(this.dark, box(0.28, 0.02, 0.22, V(x - uz * 0.16, y + 0.855, z + ux * 0.16), [0, turn + 0.2, 0]));
    this.kit.add(this.brass, cylinder(0.13, 0.13, 0.05, V(x + uz * 0.16 + ux * 0.1, y + 0.98, z - ux * 0.16 + uz * 0.1), [Math.PI / 2, turn, 0], 16));
    this.kit.add(this.dark, cylinder(0.05, 0.05, 0.06, V(x + uz * 0.16 + ux * 0.1, y + 0.98, z - ux * 0.16 + uz * 0.1), [Math.PI / 2, turn, 0], 10));
    const point = V(cx + ux * (SHELF_RADIUS - 0.35), y, cz + uz * (SHELF_RADIUS - 0.35));
    this.points.set('logStand', point);
    this.points.set('dial', point);
  }
}
