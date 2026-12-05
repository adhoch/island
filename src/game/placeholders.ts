/**
 * Stand-in models for the hidden items, built from boxes, cylinders and cones so the game is playable before any
 * real art exists. Every builder returns a group whose handle sits at the origin and runs up +y, in metres: the same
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

const BUILDERS: Record<string, () => THREE.Group> = { slingshot, sword, trident, boomerang, bow };

/** the stand-in for an item id (a plain stick for ids without a builder) */
export function buildPlaceholder(id: string): THREE.Group {
  const b = BUILDERS[id];
  if (b) return b();
  const g = new THREE.Group();
  part(g, cyl(0.02, 0.6), mat(WOOD), [0, 0.2, 0]);
  return g;
}
