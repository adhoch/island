/**
 * The torch's light on the ground: a soft warm disc under the player, added to the picture. It is not a light (the
 * set of lights never changes, see Lighthouse.ts); it is drawn like the player's contact shadow, the other way up.
 *
 * Built once and always drawn: with the torch out it waits far under the ground with no brightness.
 */
import * as THREE from 'three/webgpu';
import { uniform, float, vec3, vec4, uv, pow, clamp } from '../core/tsl';

const PARKED = -200;
/** metres across */
const SIZE = 9;
/** how bright the middle looks on screen, whatever the camera's exposure */
const SHOWN = 0.55;

export class TorchGlow {
  readonly mesh: THREE.Mesh;
  private level = uniform(0);
  lit = false;

  constructor() {
    const material = new THREE.MeshBasicNodeMaterial();
    material.transparent = true;
    material.depthWrite = false;
    material.blending = THREE.AdditiveBlending;
    material.polygonOffset = true;
    material.polygonOffsetFactor = -2;
    material.polygonOffsetUnits = -4;
    material.fog = false;
    const fromMiddle = uv().sub(0.5).mul(2).length();
    material.colorNode = vec4(vec3(1.0, 0.62, 0.27).mul(this.level), pow(clamp(float(1).sub(fromMiddle), 0, 1), 1.5));
    const plane = new THREE.PlaneGeometry(SIZE, SIZE);
    plane.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(plane, material);
    this.mesh.name = 'torch-glow';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.position.set(0, PARKED, 0);
  }

  /** lie on the ground at `at` (its normal `up`), or with null go out. `exposure` is the camera's, so night does not blow it out */
  set(at: THREE.Vector3 | null, up: THREE.Vector3, exposure: number) {
    this.lit = at !== null;
    if (!at) {
      this.level.value = 0;
      this.mesh.position.set(0, PARKED, 0);
      return;
    }
    this.level.value = SHOWN / Math.max(exposure, 1e-3);
    this.mesh.position.copy(at).addScaledVector(up, 0.06);
    this.mesh.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, up);
  }
}
