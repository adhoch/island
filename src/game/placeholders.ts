/**
 * Stand-in models for the hidden items and everything made or given along the way, built from boxes, cylinders and
 * cones so the game is playable before any real art exists. Every builder returns a group whose handle sits at the origin and runs up +y, in metres: the same
 * convention a real GLB should be brought to (origin at the grip).
 */
import * as THREE from 'three/webgpu';

const mats = new Map<string, THREE.MeshStandardNodeMaterial>();
function mat(color: number, rough = 0.7, metal = 0) {
  const key = `${color}_${rough}_${metal}`;
  let m = mats.get(key);
  if (!m) {
    m = new THREE.MeshStandardNodeMaterial();
    m.color.set(color);
    m.roughness = rough;
    m.metalness = metal;
    mats.set(key, m);
  }
  return m;
}

const WOOD = 0x9a6a3a, DARK_WOOD = 0x6b4526, RED = 0xd6402f, GOLD = 0xf2c230, CREAM = 0xf3ead2, LEATHER = 0x4a3020;

function part(g: THREE.Group, geo: THREE.BufferGeometry, m: THREE.Material, pos: [number, number, number], rot: [number, number, number] = [0, 0, 0]) {
  const mesh = new THREE.Mesh(geo, m);
  mesh.position.set(...pos);
  mesh.rotation.set(...rot);
  mesh.castShadow = true;
  g.add(mesh);
  return mesh;
}
const cyl = (r: number, h: number, r2 = r) => new THREE.CylinderGeometry(r2, r, h, 10);
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

function slingshot() {
  const g = new THREE.Group();
  part(g, cyl(0.02, 0.17), mat(WOOD), [0, 0.02, 0]);
  part(g, cyl(0.022, 0.1), mat(LEATHER), [0, -0.01, 0]);
  for (const s of [-1, 1]) part(g, cyl(0.016, 0.16), mat(WOOD), [s * 0.045, 0.165, 0], [0, 0, -s * 0.55]);
  // the band, sagging back between the prongs, and its pouch
  for (const s of [-1, 1]) part(g, cyl(0.006, 0.12), mat(RED, 0.5), [s * 0.045, 0.22, -0.045], [1.1, 0, s * 0.6]);
  part(g, box(0.05, 0.035, 0.01), mat(LEATHER), [0, 0.2, -0.095]);
  return g;
}

function sword() {
  const g = new THREE.Group();
  part(g, cyl(0.02, 0.16), mat(LEATHER), [0, 0, 0]);
  part(g, new THREE.SphereGeometry(0.03, 10, 8), mat(DARK_WOOD), [0, -0.09, 0]);
  part(g, box(0.2, 0.035, 0.045), mat(DARK_WOOD), [0, 0.09, 0]);
  part(g, box(0.07, 0.58, 0.022), mat(WOOD, 0.6), [0, 0.4, 0]);
  // a blunt point
  part(g, box(0.05, 0.05, 0.022), mat(WOOD, 0.6), [0, 0.69, 0], [0, 0, Math.PI / 4]);
  return g;
}

function trident() {
  const g = new THREE.Group();
  const gold = mat(GOLD, 0.3, 0.9);
  part(g, cyl(0.018, 1.25), gold, [0, 0.3, 0]);
  part(g, cyl(0.022, 0.2), mat(LEATHER), [0, 0, 0]);
  part(g, box(0.26, 0.03, 0.03), gold, [0, 0.93, 0]);
  for (const x of [-0.12, 0, 0.12]) {
    const h = x === 0 ? 0.3 : 0.22;
    part(g, cyl(0.014, h), gold, [x, 0.93 + h / 2, 0]);
    part(g, new THREE.ConeGeometry(0.03, 0.09, 8), gold, [x, 0.93 + h + 0.045, 0]);
  }
  return g;
}

