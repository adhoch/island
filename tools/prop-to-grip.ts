/**
 * Brings a downloaded prop to the hunt's convention (src/game/placeholders.ts): the grip at the origin, the long axis
 * up +y, in metres. Run before optimize-glb.
 *
 *   pnpm tsx tools/prop-to-grip.ts <in.glb|gltf> <out.glb> --toward x,y,z --length 0.8 [--grip 0.1] [--only name]
 *   pnpm tsx tools/prop-to-grip.ts <in> <out> --disc 0.68 --only name
 *
 * --toward  roughly the direction from the grip end to the far end, in the file's own axes; the exact axis is then
 *           measured from the two ends of the mesh
 * --length  the length to scale the prop to
 * --grip    where along the length the hand holds it (0 the grip end, 1 the far end)
 * --only    keep only the meshes whose node name contains this
 * --disc    a shield: its face is the file's xy plane looking along +z; scaled to this diameter and hung in front of
 *           the hand, facing away from it
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune } from '@gltf-transform/functions';
import { Matrix4, Vector3 } from 'three';

const args = process.argv.slice(2);
const [inPath, outPath] = args;
const option = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const only = option('only');

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(inPath);
const scene = doc.getRoot().listScenes()[0];

const points: Vector3[] = [];
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  if (only && !node.getName().includes(only)) {
    node.setMesh(null);
    continue;
  }
  const world = new Matrix4().fromArray(node.getWorldMatrix());
  for (const primitive of mesh.listPrimitives()) {
    const position = primitive.getAttribute('POSITION')!;
    for (let i = 0; i < position.getCount(); i++) points.push(new Vector3().fromArray(position.getElement(i, [])).applyMatrix4(world));
  }
}
if (!points.length) throw new Error('no mesh matched');
const mean = (list: Vector3[]) => list.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(list.length);

let matrix: Matrix4;
const disc = option('disc');
if (disc) {
  const centre = mean(points);
  const diameter = Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x));
  const scale = Number(disc) / diameter;
  matrix = new Matrix4().makeTranslation(0, 0.1, -0.2)
    .multiply(new Matrix4().makeRotationY(Math.PI))
    .multiply(new Matrix4().makeScale(scale, scale, scale))
    .multiply(new Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
} else {
  const toward = new Vector3(...option('toward')!.split(',').map(Number)).normalize();
  // the axis: from the middle of the tenth of the points nearest the grip end to the middle of the farthest tenth
  const along = [...points].sort((a, b) => a.dot(toward) - b.dot(toward));
  const lowSpan = along[0].dot(toward), highSpan = along[along.length - 1].dot(toward);
  const nearEnd = mean(points.filter((p) => p.dot(toward) < lowSpan + (highSpan - lowSpan) * 0.1));
  const farEnd = mean(points.filter((p) => p.dot(toward) > highSpan - (highSpan - lowSpan) * 0.1));
  const up = farEnd.clone().sub(nearEnd).normalize();
  const low = Math.min(...points.map((p) => p.dot(up))), high = Math.max(...points.map((p) => p.dot(up)));
  // the widest direction across the axis becomes x (a blade's flat faces then look along z)
  let side = new Vector3(1, 0.3, 0.2).projectOnPlane(up).normalize();
  for (let pass = 0; pass < 30; pass++) {
    const next = new Vector3();
    for (const p of points) {
      const across = p.clone().sub(nearEnd).projectOnPlane(up);
      next.addScaledVector(across, across.dot(side));
    }
    side = next.projectOnPlane(up).normalize();
  }
  const front = new Vector3().crossVectors(side, up);
  const scale = Number(option('length')) / (high - low);
  const hold = nearEnd.clone().addScaledVector(up, low - nearEnd.dot(up) + (high - low) * Number(option('grip') ?? 0.1));
  // rows of the rotation are the new axes: x = side, y = up, z = front
  const rotation = new Matrix4().set(side.x, side.y, side.z, 0, up.x, up.y, up.z, 0, front.x, front.y, front.z, 0, 0, 0, 0, 1);
  matrix = new Matrix4().makeScale(scale, scale, scale).multiply(rotation).multiply(new Matrix4().makeTranslation(-hold.x, -hold.y, -hold.z));
}

const grip = doc.createNode('grip').setMatrix(matrix.toArray() as never);
for (const child of scene.listChildren()) {
  scene.removeChild(child);
  grip.addChild(child);
}
scene.addChild(grip);
await doc.transform(prune());
await io.write(outPath, doc);
console.log(`wrote ${outPath}`);
