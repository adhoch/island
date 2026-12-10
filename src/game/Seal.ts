/**
 * The seal's body: the model, its twelve clips and its bones. What she does is decided in follower.ts; this file
 * draws a state of it at the sea's height or on the sand, cross-fading between clips and turning her neck and head
 * toward the player.
 *
 * Everything is made once, at load, before the island is primed (main.ts). When she is not to be seen she is hidden
 * (`visible = false`), which keeps her out of every pass; she is never hidden before priming is over, so her
 * pipelines are compiled with the island's.
 */
import * as THREE from 'three/webgpu';
import { loadGLTF } from '../core/Assets';
import { sunLit } from '../core/lighting';
import { LANDING_MODES, LAND_IDLES, SEAL, SEAL_CLIPS, SEAL_ONCE, SEAL_SINK, sealDrawn, type SealState } from './follower';

const FILE = 'assets/life/seal.glb';
/** the model is 1.29 m long: this makes her about 1.6 m */
const SCALE = 1.25;
/** seconds a change of clip takes */
const FADE = 0.3;
/** the most her neck and head turn toward the player (radians, shared between three bones), and how fast */
const LOOK_MOST = 0.9, LOOK_SPEED = 1.8;
const LOOK_BONES = ['Neck_1_013', 'Neck_2_014', 'Head_015'];
/** how far under the surface her origin is at the bottom of a dive, and how high her belly rides over the sand */
const DIVE_DEEP = 1.7, BELLY = 0.02;
/** half the length over which the sand's slope under her is measured */
const SLOPE_REACH = 0.6;
const UP = new THREE.Vector3(0, 1, 0);

export class Seal {
  readonly root = new THREE.Group();
  /** the height of her head above the sea's zero, as last drawn */
  headHeight = 0;
  /** the clip she is playing (as named in follower.ts), or '' when she is hidden */
  clip = '';
  private mixer: THREE.AnimationMixer;
  private actions = new Map<string, THREE.AnimationAction>();
  private playing: THREE.AnimationAction | null = null;
  private lookBones: THREE.Bone[] = [];
  private head: THREE.Object3D | null = null;
  private look = 0;
  private primed = false;
  private shown = true;
  private fresh = true;
  private q = new THREE.Quaternion();
  private turn = new THREE.Quaternion();
  private v = new THREE.Vector3();