function boomerang() {
  const g = new THREE.Group();
  // two arms meeting at the grip end, 100 degrees apart
  for (const s of [-1, 1]) {
    const a = s * 0.87;
    const arm = new THREE.Group();
    arm.rotation.z = a;
    arm.position.set(0, 0.16, 0);
    part(arm, box(0.07, 0.3, 0.018), mat(WOOD, 0.55), [0, 0.13, 0]);
    part(arm, box(0.07, 0.07, 0.02), mat(RED, 0.5), [0, 0.3, 0]);
    part(arm, box(0.07, 0.018, 0.02), mat(CREAM, 0.5), [0, 0.2, 0]);
    g.add(arm);
  }
  part(g, cyl(0.035, 0.019), mat(WOOD, 0.55), [0, 0.16, 0], [Math.PI / 2, 0, 0]);
  part(g, box(0.05, 0.18, 0.018), mat(WOOD, 0.55), [0, 0.07, 0]);
  return g;
}

function bow() {
  const g = new THREE.Group();
  // the stave: an arc bulging forward (+z), grip at the origin, limbs up and down the y axis
  const R = 0.55, arc = 1.9;
  const stave = new THREE.Mesh(new THREE.TorusGeometry(R, 0.016, 8, 24, arc), mat(WOOD, 0.6));
  // the torus arc lies in xy from angle 0: centre it on +x, then swing +x round to +z
  stave.rotation.set(0, -Math.PI / 2, -arc / 2);
  stave.castShadow = true;
  const holder = new THREE.Group();
  holder.add(stave);
  holder.position.z = -R;
  g.add(holder);
  part(g, cyl(0.021, 0.14), mat(LEATHER), [0, 0, 0]);
  const half = R * Math.sin(arc / 2), back = -R * (1 - Math.cos(arc / 2));
  part(g, cyl(0.004, half * 2), mat(CREAM, 0.4), [0, 0, back]);
  return g;
}

const STONE = 0x8a8f94, STEEL = 0xc9ced6, PAPER = 0xefe2c0, INK = 0x3a2c1c, BRASS = 0xc9a23a, GLASS = 0xbfe6ee, SHELL = 0xf4d9c6, GREEN = 0x5f8f5a, RAG = 0x6f6a55;

function spear() {
  const g = new THREE.Group();
  part(g, cyl(0.017, 1.5), mat(WOOD), [0, 0.5, 0]);
  part(g, cyl(0.02, 0.1), mat(LEATHER), [0, 1.2, 0]);
  part(g, new THREE.ConeGeometry(0.045, 0.2, 6), mat(STONE, 0.5), [0, 1.35, 0]);
  return g;
}

function shield() {
  const g = new THREE.Group();
  // held by a strap behind the boss; the face looks forward (+z)
  part(g, new THREE.SphereGeometry(0.34, 14, 8, 0, Math.PI * 2, 0, 0.9), mat(GREEN, 0.6), [0, 0.1, -0.2], [Math.PI / 2, 0, 0]);
  part(g, new THREE.SphereGeometry(0.07, 10, 8), mat(DARK_WOOD), [0, 0.1, 0.13]);
  part(g, box(0.05, 0.2, 0.02), mat(LEATHER), [0, 0.1, -0.02]);
  return g;
}

function stick() {
  const g = new THREE.Group();
  part(g, cyl(0.016, 1.3, 0.011), mat(WOOD), [0, 0.5, 0]);
  return g;
}

function cord() {
  const g = new THREE.Group();
  for (let i = 0; i < 4; i++) part(g, new THREE.TorusGeometry(0.07, 0.012, 6, 14), mat(CREAM, 0.9), [0, 0.03 + i * 0.022, 0], [Math.PI / 2, 0, i]);
  return g;
}

function hook() {
  const g = new THREE.Group();
  part(g, cyl(0.008, 0.12), mat(SHELL, 0.3), [0, 0.07, 0]);
  part(g, new THREE.TorusGeometry(0.035, 0.008, 6, 12, Math.PI), mat(SHELL, 0.3), [0.035, 0.01, 0], [0, 0, Math.PI]);
  return g;
}

