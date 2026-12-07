/**
 * Which lights a material evaluates. The renderer shades every light in the scene in every lit fragment, wherever
 * it is, so the lamps of the village and the lighthouse would cost the whole island's foliage (most of the frame's
 * overdraw) all day for light that only falls within a few tens of metres of them. Plants, the far canopy and the
 * cliffs see the sun and moon, and the one light that goes where the player goes (the torch); the ground, the sea, the
 * buildings and the player see the lamps too.
 */
import type * as THREE from 'three/webgpu';
import { lights, type N } from './tsl';

let plantLights: N = null;

/** call once, before the plant and rock materials are made. `also`: lights they see besides the sun (the torch) */
export function setSunLight(sun: THREE.DirectionalLight, also: THREE.Light[] = []) {
  plantLights = lights([sun, ...also]);
}

/** give a material the sun (or moon), and the lights named with it, as its only direct lights */
export function sunLit<T extends THREE.Material>(m: T): T {
  if (plantLights) (m as unknown as { lightsNode: N }).lightsNode = plantLights;
  return m;
}