  constructor(scene: THREE.Group, clips: THREE.AnimationClip[]) {
    this.root.name = 'seal';
    this.root.rotation.order = 'YXZ';
    this.root.scale.setScalar(SCALE);
    this.root.add(scene);
    scene.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (!mesh.isSkinnedMesh) return;
      const source = mesh.material as THREE.MeshStandardMaterial;
      const material = sunLit(new THREE.MeshStandardNodeMaterial());
      material.name = 'seal';
      material.map = source.map;
      material.normalMap = source.normalMap;
      material.normalScale.copy(source.normalScale);
      material.roughnessMap = source.roughnessMap;
      material.metalnessMap = source.metalnessMap;
      material.aoMap = source.aoMap;
      material.roughness = source.roughness;
      material.metalness = source.metalness;
      mesh.material = material;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      // a sphere that holds every pose (she stands upright about her own origin), in place of the bind pose's
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.3, 0), 1.7);
      mesh.frustumCulled = true;
    });
    this.lookBones = LOOK_BONES.map((name) => scene.getObjectByName(name)).filter((bone): bone is THREE.Bone => !!bone);
    this.head = scene.getObjectByName('Head_015') ?? null;
    this.mixer = new THREE.AnimationMixer(scene);
    for (const clip of clips) this.actions.set(clip.name.replace(/^Seal\|/, ''), this.mixer.clipAction(clip));
    this.show({ x: SEAL.home[0], y: -SEAL_SINK.rest!, z: SEAL.home[1], heading: Math.PI / 2 }, SEAL_CLIPS.rest!);
  }

  /** the island has been primed with her in it: from now on she may be hidden */
  primingOver() {
    this.primed = true;
    this.root.visible = this.shown;
  }

  /** put her somewhere, playing a clip */
  show(place: { x: number; y: number; z: number; heading: number }, clip: string) {
    this.setShown(true);
    this.root.position.set(place.x, place.y, place.z);
    this.root.rotation.set(0, place.heading, 0);
    this.play(clip, false);
  }

  hide() {
    this.setShown(false);
  }

  /**
   * Draw a state: where she is, at the sea's height or on the sand, in the state's clip, looking toward the player.
   * `sea` is the height of the sea's surface at her place; `groundAt` the height of the ground.
   */
  place(state: SealState, sea: number, groundAt: (x: number, z: number) => number, player: { x: number; z: number }, dt: number) {
    if (!sealDrawn(state)) {
      this.hide();
      return;
    }
    this.setShown(true);
    const { mode } = state;
    const once = SEAL_ONCE[mode];
    this.play(mode === 'ashore' ? LAND_IDLES[state.idle] : SEAL_CLIPS[mode]!, once !== undefined);
    const level = Number.isFinite(sea) ? sea : 0;
    const part = once ? Math.min(1, state.time / once) : 0;
    const sink = mode === 'dive' ? SEAL_SINK.swim! + (DIVE_DEEP - SEAL_SINK.swim!) * part : mode === 'surface' ? DIVE_DEEP + (SEAL_SINK.rest! - DIVE_DEEP) * part : SEAL_SINK[mode] ?? SEAL_SINK.rest!;
    let y = level - sink * SCALE, pitch = 0;
    if (LANDING_MODES.includes(mode)) {
      const ground = groundAt(state.x, state.z) + BELLY;
      if (ground > y) {
        // on the sand: lying along its slope
        y = ground;
        const fx = Math.sin(state.heading) * SLOPE_REACH, fz = Math.cos(state.heading) * SLOPE_REACH;
        pitch = -Math.atan2(groundAt(state.x + fx, state.z + fz) - groundAt(state.x - fx, state.z - fz), SLOPE_REACH * 2);
      }
    }
    const ease = this.fresh ? 1 : Math.min(1, dt * 6);
    const { position, rotation } = this.root;
    position.set(state.x, position.y + (y - position.y) * ease, state.z);
    rotation.set(rotation.x + (pitch - rotation.x) * ease, state.heading, 0);
    this.mixer.update(dt);
    // her neck and head turn toward the player, about the vertical, after the clip has posed them
    const watching = mode === 'watch' || mode === 'rise' || mode === 'rest' || mode === 'ashore';
    const bearing = Math.atan2(player.x - state.x, player.z - state.z) - state.heading;
    const wanted = watching ? Math.max(-LOOK_MOST, Math.min(LOOK_MOST, Math.atan2(Math.sin(bearing), Math.cos(bearing)))) : 0;
    this.look = this.fresh ? wanted : this.look + Math.max(-LOOK_SPEED * dt, Math.min(LOOK_SPEED * dt, wanted - this.look));
    this.root.updateMatrixWorld(true);
    if (Math.abs(this.look) > 1e-3 && this.lookBones.length) {
      this.turn.setFromAxisAngle(UP, this.look / this.lookBones.length);
      for (const bone of this.lookBones) {
        // (each bone's parent already carries the turns given to the bones before it, so the head ends with the whole turn)
        bone.parent!.getWorldQuaternion(this.q);
        bone.quaternion.premultiply(this.q).premultiply(this.turn).premultiply(this.q.invert());
      }
      this.root.updateMatrixWorld(true);
    }
    this.headHeight = this.head ? this.head.getWorldPosition(this.v).y : position.y;
    this.fresh = false;
  }

  private setShown(shown: boolean) {
    if (shown && !this.shown) this.fresh = true;
    this.shown = shown;
    if (!shown) this.clip = '';
    // (never hidden before priming is over)
    this.root.visible = shown || !this.primed;
  }

  private play(clip: string, once: boolean) {
    if (clip === this.clip) return;
    const next = this.actions.get(clip);
    if (!next) return;
    next.reset();
    next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
    next.clampWhenFinished = once;
    next.play();
    if (this.playing && this.playing !== next && !this.fresh) next.crossFadeFrom(this.playing, FADE, false);
    else for (const action of this.actions.values()) if (action !== next) action.stop();
    this.playing = next;
    this.clip = clip;
  }
}

/** load her; null (with a warning) when the file cannot be had: the game runs without a seal */
export async function loadSeal(): Promise<Seal | null> {
  try {
    const gltf = await loadGLTF(FILE);
    return new Seal(gltf.scene, gltf.animations);
  } catch (error) {
    console.warn('seal', error);
    return null;
  }
}