function arrow(g: THREE.Group, x: number, z: number, base: number) {
  part(g, cyl(0.006, 0.5), mat(WOOD), [x, base + 0.25, z]);
  part(g, box(0.04, 0.07, 0.004), mat(RED, 0.6), [x, base + 0.47, z]);
}

function quiver() {
  const g = new THREE.Group();
  part(g, cyl(0.05, 0.4, 0.06), mat(LEATHER), [0, 0.2, 0]);
  [[-0.02, 0.01], [0.02, 0.015], [0, -0.02]].forEach(([x, z]) => arrow(g, x, z, 0.1));
  return g;
}

function driftwood() {
  const g = new THREE.Group();
  part(g, cyl(0.03, 0.7, 0.02), mat(CREAM, 0.9), [0, 0.25, 0]);
  part(g, cyl(0.014, 0.2), mat(CREAM, 0.9), [0.06, 0.42, 0], [0, 0, -0.8]);
  return g;
}

function rag() {
  const g = new THREE.Group();
  part(g, box(0.2, 0.02, 0.16), mat(RAG, 0.95), [0, 0.02, 0], [0.1, 0.3, 0.05]);
  part(g, box(0.13, 0.02, 0.1), mat(RAG, 0.95), [0.03, 0.045, 0.02], [-0.15, -0.4, 0.1]);
  return g;
}

function pole(withHook = false) {
  const g = stick();
  // the line runs from the tip and hangs down
  part(g, cyl(0.003, 0.55), mat(CREAM, 0.5), [0.05, 0.88, 0], [0, 0, 0.09]);
  if (withHook) part(g, new THREE.TorusGeometry(0.02, 0.005, 6, 10, Math.PI), mat(SHELL, 0.3), [0.075, 0.6, 0], [0, 0, Math.PI]);
  return g;
}

function bowArrows() {
  const g = bow();
  arrow(g, 0, -0.05, -0.15);
  return g;
}

function torch() {
  const g = new THREE.Group();
  part(g, cyl(0.022, 0.55), mat(CREAM, 0.9), [0, 0.2, 0]);
  part(g, cyl(0.045, 0.14), mat(RAG, 0.95), [0, 0.5, 0]);
  const glow = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.2, 8), mat(0xffa52e, 0.6));
  glow.position.set(0, 0.66, 0);
  g.add(glow);
  return g;
}

function logs(count = 3) {
  const g = new THREE.Group();
  for (let i = 0; i < count; i++) part(g, cyl(0.035, 0.42), mat(CREAM, 0.9), [(i - (count - 1) / 2) * 0.075, 0.14, 0]);
  return g;
}

function hull() {
  const g = logs(4);
  for (const y of [0.02, 0.26]) part(g, box(0.32, 0.02, 0.085), mat(LEATHER, 0.95), [0, y, 0]);
  return g;
}

function rope() {
  const g = new THREE.Group();
  for (let i = 0; i < 3; i++) part(g, new THREE.TorusGeometry(0.09 - i * 0.008, 0.016, 6, 16), mat(0xb89a62, 0.95), [0, 0.1 + i * 0.03, 0], [Math.PI / 2, 0, 0]);
  return g;
}

function plank() {
  const g = new THREE.Group();
  part(g, box(0.16, 0.34, 0.02), mat(WOOD, 0.85), [0, 0.15, 0]);
  return g;
}

function handle() {
  const g = new THREE.Group();
  part(g, cyl(0.018, 1.1), mat(DARK_WOOD, 0.8), [0, 0.4, 0]);
  return g;
}

function paddle() {
  const g = handle();
  part(g, box(0.16, 0.34, 0.02), mat(WOOD, 0.85), [0, 1.05, 0]);
  return g;
}

function raft() {
  const g = hull();
  part(g, cyl(0.012, 0.5), mat(DARK_WOOD, 0.8), [0.05, 0.16, 0.05], [0, 0, 0.5]);
  return g;
}

