/**
 * Keeps only the named animations of a glTF/GLB and drops what the others alone used. A name matches a clip called
 * exactly that, or one that ends in `|<name>` (Blender writes `Armature|Clip`). Every name must match one clip.
 *
 *   pnpm tsx tools/keep-clips.ts <in.glb|gltf> <out.glb> <name,name,...>
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune } from '@gltf-transform/functions';

const [inPath, outPath, list] = process.argv.slice(2);
if (!inPath || !outPath || !list) throw new Error('usage: keep-clips <in> <out> <name,name,...>');
const wanted = list.split(',');

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(inPath);
const clips = doc.getRoot().listAnimations();
const matches = (clip: string, name: string) => clip === name || clip.endsWith(`|${name}`);
for (const name of wanted) {
  const found = clips.filter((clip) => matches(clip.getName(), name));
  if (found.length !== 1) throw new Error(`${name}: ${found.length} clips match`);
}
for (const clip of clips) {
  if (wanted.some((name) => matches(clip.getName(), name))) continue;
  for (const channel of clip.listChannels()) channel.dispose();
  for (const sampler of clip.listSamplers()) sampler.dispose();
  clip.dispose();
}
await doc.transform(prune());
await io.write(outPath, doc);
console.log(`wrote ${outPath}: kept ${doc.getRoot().listAnimations().length} of ${clips.length} clips`);