function sail() {
  const g = new THREE.Group();
  part(g, cyl(0.014, 0.5), mat(DARK_WOOD, 0.8), [0, 0.2, 0]);
  part(g, box(0.3, 0.36, 0.012), mat(CREAM, 0.95), [0.16, 0.25, 0]);
  return g;
}

/** a sheet of paper held by its bottom edge; `tear` is the side its ragged edge is on (-1 left, 1 right, 0 none) */
function page(tear: number, marks: number) {
  const g = new THREE.Group();
  const w = tear ? 0.13 : 0.24;
  part(g, box(w, 0.3, 0.004), mat(PAPER, 0.9), [(-tear * w) / 2 + (tear ? tear * 0.065 : 0), 0.18, 0]);
  for (let i = 0; i < marks; i++) part(g, box(w * 0.7, 0.012, 0.005), mat(INK, 0.9), [(-tear * w) / 2 + (tear ? tear * 0.065 : 0), 0.28 - i * 0.04, 0.001]);
  return g;
}

function ring() {
  const g = new THREE.Group();
  part(g, new THREE.TorusGeometry(0.09, 0.018, 8, 20), mat(BRASS, 0.3, 0.9), [0, 0.12, 0]);
  return g;
}

function lens(inRing = false) {
  const g = inRing ? ring() : new THREE.Group();
  part(g, new THREE.SphereGeometry(0.08, 14, 10), mat(GLASS, 0.05, 0.1), [0, 0.12, 0]).scale.z = 0.3;
  return g;
}

function cutlass() {
  const g = new THREE.Group();
  part(g, cyl(0.02, 0.15), mat(LEATHER), [0, 0, 0]);
  part(g, new THREE.TorusGeometry(0.06, 0.01, 6, 12, Math.PI), mat(BRASS, 0.3, 0.9), [0, 0.02, 0.02], [0, Math.PI / 2, Math.PI / 2]);
  part(g, box(0.09, 0.02, 0.05), mat(BRASS, 0.3, 0.9), [0, 0.085, 0]);
  // the blade, bending back a little toward the tip
  part(g, box(0.05, 0.36, 0.01), mat(STEEL, 0.25, 0.9), [0, 0.27, 0]);
  part(g, box(0.045, 0.24, 0.01), mat(STEEL, 0.25, 0.9), [-0.018, 0.55, 0], [0, 0, 0.16]);
  return g;
}

function spyglass() {
  const g = new THREE.Group();
  part(g, cyl(0.03, 0.2), mat(BRASS, 0.3, 0.9), [0, 0.06, 0]);
  part(g, cyl(0.024, 0.16), mat(LEATHER), [0, 0.22, 0]);
  part(g, cyl(0.019, 0.12), mat(BRASS, 0.3, 0.9), [0, 0.34, 0]);
  return g;
}

/** the corked bottle the first page washes up in */
function bottle() {
  const g = new THREE.Group();
  part(g, cyl(0.07, 0.24), mat(GREEN, 0.1, 0.1), [0, 0.12, 0]);
  part(g, cyl(0.03, 0.1), mat(GREEN, 0.1, 0.1), [0, 0.29, 0]);
  part(g, cyl(0.026, 0.05), mat(WOOD), [0, 0.36, 0]);
  part(g, box(0.06, 0.14, 0.01), mat(PAPER, 0.9), [0, 0.12, 0]);
  return g;
}

/** the sealed tin that floats under the falls */
function tin() {
  const g = new THREE.Group();
  part(g, cyl(0.14, 0.12), mat(STEEL, 0.4, 0.8), [0, 0.06, 0]);
  part(g, cyl(0.15, 0.03), mat(BRASS, 0.3, 0.9), [0, 0.13, 0]);
  return g;
}

// ---- what the captain's crew left behind. Only materials another stand-in already uses, so placing one in a new
// hunt compiles nothing

function cookSpoon() {
  const g = new THREE.Group();
  part(g, cyl(0.013, 0.5), mat(WOOD), [0, 0.25, 0]);
  part(g, cyl(0.03, 0.035, 0.055), mat(WOOD), [0, 0.52, 0]);
  return g;
}

function lookoutCap() {
  const g = new THREE.Group();
  part(g, cyl(0.1, 0.1, 0.075), mat(RAG, 0.95), [0, 0.09, 0]);
  part(g, cyl(0.108, 0.045), mat(CREAM, 0.9), [0, 0.022, 0]);
  return g;
}

function carpenterMallet() {
  const g = new THREE.Group();
  part(g, cyl(0.017, 0.4), mat(WOOD), [0, 0.2, 0]);
  part(g, box(0.22, 0.1, 0.1), mat(DARK_WOOD), [0, 0.43, 0]);
  return g;
}

function boyCup() {
  const g = new THREE.Group();
  part(g, cyl(0.045, 0.1, 0.055), mat(STEEL, 0.4, 0.8), [0, 0.05, 0]);
  part(g, box(0.012, 0.055, 0.04), mat(STEEL, 0.4, 0.8), [0.062, 0.05, 0]);
  return g;
}

// what the keeper left on the last walk (keeper.ts): like the crew's things, only materials made above

function keeperLantern() {
  const g = new THREE.Group();
  part(g, cyl(0.07, 0.025), mat(STEEL, 0.4, 0.8), [0, 0.012, 0]);
  part(g, cyl(0.05, 0.15), mat(GLASS, 0.05, 0.1), [0, 0.1, 0]);
  part(g, cyl(0.07, 0.04, 0.03), mat(STEEL, 0.4, 0.8), [0, 0.195, 0]);
  part(g, box(0.012, 0.09, 0.09), mat(STEEL, 0.4, 0.8), [0, 0.26, 0]);
  return g;
}

function keeperStick() {
  const g = new THREE.Group();
  part(g, cyl(0.016, 1.05), mat(WOOD), [0, 0.5, 0]);
  part(g, cyl(0.03, 0.06), mat(DARK_WOOD), [0, 1.05, 0]);
  return g;
}

function keeperBoots() {
  const g = new THREE.Group();
  for (const side of [-0.07, 0.07]) {
    part(g, box(0.1, 0.24, 0.1), mat(LEATHER), [side, 0.12, -0.04]);
    part(g, box(0.1, 0.07, 0.24), mat(LEATHER), [side, 0.035, 0.03]);
  }
  return g;
}

// the bone whistle (follower.ts): a pale tube lying on the sand with four dark holes, from materials made above

function whistle() {
  const g = new THREE.Group();
  part(g, cyl(0.022, 0.24), mat(CREAM, 0.9), [0, 0.03, 0], [0, 0, Math.PI / 2]);
  for (let hole = 0; hole < 4; hole++) part(g, box(0.018, 0.008, 0.018), mat(DARK_WOOD), [-0.06 + hole * 0.04, 0.052, 0]);
  return g;
}

const BUILDERS: Record<string, () => THREE.Group> = {
  slingshot, sword, trident, boomerang, bow,
  spear, shield, stick, cord, hook, quiver, driftwood, rag,
  pole: () => pole(), rod: () => pole(true), bowArrows, torch,
  tornLeft: () => page(1, 3), tornRight: () => page(-1, 3), map: () => page(0, 2),
  keyA: () => page(0, 5), keyB: () => page(0, 5), cipherKey: () => page(0, 6), note: () => page(0, 4),
  ring, lens: () => lens(), signalLens: () => lens(true), cutlass, spyglass, bottle, tin,
  logs: () => logs(), rope, plank, handle, hull, paddle, raft, sail,
  cookSpoon, lookoutCap, carpenterMallet, boyCup,
  keeperLantern, keeperStick, keeperBoots,
  whistle,
};

/** the stand-in for an item id (a plain stick for ids without a builder) */
export function buildPlaceholder(id: string): THREE.Group {
  const b = BUILDERS[id];
  if (b) return b();
  const g = new THREE.Group();
  part(g, cyl(0.02, 0.6), mat(WOOD), [0, 0.2, 0]);
  return g;
}
