# Island: builder notes

A realistic open-world tropical island in the browser: Vite + TypeScript + three.js r186 `WebGPURenderer` with TSL
node materials (WebGL 2 fallback through the same renderer). These notes are for whoever builds the next round:
architecture, systems, decisions, the asset pipeline and what is still weak. `TESTING.md` is the critic-facing
document (commands, URL parameters, harness API); `CREDITS.md` lists every third-party asset.

## Layout of the repository

```
src/
  main.ts                 boot order, the per-frame update, authored shot cameras per spot
  core/                   Engine (renderer, post chain, frame cap, GPU timing, manual stepping), Assets (KTX2,
                          meshopt glTF, texture arrays), params (URL), quality (presets), depth (shared scene depth),
                          noise (CPU simplex/fbm/ridged, seeded RNG), tsl (loosely typed TSL re-exports)
  world/                  layout (authored geography: coast, islets, hills, peak, escarpment, river, pool, village,
                          trails, spots), Heightfield (CPU copy + GPU textures of the baked data), Terrain (CDLOD),
                          TerrainMaterial (8-layer splat), Colliders, kit (building kit + PBR material library),
                          Village, Lighthouse, weatherUniforms (shared wetness/wind uniforms)
  water/                  oceanSim (3-cascade FFT on WebGPU compute), Ocean (surface mesh + shading), River (river
                          ribbon, plunge pool, waterfall sheet, mist)
  sky/                    Atmosphere (Hillaire-style LUTs, aerial perspective fog), Sky (sky dome, clouds, stars,
                          moon, environment map), TimeOfDay (sun/moon, light, exposure), Weather (state machine, rain,
                          splashes, lightning)
  veg/                    geometry (procedural palms, rainforest trees, bushes, bananas, grass), Vegetation (instanced
                          species, LODs, culling, wind; rock scans; sea-cliff boulders), Canopy (far forest shell)
  player/                 Input (keyboard/mouse/gamepad/scripted), Player (kinematic controller + animation), CameraRig
  audio/                  Audio (Web Audio ambience layers, positional sources, footsteps, thunder)
  ui/                     Loading screen, Hud, DebugOverlay
  debug/harness.ts        window.__island test API
scripts/                  harness runners (shots, perf, clip, look, poses) and asset builders (build-assets,
                          fetch-audio); lib/browser.ts launches Chrome on the monitor picked from the layout at
                          launch (the primary unless ISLAND_DISPLAY says otherwise)
tools/                    offline bakers: gen-island.ts (heightmap + masks), gen_foliage.py (foliage atlases),
                          retarget.ts (animation retargeting), optimize-glb.ts, build-props.sh, prep_audio.py,
                          blender/rocketbox_to_glb.py
public/world/             baked island data (heights, masks, shore distance, meta.json)
public/assets/            game assets (KTX2 textures, meshopt GLBs, Ogg audio)
```

## The world

* Authored, not noise: `src/world/layout.ts` defines the coastline (Catmull-Rom spline with a "kind" per point: 0
  beach, 1 rock shelf, 2 sea cliff), islets and sea stacks, smooth-max hills, the summit cone (214 m) with the
  lighthouse platform, an escarpment step, an 844 m river with a 20.6 m waterfall into a plunge pool, the village
  cove, six trails, and the named spots. World: 2048 x 2048 m tile, island about 1.7 x 1.1 km.
* `tools/gen-island.ts` (`pnpm gen:island`, ~11 s, deterministic) bakes it: rasterized island mask, exact Euclidean
  distance to the coast, coastal profiles per kind (sand shelf and lagoon with sand waves and patch reefs, rock
  shelves, 50-85 m sea cliffs), domain-warped hills with ridged erosion noise, droplet hydraulic erosion on a 2 m grid,
  the river profile (always falling, carved valley, gorge at the falls), the plunge pool (level below its lowest bank
  so the basin is closed), the levelled village terrace, the lighthouse platform and graded trails (cut/fill with
  max-grade checks). Outputs: 2048^2 heights (delta-coded, gzip), 1024^2 masks (sand, grass, dirt, forest / rock,
  wet, water, coast kind), shore distance, and `meta.json` (river polyline, falls, pool).
* Everything visible is reachable on foot: trails connect the beach, jungle, falls, village, cliffs and summit; the
  lighthouse has an external spiral stair to the gallery.

## Rendering

* **Engine** (`core/Engine.ts`): WebGPU with `powerPreference: 'high-performance'`, raised sampled-texture limits,
  RenderPipeline post chain: scene pass with MRT normals, GTAO, TRAA (temporal AA so foliage does not shimmer), bloom
  (thresholded on the exposed image, so it is the same by day and night), AgX tone mapping, a small colour grade,
  auto-exposure from `TimeOfDay` (metered for open ground, opened up under the canopy at night, held back under a storm
  overcast). Frame cap: an integer divisor of the
  measured refresh rate that keeps >= 60 fps (66.7 fps on the 200 Hz monitor), `?fps=0` uncaps. GPU time from
  timestamp queries; `manual` + `stepOnce` give deterministic fixed-step frames for clips.
* **Terrain**: CDLOD quadtree over the 1 m heightmap with geomorphing; 8 layers (dry sand, wet sand, jungle floor,
  grass, laterite, basalt, mossy rock, reef) from the masks, height-blended, triplanar on rock, per-pixel normals
  from the heightmap; basalt walls get warped strata bands, broken joints, runoff streaks, a 22 m macro sample and a
  derivative bump (surface-gradient) near the camera; wetness (swash band, rain on up-facing ground, puddles), cloud
  shadows and lagoon caustics.
* **Sky and light**: Hillaire 2020-style transmittance and sky-view LUTs re-rendered per frame; aerial perspective
  from the LUT; sun and moon from celestial mechanics at a tropical latitude; a 2D fbm cloud layer with self-shadow,
  coverage and thickness driven by the weather; stars and a moon disc at night; the environment map (PMREM, 128) is
  re-rendered when the sun moves or every 2.5 s; its lower hemisphere is a neutral ground bounce (sun + sky on an
  albedo of ~0.12). Cascaded shadow maps (`CSMShadowNode`, 3 cascades on High, practical split, fade; the near
  cascade every frame, the other two alternating).
* **Ocean**: three FFT cascades (WebGPU compute, packed IFFT) with Jacobian foam history; a camera-following polar
  grid; shallow-water damping by depth; a scripted breaker and swash model along beaches (from the shore-distance
  texture); refraction of the bed through Beer-Lambert absorption; turquoise shallows to deep blue by depth; foam
  (whitecaps, surf, trails, swash lace); sun glitter and sky reflection from the shared environment; rain ripples.
* **Fresh water**: river ribbon with flow-scrolled ripples and riffle foam; the plunge pool (tea-green absorption, a
  dark "surround" reflection instead of sky at low angles, churn foam under the falls, edges feathered into the
  outflow); the falls are a parabolic sheet with streaming, accelerating streaks; mist sprites lit by the scene
  illuminance (`atmo.lightE`).
* **Vegetation**: procedural species (4 coconut palm variants, young palms, 3 rainforest trees, 2 bushes, bananas, 2
  grass clumps), ~550k instances placed from the masks; per-species LOD tiers; a 32 m cell grid culled on the CPU
  every few frames (frustum + distance; near cells always kept so shadows land in view); wind bend + leaf flutter in
  world space; leaf translucency; wet darkening. Far forest is a canopy shell mesh (worley crown relief, dithered
  hand-over at 260-320 m) so the lighthouse view reads as continuous rainforest. Rock scans (Poly Haven) are
  instanced too; sea cliffs get 3-7.5 m boulders on 40-70 degree slopes and a boulder apron at the waterline, with a
  vertex-clustered LOD beyond 120 m.
* **Village and lighthouse**: built from a kit (boxes, cylinders, tubes with world-scale UVs, merged per material),
  PBR from Poly Haven scans: nine stilt huts, a communal house with a thick hip roof, two walkable jetties, eight
  outrigger canoes (five moored, bobbing on the wave-probe heights), drying nets with an animated net shader, a fish
  rack, a fire pit, Poly Haven props. The lighthouse: masonry tower, spiral stair, gallery, lantern room with a
  rotating beam at night, keeper's hut.

## Gameplay

* `Player`: kinematic controller over the heightfield + walkable platforms (`Colliders`: cylinders, boxes, sloped
  platforms) with a ~40 degree slope limit; walk/jog/sprint share one stride phase (blends never cross feet); jump
  start -> fall -> land; wading, treading and swimming by water depth; footstep events with the surface underfoot
  (sand, wet sand, grass, leaves, rock, wood, metal stair, shallow water). Rocketbox mesh with Quaternius clips
  retargeted offline (`tools/retarget.ts`).
* `CameraRig`: third-person follow with smoothing, collision against terrain and colliders, free fly (photo mode),
  orbit, fixed pose.
* `Audio`: lazily loaded loops (waves by distance to shore, surf, wind by altitude and exposure, birds by day, night
  insects/frogs, rain, heavy rain, waterfall and stream positional, village chimes/chickens/creaks/gulls), thunder
  delayed by lightning distance, surface-specific footsteps, swim splashes; underwater muffling.

## The hunt and the keeper's mystery (`src/game/`)

* Data and rules are pure and run without a browser: `items.ts` (things, hide spots, recipes), `story.ts` (bearings,
  places, the thirteen steps and their text, the cipher, the two locks' codes), `rules.ts` (collect, combine, act on a step; each returns a
  new save and a message), `Save.ts`. `scripts/check-mystery.ts` plays them.
* `Game.ts` is the only part that touches the scene: it hides the things, builds every story prop and landmark once
  in its constructor (`Landmarks.ts`; nothing is added later, so nothing compiles mid-game), and parks what is not in
  play 200 m underground. No new lights: glows are emissive.
* The story, in order: a bottle on the spawn beach; a carved stone where the trail leaves the beach; two halves of a
  map (jungle trail, a tin floating at the foot of the falls) joined in the bag; a sighting on the lighthouse from
  the stone above the falls; a sea chest in the village; a lens on the north cliffs; the keeper's book and the lamp
  dial in the lighthouse watch room; at night, with ring and lens joined, the dial stops the beam on the skerry off
  the village jetty, where the captain's locker holds his letter; then his five marks and his chest on the palm islet
  (see "Story spine" below). Nothing can be failed, and nothing is timed.
* Easy (default) gives one sentence and a picture per page, a helper arrow to the next step, and a one-sign dial.
  Hard gives prose with bearings and paces, no help toward the story, and a three-word note in cipher that needs both
  key halves joined. The setting is in the bag and can change at any time.
* A save's `found` never shrinks (so nothing hides itself again); `made` and `used` record combining. The five
  original weapons' spots and their seeded choice are as before, so old saves load.

### The raft, the spyglass and the torch

* Data in `voyage.ts` (moorings, marks, the chest, speeds), rules in `rules.ts` (`bringRaft`, `seeMark`; the chest is the story's last step).
  The raft is made in the bag: logs + rope make a hull, plank + handle a paddle, hull + paddle the raft.
* Riding is not a moving platform. While `Player.ride` is set the player copies the raft's pose each frame and skips
  its own movement; `Game.sail` moves the raft (`Raft.steer`). With `ride` null the player code runs as before
  (the walk's motion check holds this to 0.01 m).
* The raft may only be where `Raft.canFloat` says: open sea under its middle and eight rim points (bed at least 0.6 m
  down, inside the world's 1000 m edge), outside every collider, not under a walkable deck, clear of moored boats.
  The collider test is `Colliders.overlaps`, not `resolve`: `resolve` looks only in the point's own 16 m cell and
  obstacles are bucketed 0.6 m past their extent, which is right for the 0.32 m walker and wrong for the 1.3 m raft.
  Blocked ahead, it tries a few angles to either side, so it slides along a shore instead of sticking. It cannot sink
  or be lost: E at any red-and-white mooring post brings it there, and after a reload the raft is at its last saved berth (the player starts at the spawn beach, as always).
* The spyglass (R, or the Look button) narrows the follow camera to 12 degrees from the player's eye and hides the
  player (render layer 31, so nothing is rebuilt). It closes when the spyglass leaves the hand, the bag opens, or the
  camera leaves follow mode.
* (Superseded by "Night tools" below: the torch is now a light that exists from the start.) The torch glow was one
  additive disc on the ground, shown at night when the torch was held on foot.
* The captain's marks: three far ones recorded only when aimed at through the spyglass with nothing in the way (the
  terrain and the colliders are tested, not the trees), two near ones painted in a colour that shows only at night
  and recorded only with the torch held beside them. The sea-stack mark cannot be seen from the island through the
  forest: it is looked at from the raft. The chest on the palm islet gives the sail (9 m/s against 6); what opens it
  is in "Story spine" below.
* Known limit: trees do not hide a far mark from the rule, so a mark can be recorded through foliage. The boards are
  large and turned to face the place they are meant to be seen from.
* Two benches (village fire, keeper's house) let the player rest until nightfall or sunrise: the only way the player
  moves the clock.
* The lamp room itself cannot be reached (no floor or ladder), so the dial is on a shelf in the watch room below it;
  there is no walkable space behind the waterfall, so the tin floats in the pool.

## Asset pipeline

* Raw downloads live in `E:\tmp\island\raw\` (never in git): Poly Haven textures and models, Freesound audio,
  Rocketbox and Quaternius sources in `E:\tmp\island\dl\`.
* `pnpm assets:build terrain|tex|foliage|all` (`scripts/build-assets.ts`): resizes, normalizes albedo to measured
  targets, packs albedo+height and normal+roughness+AO, encodes UASTC KTX2 with mipmaps.
* `tools/optimize-glb.ts` + `tools/build-props.sh`: meshopt compression, quantization, KTX2 textures, optional
  simplification (`--simplify`, `--error`).
* `tools/gen_foliage.py`: paints the palm frond, banana leaf, palm bark and grass atlases; cuts leaves out of the
  Island Tree 02 scan into canopy cluster cards with normals.
* `tools/prep_audio.py`: loops with crossfades, loudness matching, footstep slicing, Ogg Vorbis.
* Loading: the heightfield (~5 MB) streams with real progress; terrain layers, foliage and prop textures, rocks and
  props stream in parallel (placeholders are flat target colours, swapped without recompiling); the loading screen
  stays up until the first frame (which compiles the shaders) has been presented; audio loads on first interaction.
  `__island.timeline()` and `scripts/loadtime.ts` measure it.
* Loading screen (index.html CSS, `ui/Loading.ts`): a title card over a still of the beach at sunrise rendered by the
  game (`public/loader/sunrise.avif`, 102 KB, the `beach` shot camera at 06:33, graded a touch softer), with the title
  in Marcellus (OFL, subset to ASCII: `public/loader/island-title.woff2`, 8.5 KB, renamed "Island Title" as the OFL asks of a modified copy; the HUD's place names use it too). Both
  are preloaded from index.html, so the card paints before the bundle runs. Every motion (the slow drift of the still,
  the grain, the light on the progress line, the fill as `scaleX`) is a transform or opacity animation on the
  compositor; `done()` lets the words go first and dissolves the still into the live frame in 1.2 s. Reduced motion:
  no drift, grain or travelling light; the line breathes in opacity instead. The grain must stay plain alpha:
  `mix-blend-mode: overlay` on that full-screen animated layer cost ~1.5 s of load (first frame 13.0 s against
  11.4-12.2 s) on this PC with a game sharing the GPU. `scripts/loader.ts` captures it.

## Decisions worth knowing

* Glb geometry from meshopt files is quantized (normalized int16, often interleaved): convert attributes to float
  before baking transforms into them (`toFloatGeometry` in `main.ts`), or they clamp to +-1 m.
* Kit materials are keyed: `pbr(name, { key })` binds textures by the texture name (`src`), not by the key.
* WebGPU limits: the terrain shader samples many textures; the engine requests `maxSampledTexturesPerShaderStage` 32.
* TSL gotchas met: JS `/` on nodes produces `NaN`; `pow` of negative bases is NaN (wrap with `max(..., 0)`);
  lazily evaluated `assign` needs `.toVar()` to snapshot; avoid named arrow functions inside `page.evaluate` under
  tsx (it injects `__name`).
* The harness reads the monitor layout at every launch. On a 1920x1080 display (DISPLAY1, the primary) the window
  goes borderless fullscreen and renders a real 1920x1080 viewport; on any other display size it falls back to
  Playwright viewport emulation, so captures are always 16:9 at full resolution.

## Known issues and what is still weak (round 1)

* Start-up is shader-bound: every asset is in by ~2.5 s, then the first frames compile every render pipeline of the
  island synchronously (first visit ~16.5 s to the first frame, returning visit ~14.7 s). The priming frames draw
  everything once with frustum culling off, plus meshes that start hidden (empty vegetation LODs, rain, the
  lighthouse beam: `prime`), so nothing compiles with a hitch later in play. `compileAsync` does not help in three
  r186: the variants it builds differ from the MRT pass's first-frame variants (the uniform grouping of the lighting /
  CSM nodes differs), so it doubled the start-up and was removed. To get to a few seconds: find that mismatch (then
  compile asynchronously and reveal progressively), and cut the pipeline count (one uber material for the vegetation
  species, fewer shadow-pass variants, a slimmer terrain shader with baked noise textures).
* Frame budget (High, 1920x1080, RTX 4060): 60-66.7 fps everywhere; the jungle at a low sun is the tightest (~60 fps,
  main thread ~9.7 ms: three.js spends most of it per draw call). Levers used: the canopy shell drawn last (depth test
  rejects hidden shell pixels) and collapsed inside its hand-over distance, 4 palm / 3 tree / 2 bush variants, small
  rocks without shadows, the middle and far shadow cascades updating on alternate frames, a 1.1 km shadow box (a low
  sun no longer pulls whole strips of the island in as casters), sky LUTs every third frame. Next levers: instance the
  village props (each Poly Haven prop is several meshes), merge vegetation materials.
* Sea cliffs are a heightfield with shading tricks and boulders; a real displaced cliff mesh (or rock-kit meshes)
  along the cliff coasts would add overhangs and true relief.
* The jungle is lush at mid range but the floor is still sparse up close: no ferns, vines, roots or leaf-litter
  meshes yet (fern and anthurium scans are already optimized in `public/assets/props/`).
* Water reflections are environment-only (no screen-space reflections): the plunge pool and river use a dark
  "surround" term instead.
* Clouds are a 2D layer, not volumetric; the overcast in rain is convincing at ground level but flat from the summit.
* The character has no IK on slopes; swimming is a tread/swim blend without a proper crawl.
* Canopy shell hand-over can show a slight colour seam at 260-320 m in some lights.

## Round 2: what changed

* **Assets from helper agents** (Blender 5.1 headless, generators in `tools/blender/{palms,jungle,rocks}`, credits in
  `CREDITS.md`): coconut palms (6 variants x 3 LODs, curved ringed trunks, 20-30 fronds with dead ones), young palms,
  beach scrub, rainforest canopy trees, mid-storey trees, understory (banana, alocasia, tree fern, rattan, licuala),
  ground ferns, leaf litter, logs and roots; a photoscan cliff-face kit (8 pieces), sculpted sea stacks, basalt
  boulders, rock shelves. Plants carry wind weights in COLOR_0 (`veg/glb.ts`); `Vegetation.ts` scatters them in
  layers (canopy, mid-storey, understory, floor), far canopy trees become opaque crown stand-ins (k-means lumps of
  their leaf cards, out to 800 m), the canopy shell (`Canopy.ts`, crown field baked to a 2048^2 texture at load)
  takes over from 285 m.
* **Coast** (`water/surf.ts`, `Ocean.ts`, `Spray.ts`): shoaling and breaking by depth, bores and lobed swash on the
  beaches, a wet-sand film, lace foam, refracted shallows, glints, bursts and spray at the cliff feet. `RockKit.ts`
  chains the cliff kit along the sea cliffs, sets sea stacks on wave-cut platforms, builds the wet mossy gorge round
  the falls and raycasts its pieces against the falls path (`water/fallsPath.ts`) so no rock pokes through the water.
* **Falls** (`River.ts`): two aerated sheets shaded by the time each texel of water left the lip, a splash curtain, a
  mist plume, pool churn and rings. Mist, splash and the thin-water glow are shaded in the gorge's shadow (a march
  over the heightfield toward the sun).
* **Sky, light, night**: ray-marched 3D-noise cumulus with cloud shadows; under an overcast a CIE grey dome (zenith
  three times the horizon) whose brightness follows the clear sky 15 degrees up, haze of the same grey, and the deck
  fading into the dome before the 40 km cloud map ends; rain shafts; stars (fixed: see below) and the moon; village
  lamps with long broken reflections on the sea, lit windows and doorways, the fire pit.
* **Rain**: streaks along their screen motion in a 1/15 s exposure, slanted by the wind; ~1.5 km visibility; wet
  surfaces darker with specular occlusion under the canopy and on distant crowns; the forest floor sees only part of
  the sky (terrain AO from the forest mask); squall wind on palms and trees; `__island.timelapse()` and the clip
  presets `timelapse_day` / `timelapse_rain` film the cycles.
* **Lighthouse and character**: internal stair, keeper's house, glazed lantern, the gallery spawn inside the
  handrail; swim buoyancy and pose, contact shadows, turn smoothing, jump anticipation.
* **Loading**: per-material numbers are uniforms and every instanced mesh is past the uniform-buffer limit
  (`core/instancing.ts`), so materials share shaders (248 -> 106 pipelines); the loading screen primes a batch of
  materials per frame with real progress ("Catching the light k / 14") and a compositor-driven glint, so it never
  freezes.
* **Performance**: plants, cliffs and rocks are lit by the sun only (`core/lighting.ts`; the village lamps light the
  ground, the sea and the village); the environment map is re-rendered only when the light changes; the frame cap
  gates on the display's frame times (the rAF timestamp), so a frame that runs long lands in the next slot instead of
  waiting out a whole count of refreshes; instance buffers are uploaded only when the lists change (see below).

### Decisions and gotchas from round 2

* TSL `hash()` casts its seed to uint: a negative seed clamps to 0, so anything hashed by world position matches over
  the whole west / north of the island (stars, glints, canopy tints). Offset seeds to stay positive.
* three r186 re-uploads a `DynamicDrawUsage` attribute in full in every render pass of every frame. With every
  instanced mesh on the attribute path (`SHARED_INSTANCES`) that was ~17 MB a frame and half the main thread; the
  instance buffers are static now and uploaded by range when `update()` rebuilds the lists. The rock kit re-culls only
  when the camera moves or turns.
* A custom `normalNode` built from `normalWorldGeometry` skips the built-in back-face flip: multiply by
  `faceDirection` on double-sided materials (the falls sheet faced the cliff and glowed in the sunset behind it).
* `aoNode` only darkens indirect diffuse in r186: the right place for "the forest floor sees little sky".
* The GPU timer (timestamp queries) does not cover the main scene pass: with shadows off it reads ~1 ms. It is the
  shadow and post passes; judge a view by its frame time.
* In the dev server, edited modules are imported with a `?t=` query: a test that imports a module in the page must
  use the URL the page loaded (`performance.getEntriesByType('resource')`) or it gets a second copy.

## Known issues and what is still weak (round 2)

* Start-up is still shader-bound: first visit ~20.6 s to `ready()` (every asset in by ~4.1 s, the rest compiling 106
  pipelines at ~160 ms each), returning visit ~7.2 s. The loading screen keeps moving, but it is not "a few seconds".
  Next: fewer pipelines (one material per vegetation layer, fewer shadow variants) and a playable start that compiles
  the far set in the background.
* The waterfall view runs 53-57 fps (frames of 15 or 20 ms on the 200 Hz screen): it is GPU-bound in the main pass
  (shadows off gives 64 fps). The jungle at a low sun is borderline (one run 54 fps with a hitch, another 63).
* The plunge pool reads as a smooth green bowl with hard edges; the terrain walls of the basin show as flat grey
  planes in flat light; rim stones are few.
* In rain the forested hills behind the village are mostly haze-grey (physically plausible at 1.5 km visibility, but
  little olive green shows through).
* Rock shelves (`assets/rocks/shelves.glb`) and the eighth cliff piece (`cliff_h`) are delivered but not placed.
* Character: hair, face, the idle, the shirt at night and footprints are as in round 1.

## Skills

Installed in round 1 (`pnpm dlx skills add ... -g -y`): `cloudai-x/threejs-skills`, `dgreenheck/webgpu-claude-skill`,
`majidmanzarpour/threejs-game-skills` (updated), `mengto/skills@threejs-weather`,
`emalorenzo/three-agent-skills@three-best-practices`, `playableintelligence/game-creator@game-audio`, and from
`scottstts/threejs-awesome-graphics-agent-skills`: threejs-spectral-ocean, threejs-precipitation-surfaces,
threejs-volumetric-clouds, threejs-procedural-materials, threejs-temporal-surfaces, threejs-procedural-animation.

Used while building: webgpu-threejs-tsl, threejs-fundamentals, threejs-shaders, threejs-postprocessing,
threejs-loaders, threejs-animation, threejs-game-director, threejs-aaa-graphics-builder, threejs-gameplay-systems,
threejs-debug-profiler, threejs-qa-release, threejs-audio, game-audio, threejs-game-ui-designer,
3d-ultra-realistic-water, threejs-spectral-ocean, threejs-water-optics, threejs-atmosphere-aerial-perspective,
threejs-weather, threejs-precipitation-surfaces, threejs-procedural-vegetation, threejs-shadow-systems,
threejs-screen-space-ambient-occlusion, threejs-bloom, threejs-exposure-color-grading, threejs-procedural-vfx,
threejs-camera-direction, threejs-visual-validation, game-feel, playwright-best-practices.

## Round 4: what changed

Measured first (`E:\shots\island\round-04-base\perf\`), then the hard rules, then the look. Final numbers in
`E:\shots\island\round-04\perf\perf.md`; load times from `scripts/loadtime.ts` (now also bytes, long tasks and the
longest gap between animation frames).

* **Frame rate.** Two main-thread costs were three.js bookkeeping, not rendering. (1) Shadow passes draw every caster
  with one shared override material and copy the caster's `alphaTest` onto it; the setter bumps the material version
  whenever the test turns on or off, so with leaves and trunks interleaved nearly every shadow draw recomputed its
  full material cache key (a quarter of the frame). `Engine.ts` makes that setter skip the bump on shadow-pass
  materials (a render object of the override always draws one source material). (2) The vegetation re-culled and
  re-uploaded every instance list every 20th frame even with a still camera (a 40-80 ms stall whenever the GPU queue
  was full); it now re-culls only when the camera moves or turns. Result: uncapped lowest 60.9 -> 67.4 fps, 23 -> 29
  of 30 combinations at >= 70; capped 66.7 fps with p99 15.1 ms everywhere.
* **Loading.** (1) three r186 puts an instanced mesh's uuid in its render cache key, so every InstancedMesh built its
  whole node graph again (~15-20 ms each, ~400 of them) for shaders it then de-duplicated. `core/instancing.ts`
  `shareInstancing()` turns three's instancing off on a mesh, gives it a geometry copy with the matrices as named
  per-instance attributes `iM0..iM3` over the same array (synced from `instanceMatrix` in `onBeforeRender`), applies
  them in a `NodeMaterial.setupPosition` hook (position, previous position for TRAA, normal), and the render-object
  lookup sees one uuid for all of them (`Engine.ts`). 395 -> 165 builds. (2) `tools/halve-glb.ts` halves the largest
  textures of chosen GLBs by dropping the top mip of their UASTC KTX2 (no re-encode; stacks, cliff kit, boulders,
  ledge, canopy, young palms, hero) and moves byte-identical atlases shared by several GLBs to `assets/shared/`.
  (3) Priming in 14 batches, each frame drawing only its own batch. First visit 15.6 -> 9.1 s to the first frame
  (17.3 -> 10.7 s to ready), returning 13.9 -> 7.5 s, 170.9 -> 129.1 MB, longest frozen frame 4.1 -> 1.2 s.
* **Day cycle.** The exposure meter's sky term and the sun's light now fade through the horizon instead of switching
  at sun height -2 degrees, the lit-face metering ramps in over the first degrees after sunrise, a moonless sky lets
  the exposure open further (readable pre-dawn), eye adaptation keeps pace with a time-lapse clock, and the
  environment map and the sky LUTs re-render as soon as the sun (or the weather) has moved, not on a real-time
  cadence (in a 24 s day that cadence lagged half an hour of twilight, then jumped). `timelapse_day`: worst one-frame
  jump 150 -> 37 luma; dawn ramps over ~10 frames.
* **Rain.** The rain haze is a neutral grey-green (a blue-grey one read as frost on the forest) at ~2 km visibility,
  wet leaves darker and greener, a squall raises the FFT sea (`amplitudeU` up to 1.75x: steeper chop, whitecaps,
  slate water), streaks are a 1/50 s exposure, rain cells pass with bursts and lulls.
* **Sea.** Whitecaps: the Jacobian foam history of this sea only reaches 0.2-0.5, so the caps now start there (they
  began at 0.64-0.75: none ever showed); a trade-wind day shows a scattering, a squall broken streaks. A facet tilted
  away from the viewer no longer mirrors the environment's ground half (brown troughs in the chop); cliff white water clings to the wall and backwash lace lingers through the set; no shore surf past the
  island tile's edge.
* **Distant forest.** Crown stand-ins are wider with two octaves of lumps and lit as a canopy facing up (the bubble
  wrap was a sphere's terminator round every crown); open grass is a deeper olive from afar; humid trade-wind haze
  (~1.7e-4 /m: ~16 % at 1 km).
* **Wind.** Gusts and lulls roll across the island downwind, and the sway runs on two unrelated periods per part.
* **Night.** Dimmer moonlight on open sand; under the canopy the eye opens up to 6x (the jungle was black).
* **Boats.** Moored canoes ride the water the sea shows there (the probe damped by depth as the shader damps it):
  in the shallow cove they keep their waterline instead of heaving through still water.
* **Harness.** `ready()` waits for the loading screen to leave the page; the game records `ready` itself; `pick()`
  updates the camera first; clips are always 1920x1080 (ffmpeg pads odd sizes). The village spawn-to-jetty walk was
  checked: not stuck.

Final measurements (16:35-16:50, game closed, GPU lock held; other apps kept the GPU at 5-30 %): uncapped 29-30 / 30
combinations at >= 60 fps (lowest 69.5 after re-measuring the rain row, which overlapped outside load in the full
run); capped 64-66.7 fps with p95/p99 15-20 ms (an earlier quiet run at 15:20 held 66.7 fps, p99 15.1 ms in all 30).
Load: first visit 9.1-10.0 s to the first frame, returning 7.5-8.3 s, 129.1 MB, longest frozen frame 1.0-1.8 s.

* **Frame pacing.** The auto cap paces evenly (`Engine.pace`): a rate held only most of the time alternated 15 and
  20 ms frames on the 200 Hz screen (judder). With more than 4 % late frames in the last 120 it steps down a divisor
  (66.7 -> 50 fps, a steady 20 ms; never below 45 fps) and back up on trial after 8 s with the main thread's p90 under
  0.6 of the faster frame, the wait doubling after a failed trial. Checked: jungle, waterfall and beach while running
  hold a uniform 15.0 ms; with 13 ms of extra main-thread work per frame it drops to a uniform 20 ms within half a
  second and returns to 15 ms 8 s after the load goes. `?fps=<n>` still fixes the rate.

* **Pandanus** (`assets/veg/palms/pandanus.glb`, round 3): built by `tools/blender/palms/build_pandanus.py` after
  `make_textures.py` and `make_pandanus_tex.py` (bark tile from the CC0 palm_tree_bark scan, the rest procedural),
  optimised with `tools/optimize-glb.ts`; planted by `Vegetation.ts` as lone trees and clumps of two or three on the
  beach berms, rock shelves and cliff tops. Credited in CREDITS.md.

### Round 4, second session (17:00-18:00)

* **Waterfall.** The splash particles took all their random values from their id, so each replayed one trajectory
  every lifetime and the curtain repeated every second: they are re-seeded every lifetime (the lifetime itself stays,
  so ages never jump) and the plunge surges on two unrelated periods. The pool's impact rings are stronger, reach
  further and are warped by noise with slowly swelling strength; lace is carried outward from the boil (two flow
  phases crossfaded). The drifting foam over the outer pool is still faint.
* **Effects and the normal target.** `core/fx.ts` `effectMRT()`: spray, falls splash and mist, rain streaks and
  splashes, village smoke, flame and glows write the world's up into the scene pass's unblended normal target (as the
  character's effects do), so GTAO no longer draws squares round puffs.
* **Rain.** `atmo.deck` scales the overcast dome, its ground bounce and the rain haze: heavier cells darken the deck
  to ~0.65, lulls lift it to ~1.35, the gathering front darkens it, the clearing has sun breaks. `timelapse_rain`'s
  downpour now moves between ~72 and ~95 luma (it was a flat 84-87).
* **Summit "glitter column".** It was the far gulls (a ragged column of specks down the sea from the gallery), not
  the glints: birds fade out between 500 and 800 m from the camera. The sea's sparkles were already a field.
* **Lagoon.** About a third of the open-sea field reaches behind the reef (was an eighth: glassy); whitecaps only in
  water deeper than 3-10 m.
* **Loading.** The overlay starts to fade once 70 % of the last pipelines are compiled (first frame ~0.5 s
  sooner). Overlapping the shader priming with the asset loading was tried and reverted: the main thread is the
  bottleneck in both (shader builds ~4 s, GLB parsing and scattering ~2 s), so the plants arrived later and the first
  frame moved from 8.9 to 11.7 s. A few seconds needs fewer or cheaper node builds (the CSM shadow node in every
  lit material), not reordering.
* Measured 17:47-17:57 with the GPU lock: capped 66.7 fps, p99 15.1 ms in all 30 combinations (the pacer never stepped
  down); uncapped 30 / 30 >= 60, lowest 67.3 (waterfall rain). Load: first visit 8.3 s to the first frame (10.0 s
  ready), returning 7.0 s (8.6 s), 129.1 MB.

### Gotchas from round 4

* `shareInstancing()` meshes have `isInstancedMesh = false`: three's raycast still works (it is the class method), but
  anything that tests `isInstancedMesh` treats them as plain meshes. Their `count` still sets the instance count.
* A `Material.alphaTest` setter patch (Engine.ts) applies to shadow-pass materials only.
* The village shot camera stands halfway out along the jetty, where the cove is only 0.2-1 m deep: the pale water
  there is real shallows, not a missing sea.

### Still weak (round 4)

* Start-up is still ~9 s on a first visit: 165 node builds (~20 ms each) on the main thread, the first priming
  frame ~1.2 s. Next: a cheaper lit-material graph (the CSM shadow node is a large share of every build) or fewer
  distinct materials.
* Payload 129 MB: the jungle floor and understory atlases (2K), the terrain and kit textures (1K) are the bulk.
* The noon glitter seen from the summit is a one-pixel column (the
  unresolved-slope roughness does not reach it); the beach breaker inside the reef lagoon is small.
* Rain brightness is flat through the downpour (exposure compensates the deck's small changes).
* Character (face, hair, outfit, shoes on the beach) and the falls' looping impact are as in round 3.

## Round 4c (short session against critic-04)

* Lighthouse sunset shot: the aim swings 38 % of the way from the sun toward the village, so the canopy and the west
  coast fill the lower half and the sun path sits at the right (straight into the sun the frame was only sea). The
  noon gallery shot is tilted up about 5 degrees off the near crowns.
* Village backdrop: the bare ground and the thinned forest are measured from the hut belt (`villageDist` in
  layout.ts) instead of a 50-110 m disc round the centre, so the hill right behind the back row is forest. Inland,
  40-50 degree slopes are overgrown rather than painted rock (the beige patches on the hill were rock on steep grass).
* Beach scrub grows in runs of 3-6 overlapping, half-buried mounds along the berm, a ragged hedge instead of balls.
  The extra random draws shift every vegetation layer placed after the scrub (pandanus, inland scrub, the
  rainforest), so jungle and hill views differ in detail from round 4's captures.
* Night: the moonlit exposure cap is 11 (was 16), so the sand is a dim blue-grey. The moon now rises near sunset,
  so at dusk it is just clear of the sea off the beach.
* Cliffs: the wall's white water is measured from the drawn rock foot (5-10 m out from the baked shoreline, where
  the kit meshes overhang), with a stronger band and backwash lace; whitecaps stay below full cover so they are torn
  lace, not solid chips; the kit rock has runnels, bedding lines and grit, and dry faces are rougher.
* Waterfall: the body is near opaque white; the sheet no longer receives the shadow map (the rim's straight shadow
  made the seam), the gorge march darkens it under a low sun instead; bigger, stronger splash and mist; wider boil.
* Jungle: under the canopy by day the exposure opens about a stop. Understory stems, stumps and logs are desaturated.
* Harness: one condition table for `shots` and `perf` (`perf` crashed on `afternoon`); the preview server the harness
  starts is killed synchronously, even if closing the browser throws.

### Still weak (round 4c)

* Cliffs: no burst of spray up the wall (the white water stays on the surface); the rock's large lumps are geometry
  and still read soft close up.
* Waterfall: the pool in front shows little foam and a reflected stripe of the falls; the splash reads as soft puffs.
* Jungle: one leaf-litter texture; some sunlit trunks read warm orange in the afternoon.
* Lighthouse: the near crowns under the gallery are still leaf-clump blobs (kept out of the authored frames).

## Round 5 (one builder session against critic-04's list)

Captures in `E:\shots\island\round-05\` (shot camera, 6 places x 6 conditions, plus `dev\r5*` close checks);
before = `round-04c\`. Baseline and final measurements in `round-05-base\perf\` and `round-05\perf\`.

* **Waterfall.** The pool no longer mirrors the falls (the white stripe on the water). The sheet carries clumps a
  metre or two across that tumble down with the water, thin bright threads (ridges of fine noise), a denser, more
  opaque body and a sky-lit glow (white water is lit by the whole dome and by light scattered inside the foam: a
  desaturated sky term, `whiteSky()`, also used by the splash and mist; with the zenith's blue the shaded afternoon
  falls glowed blue). A churn skirt (`falls_boil`: a low open drum round the plunge, flaring as it rises, cut by
  rising noise into clumps) hides the seam where the sheet met the pool and gives the foot a solid white mass. A
  third of the mist is a low cloud hugging the plunge. The pool's boil is wider and carries more lace across the
  pool. The spray soaks the kit rock (wider, higher reach, darker) and the terrain banks and lower walls round the
  pool (near black, a little green).
* **Cliffs.** Spray emitters stand at the drawn rock foot (7 m out from the baked shoreline on sea cliffs, as the
  surf foam is since round 4c): the bursts rose inside the overhanging kit meshes and were never seen. A third of each
  burst is a sheet thrown straight up the wall; bursts are larger, more numerous and chunky; the mist they leave stays
  soft (hard-edged it read as discs). The kit rock has lava-flow strata every ~2.3 m (a sun-catching lip tilted up
  over a dark undercut, broken along the face, wandering in height), vertical cooling joints, and the scan's normals
  at 1.7x. Its per-vertex noises are packed four to a varying: the stacks' vertex stage had hit WebGPU's 16 outputs.
* **Jungle.** The floor layer is sampled twice (turned and rescaled) in drifts, over damp-soil, algae-green and
  dry-leaf patches (per-vertex noise); the litter meshes get per-patch age, tone and greening; any strongly orange
  plant texel (the stems in the understory atlas) is pulled to a dull brown-olive; the forest floor sees more sky
  (terrain AO under the forest 0.32 -> 0.58).
* **Lighthouse.** Past ~50 m the canopy leaf cards are broken into leaf-sized lumps, holes and shade (two texture
  taps of the lace pattern: procedural noise there cost ~20 fps in the jungle, in the shadow passes too), so the
  simplified crowns under the gallery no longer read as single leaves two metres across.
* **Village at night.** A moonlit haze (`nightHaze` in the aerial perspective, with the night sky's own glow as its
  colour) steps the ridges back; foliage, crown stand-ins and the canopy shell get a night sky fill (`nightFill`),
  so palms and crowns separate from each other and from the sky.
* **Main thread.** The sun probe's occlusion query was drawn in every shadow cascade as well, so three created and
  destroyed a query set and its resolve buffer per pass every frame (~1 ms of the main thread): it is now visible
  only in the main camera's pass (`scene.onBeforeRender`).

### Gotchas from round 5

* WebGPU allows 16 vertex outputs; a lit node material with a few `varying()`s is close to it. Pack per-vertex
  scalars into a `vec4` varying (RockKit `kitMaterial`).
* Procedural noise (`mx_noise_float`) in a foliage material runs per leaf fragment in every shadow cascade too: use a
  texture tap or a varying.
* **Headless pacing.** In headless Chrome the auto cap steps down to 50 fps nearly everywhere even with shadows off
  (main thread 5 ms, GPU 1 ms): headless frame ticks are not a real display's vsync, so the pacer sees late frames
  that are not there. Judge headless runs by the uncapped numbers; check the capped pacing headed.
* The GPU lock (`E:\tmp\island\gpu.lock`, `withlock.sh`) is shared with other sessions on this PC. `withlock.sh`
  breaks a lock older than 20 min even if its owner is still running (a long clip render holds it longer).

## Round 5b (perf-5: the jungle and waterfall frame rate)

* **Cause.** Not the main thread: the jungle and the waterfall are GPU-bound (fragment-bound: half resolution doubles
  the frame rate). The "14-17 ms of CPU" of critic-05 is the main thread blocked in `writeBuffer` /
  `createCommandEncoder` behind the GPU, and the GPU column missed the scene pass (fixed, see TESTING). With every pass
  counted the jungle reads ~13-14 ms of GPU, the waterfall ~11-12. Hiding the rainforest trees takes the jungle from
  ~55 to ~86 fps, the midstorey ~4 ms more: overdraw of alpha-tested leaf cards, each layer shaded in full.
* **Fix.** Round 5's canopy-card breakup was the regression: the shadow passes measured its distance from the sun's
  camera, so every leaf of the forest ran the two lace taps and the alpha change in every cascade. It now measures
  from the player's camera (`glbU.viewPos`) and skips the taps on near leaves (a branch with explicit gradients).
* **Tried and dropped.** A depth pre-pass for the leaf materials (an alpha-only pass writing depth, then the leaf
  material depth-equal without discard). Gotchas found: three r186's reversed-depth table maps `EqualDepth` to
  not-equal (ask for `NotEqualDepth` to get equal); `colorWrite = false` drops the alpha test (blend Zero/One
  instead); the two pipelines' depths differ by more than a 1-unit polygon offset (-4/-4 with reversed depth). With
  discard kept in the main pass it was slower (twice the leaf vertices, no early rejection). The depth-equal variant
  did not take effect in the time box: still the largest win left for the jungle (72 fps needs ~3 ms off the leaves).

## Round 6 (one builder session against critic-05's gaps)

Captures: before (master) `E:\shots\island\round-06\before\`, after `round-06\after\`, side-by-side crops in
`round-06\compare\`. Perf: `round-06\perf-master-A`, `perf-r6-A`, `perf-master-B` (full 30 rows) and the interleaved
jungle/waterfall runs `perf-ab-*`.

* **Village at night.** The lighthouse beam's hard wedge was the scene fog: an additive cone with fog on adds the haze
  colour over its whole silhouette. The beam material is now unfogged, and the light is worked out from the view
  ray's closest approach to the beam axis (a gaussian ~2 degrees wide, falling off as 1/(r sin) with distance and
  brighter looking into the lamp), so it is a soft shaft with no mesh edge. The night haze is ~2.4x denser (still
  capped, so the far sea keeps its dark) and the moonlit sky fill on foliage favours faces turned up, so the crowns
  of the backdrop step back in paler layers. The treeline is still dark; it is a night shot, not a moonlit vista.
* **Waterfall in afternoon shade.** The pool's sky term was the zenith's blue (`particleSky`): with no sun on it the
  foam and the body went navy. It now uses the desaturated `whiteSky()`, at about twice the strength on foam (spray
  is lit the same way), and the tea-green body is a little lifted. The churn drum's height fade multiplies instead
  of cutting the fine noise, so its top is soft clumps, not a fringe of white petals.
* **Cliffs.** The kit rock has fractured blocks on the sea-cliff faces: a 2D cell pattern in the plane of the face
  (cells ~1.45 x 1.05 m, rows along the strata), each a facet with its own slight tilt and tone and a dark crack round
  it, inside an `If` so the gorge's rocks (same material) skip it; faded out past 170 m. Strong, it read as
  flat-shaded Voronoi polygons; the shipped strength is a hint. The spray is thrown 1.2-4 m/s out from the wall and
  lives longer (3-5 s): the drawn faces lean out over the foot, and a sheet hugging the foot line climbed inside the
  rock and was never seen.
* **Jungle.** Under the canopy (`atmo.underCanopy`, from main.ts's `canopyK`, faded out within ~40 m of the plunge
  pool so the gorge stays clear) the aerial fog adds a dark green wall: optical depth 0.019/m past 7 m, capped at 1.4,
  coloured by the light through the crowns. It closes the sightlines at 20-40 m. The same signal shortens the
  midstorey and understory cull range to 55 % (`Vegetation.reach`, species flagged `shrink`), so the leaves hidden by
  the haze are not drawn: that pays for the haze and the floor work. The rainforest bark (`canopy_bark`) is darker,
  flatter and greener toward the foot. The litter tile is 3.7 m (was 2.8), its normals flattened by 30 % and its
  colour duller and less orange, so the floor reads as damp leaves rather than gravel and the sunrise floor is brown.

### Gotchas from round 6

* Additive effect meshes (beams, glows) need `fog = false`: the fog blend adds the haze colour over the silhouette.
* `look.ts --eval` runs a plain expression: no top-level `await` (return the promise; Playwright waits for it).
* Several source files are CRLF: scripted string replacements must match `\r\n` or edit line by line.
* Reading a full 1920x1080 PNG into the agent can hang; compare downscaled JPEGs (ffmpeg hstack) instead.

## Round 7 (small releases against round 6's open gaps)

Captures in `E:\shots\island\round-07\` (`before\` = round-06 master, `after\`, `compare\`); interleaved perf in
`round-07\perf-ab-*`.

* **Night village.** The moonlit night haze over the land glows ~2.6x brighter (only with the moon up and a clear
  sky, and only within ~2.5 km: `nearLand`), so each ridge of the backdrop steps back a paler blue-grey and the palms
  stand out against it; the far sea keeps its dark.
* **Cliff spray.** Part of the burst particles (40 % of the non-mist ones, on waves with `hit` > 0.35) are a tall
  column: 22-34 m/s up with light drag, 1.7-2.5 s, 10 m puffs with the soft mist profile so they merge into one
  plume. Same particle count. They reach about a third of the way up the 50-80 m walls on the strong hits.
* **Waterfall.** Four basalt blocks stand on the crest (poolRocks, placed last so the rim's other rocks keep their
  random draws; given the crest's height explicitly: the usual settling on the lowest footprint corner sank them
  20 m down the face behind the sheet), breaking the straight lip. The sheet itself starts in lobes (`lipCut`),
  and the pool's foam covers more round the plunge.
* **Jungle.** The pale "gravel" in the jungle shot is not a trail: it is the litter layer in a sun fleck (a per-layer
  tint showed it). The litter is sampled a mip blurrier (`bias` on the layer samplers) and lower in contrast, so its
  small dry leaves stop reading as stones. Real trails (`dirt`, the laterite scan) are pressed toward their mean
  colour, normals halved, the tile 3.8 m, blurred 2.5 mips and darker under the forest. The rainforest bark's white lichen blotches
  are pulled down to the bark tone.
* **Rock fracture cells** are a 2x2 branch-free search with jitter 0.5 (was 3x3 with branches): the same look, a
  smaller node graph to build at load and less per-pixel work.
* **Loading.** `?primeb=n` sets the number of shader-priming batches for A/B load measurements. Fewer batches (8)
  was no better (9.6 and 11.1 s against 10.3 s at 14: noise). Priming while the character still loads (instead of
  after it) won ~1 s on two first visits but starved the plants' parsing and scattering on the main thread (plants
  at 6-10 s instead of ~3.5 s): one first visit took 13.6 s and returning visits got slower, so it was reverted, as
  round 4's wider overlap was. In this session round 7 and master both load in ~10.2 s (first frame, three
  alternating pairs); round 6's 9.05 s was a faster session.
* **Capped pacing, headed on the secondary screen** (`ISLAND_DISPLAY_FORCE=secondary`: DISPLAY2, portrait
  1080x1920, emulated 1920x1080 viewport): the page measured 200 Hz and capped at 66.7, but the pacer stepped down to
  50 fps in 28 of 30 combinations, the beach at noon included (GPU 9 ms). With Wallpaper Engine running (42 % GPU at
  idle clocks) and the window composed on the second screen, that does not measure the game's own headroom; round
  4's headed run on the primary held 66.7 in all 30. The real check is a headed run on the primary with Wallpaper
  Engine paused.

### Gotchas from round 7

* From below (the waterfall shot), anything set back from a crest hides behind its edge: lip props stand on it.
* `look.ts` and `session.ts` keep a persistent Chrome profile, which can serve a stale `index.html` (and so the
  previous bundle) after a rebuild: pass `--fresh`, or use `pnpm shots` (always a fresh profile), to check a change.
* Don't `pnpm build` while a harness job runs from the same folder: the preview serves `dist\` and the next page load
  picks up the new build mid-run.

## Round 7b (the update video's three faults: white pool, lines in the sky, a soft milky picture)

Before/after crops in `E:\shots\island\update-r7\fix\`; probes in `E:\tmp\island\r7fix\` (`scripts/_r7probe.ts`: capture
mode at flyover poses or set cameras, hidden objects, `--dsf`, `--bias`); interleaved perf in `r7fix\perf-ab-*`.

* **Lines in the sky.** The birds: three r186 applies the instance matrix *before* `positionNode`, so the wing beat's
  `positionLocal` was a world position. Every vertex was lifted by |world x| sin(stroke): a gull at the village
  (x ~ -470) became a sliver ~100 m tall, sub-pixel wide, dashed, flickering with the beat, in play and in capture.
  The stroke is now worked out on `attribute('position')` and turned into the world by the bird's own quaternion and
  size (per-instance attributes).
* **White pool.** Rounds 6-7 raised the foam: a scatter term over the whole pool (`exp(-0.03 r) * 0.9`, still ~0.5 at the
  banks) with a 1.42 gain put the threshold under most of the lace pattern, and the foam got 2.2x the sky. The lace
  pattern's values sit around 0.3 (`R` median 0.30, p90 0.63; `A` is a web of lines, zero for half the texture) and its
  mips average toward that, so any threshold near the mean is all-or-nothing. Now: a churn solid under the white-water
  drum and broken into clumps past it, a band of streaks (the `A` web drawn out 32 x 7 m along the flow, holed by
  bubbles) drifting toward the outflow, the rest clear; a darker tea-green body, paler where the plunge fills it with
  bubbles; foam at 1.1x the sky. `E:\tmp\island\r7fix\foamplan.py` previews the mask in plan from the real texture.
* **Falls seam.** GTAO sees only opaque depth: over the falls it computed the rock's occlusion behind the water, and
  the mist sprites replaced the normal target with "up" over their whole screen squares, so the AO cut the sheet into
  lighter and darker blocks with a hard horizontal edge. A per-pixel AO weight target (`aow`, RGBA8): opaque surfaces
  write 1, it is blended premultiplied at the pass level, and the falls sheets, splash, mist and churn write
  (0, cover), leaving w (1 - cover). A material's own `mrt().setBlendMode()` is ignored (three builds the pipeline from
  the pass's MRT), and an R8 target fails (the blend reads the fragment's alpha).
* **Haze.** 1.4e-4 -> 1.0e-4 /m (~30 km visibility): seen from the air the sea went milky a couple of kilometres out.
  The veil flying into the low sun at 32-34 s is the aerial perspective's in-scatter toward the sun (bloom and Mie g
  barely change it); the flyover's exposure bias now also holds back stretches metered over luma 100.
* **Video.** `pnpm flyover` renders at dpr 1.5 (2880x1620; `Page.captureScreenshot` needs `clip.scale = dpr` or it
  resamples to CSS pixels), downscales with lanczos and error diffusion to 1080p and 1440p, x264 `slower` 2-pass to
  ~97 MB with `aq-mode=3`, no tune.
* Not a render fault: the dark strip at the left edge of the reported pool screenshot is in neither the frames nor
  the encode (column means checked over the whole video).

## Night tools (the torch as a light, the Find pulse)

* **The torch is a light.** One `PointLight` (`torch-light`), made in `main.ts` before `setSunLight` and handed to it,
  so the plants, trunks, cliffs and rocks count it in their light list too (they still ignore the lamps). It exists
  from the start at intensity 0: nine lights, always, and lighting the torch compiles nothing (walk S41, S28). `Game`
  puts it 0.3 m over the flame of the torch in the hand and sets `TORCH_LIGHT.shown * fade / exposure`: held steady
  against the camera's exposure (11x at night, six times that again under the canopy), as the ground disc it replaces
  was; without that the watch room and the jungle floor burn out. On land and on the raft, not while swimming. The
  near marks' paint keeps its own rule (night >= 0.5, standing on the ground).
* **What a light costs was measured on the integrated Radeon 780M** (no RTX 4060 that day, 20-32 fps uncapped): three
  rounds of none / one (lamp-lit surfaces) / one (plants and rocks too) / eight lights gave -0.7%, +0.7% and +1.2%
  against a round-to-round noise of up to 7%; 64 lights cost about 17%, so roughly 0.3% a light. The 5% rule set
  beforehand could not be resolved at that noise; the wide light was kept on the user's decision. Not measured on the
  RTX 4060 or an iPad. `pnpm perf --out <folder>` writes somewhere other than `E:\shots\island`.
* **The Find pulse replaces the always-on helper arrow.** G (touch: a fifth button, Find) shows the arrow and distance
  to the nearest thing to find for 4 s: the nearer on the map of the waiting story place and the hidden things, on
  both difficulties. Then it recharges, 10 s on Easy and 20 s on Hard, shown on the marker and on the button
  (`data-ready`, `data-charge`). Rules in `src/game/pulse.ts` (pure). Nothing is saved: a reload starts ready. With
  nothing to point at it says so and costs nothing. The bag's switch is now beeps only (`finder` in the save).

### Gotchas
* A function declared inside a `page.evaluate(() => ...)` callback in a tsx script fails in the page with
  `__name is not defined` (the runner wraps named functions); keep such callbacks to plain statements.
* `src/main.ts` has CRLF line endings; the other sources have LF.
* The village huts' fronts have real lamps: to see what the torch adds to a wall, face a hut's back wall.

## Story spine (the keeper's log leads, and needs what the player builds)

* **Thirteen steps.** The first eleven keep their ids and order; `marks` (see all five of the captain's marks) and
  `captainChest` (his chest on the palm islet, which gives the sail) are appended. The save's shape did not change and
  nothing restarts: an old save keeps its step, and `settle` (rules.ts) walks a save past `marks` when it already
  holds five and past `captainChest` when the sail was already given. `Game` settles a save as it loads.
* **Three gates.** A step may carry `needs`: the rod in the bag to hook the tin, the torch in the hand (day or night)
  to read the keeper's last entry, the raft berthed within 30 m of the skerry (`BERTH_NEAR`, from the save's `raftAt`)
  to open the locker. A refusal returns the same save and a line that names the thing. Calling the raft to the
  skerry's post counts the same as sailing it there: the save does not tell them apart.
* **Two locks.** A step may carry `lock`. E opens the lock in the book; the last slot filled tries the code; a wrong
  code costs nothing. The sea chest takes three signs that spell one of twelve short words (`CODE_WORDS`), chosen by
  the save's seed: Easy's first-stone page shows the three signs to copy, Hard's gives a riddle and the stone's half
  of the cipher key. The captain's chest takes his five marks' pictures in the seed's order (`markOrder`): his letter
  gives the order, in words on Easy and in cipher on Hard. A new hunt (new seed) changes both codes; two seeds may
  share a code.
* **Each mark has its own 5 x 5 picture** (`voyage.ts`), built in the world as small boxes of the existing red or
  night paint (`Landmarks.picture`), drawn in the bag once seen, and on the lock's buttons. The marks are a chapter:
  until step 11 waits, `seeMark` records nothing, the night paint stays dark and the bag has no marks part.
* **Every new page opens in front of the player** (`Journal.openPage`) and stays until closed (J, its button, the
  surround, the Bag button). It replaces the "new page" banner. While it or a lock is open the game takes no E or G.
* **The Find pulse follows the story.** If the waiting step needs a thing the player does not have, it leads only to
  that thing's unfound parts; while `marks` waits, to the nearest unseen mark; otherwise as before.
* After the story, the last step's place stays live so the chest can be looked into ("The chest is empty now.").

### Gotchas
* `story.ts` now imports `voyage.ts` (marks, chest) and `Save.ts` (`rng`); `voyage.ts` must not import `story.ts`.
* A page that lists places in an order must name each place once: the check finds a place by its name in the text.
* A first touch builds the touch buttons for the rest of the page load. At 640 x 360 the Look and Bag buttons then lie
  over some of Hard's thirteen lock buttons. Not fixed (the touch buttons are not hidden while the book is open).
* The walk's `giveParts` rewrites the stored save and reloads; never call it inside `noCompile`.

## Ship thread (the first side mystery: the crew, the questions page, the ship's bell)

* **A side thread, beside the log.** `src/game/thread.ts` holds all of it as pure data and rules: the four crew, the
  captain's and the ship's names, the bell's place and code, the pages, the questions. It never touches `story.ts`,
  `rules.ts` or `pulse.ts`, no log step waits for it, and it waits for no log step. The later threads (keeper,
  village) should copy this shape: one module, things in `ITEMS`/`MADE`, one device, one question answered.
* **No new save key.** A crew find is a hidden thing of kind `story` (appended to `ITEMS`, so it is in `found`); the
  confession is a `MADE` thing of kind `story` (in `made`). `isThreadThing` keeps both out of the bag's "Other
  things"; they show on the questions page, each with a Read button that opens its page again. Old saves load as they
  are. `scripts/check-mystery.ts` S62 holds the first seventeen things' spots to a recorded baseline.
* **The code is dealt by the seed.** `watchOrder` (who kept which of four watches) and `bellCounts` (1 to 4 bells,
  each once); the code is the counts in watch order and is never 1-2-3-4 (the first two watches swap). Easy: each
  find says its watch and its bells, and the bell's page lists the order to copy. Hard: each find says its bells and
  whom it woke; the last watch "woke nobody" and the first is the one nobody woke, so exactly one order fits (S63
  tries all 24 on 200 seeds).
* **The bell** (`Landmarks.shipBell`, at `BELL.at`, about 20 m from the signal stand) is a `Target` of its own, not a
  story step. `ringBell` refuses with the same save and a line until all four finds are made, asks for the code,
  refuses a wrong order, and gives the confession once. Each tap on the bell's page rings that many strokes
  (`Game.toll`): three sine partials through `blip`, counted in `strokes` before the mute test so the muted walk can
  read them from `state()`.
* **The questions page** (`questionsView`) lists what is unexplained: who left the gifts (answered by the log's
  `shelter` step), the ship (this thread), and whose seal coat it was (opened by the bell, and marked "not told yet":
  the follower thread answers it). A question's or fate's text must hold no figure and no number word (S65), or it
  could give a code away.
* **A find's page** opens in front of the player on pickup through `Journal.openPage(entry, heading)`; the heading is
  the thread's own, not the keeper's-log one.

### Gotchas
* The walk's S36 hands the pulse over from the hidden thing farthest from the first stone on seed 1 and picks it up.
  A thread find there would open its page over the arrow, so the walk chooses the farthest thing that is not a thread
  thing (`isThreadThing`); the keeper's finds on the west shore are farther than anything else.
* Crew stand-ins (`placeholders.ts`) use only `mat()` colour, roughness and metalness triples another stand-in
  already makes: a new hunt places them in play, and a new material would compile a pipeline then.
* The bell's four buttons are 56 px and left-aligned: at 640 x 360 they end left of the touch buttons (x >= 360).
* `checkThread` needs the stored save as text; the walk's older `storedSave` returns it parsed.

## Keeper thread (the second side mystery: the slate, the last walk, the tide post)

* **Same shape as the ship thread.** `src/game/keeper.ts` holds all of it as pure data and rules; `thread.ts` only
  asks it for the question and the pages. Three hidden things of kind `story` (`keeperLantern`, `keeperStick`,
  `keeperBoots`: `ITEMS` 21 to 23) and two `MADE` things (`tideTable` from the slate, `keeperNote` from the post). No
  new save key. `scripts/baselines/spots-21.json` records where the first 21 things lie on seeds 1 to 200; S73 fails
  if the file is missing or any of them moves.
* **The tide is a rule, not a moving sea.** `TIDE_PARTS` cuts the day into morning, midday, evening and night;
  `tideMarks(seed)` deals the marks 1 to 4 to them, each once; `tideMark(seed, hour)` and `lowWater(seed, hour)` are
  what a later thread (the sea cave) should ask. The sea itself stays at height 0. In the world only the tide post's
  brass pointer moves (`Landmarks.setTide`, one mesh, snapped each frame to the mark for the hour).
* **The walk.** The slate stands by the keeper's house (`SLATE.at`) and says the keeper went down to the tide post on
  the west beach; the three finds lie along that walk, each farther from the lighthouse and nearer the post than the
  one before (S73). Each find's page and the slate carry one line of the table. Easy: a part of the day and its mark.
  Hard: the slate says the marks are 1 to 4, each once, and each find says how many marks the water rises or falls
  between two neighbouring parts; exactly one of the 24 tables fits (S74 tries them on 200 seeds).
* **The post** (`Landmarks.tidePost`, `POST.at`, a `Target` of its own). `readPost` always tells the part of the day
  and its mark. With fewer than four lines it says how many are known and points to the slate. With four it opens a
  page (`LockView.kind` `tide`: four word buttons, one choice) asking which part of the day to wait for. A wait moves
  the clock to that part's wait hour and redraws the sky, as a rest on a bench does; a part that is not low water
  keeps the save and says the box stays shut; low water gives the keeper's last note once. The page lists the lines
  known (Easy: the whole table, with the lowest named), so nothing has to be remembered.
* **The questions page** gains "Where did the keeper go?" between the ship's and the coat's: it appears with the
  slate, any find or the note, shows a row for each thing left on the walk, and is answered only by the note. The
  coat's question now also opens with the note, and shows each fact only once its teller (the bell, the note) has
  told it. Keeper facts and rows hold no number word and no part of the day (S76).

### Gotchas
* A wrong wait still moves the clock. That is meant: the child sees the pointer stand at another mark.
* The pointer is built by its own `KitBuilder` into a group of its own, from the brass material the bell already
  uses: nothing new compiles, and moving it is a change of `position.y`.
* The post's page hides its slot row and "Start again" by CSS (`data-lock="tide"`): one tap decides.
* Keeper stand-ins (`placeholders.ts`) use only `mat()` triples another stand-in already makes, as the crew's do.

## Follower thread, first part (the seal, the bone whistle, the flat rock)

* **Where it sits in the story.** The follower is the story's ending (`.claude/story-bible.md`), built as three
  cards. This is the first: the seal is in the sea, the whistle calls her, and she answers. The sea cave with the
  choice, and the haunting's three settings, are the next two. Until the haunting card she always shows.
* **Same shape as the two threads before.** `src/game/follower.ts` holds all of it as pure data and rules. One
  hidden thing of kind `story` (`whistle`, `ITEMS` 24, three spots on three beaches) and one `MADE` thing
  (`sealAnswer`). No new save key. `scripts/baselines/spots-24.json` records where the first 24 things lie on seeds
  1 to 200; S85 fails if the file is missing or any of them moves.
* **The tune** is the whistle's four holes in an order the seed deals (`tune(seed)`). The captain's confession now
  ends with how it begins and the keeper's last note with how it ends (`confessionPage`, `notePage`: the two
  constants are the letters' own words, the functions add the sentence), so both earlier threads must be finished.
  Easy names the holes. Hard gives the three steps between the notes ("3 holes lower"): the captain's one, the
  keeper's two; exactly one of the 24 orders fits (S83 tries them on 600 seeds).
* **The rock** (`Landmarks.sealRock`, `ROCK.at`, a `Target` of its own) stands at the waterline beside the tide
  post. Without the whistle E only looks at it. With it E opens a page (`LockView.kind` `whistle`: four number
  buttons two by two, four slots); each tap sounds a note (`toot`, counted in `state().whistle.notes` even when
  muted) and the fourth tries the tune. `blowWhistle` refuses with the same save and a line: a letter missing names
  the letter, a wrong tune says nothing is lost. The right tune adds `sealAnswer` once; played again it only brings
  her.
* **The seal is a rule and a body.** `sealStep(state, input, dt)` in `follower.ts` decides what she does from the
  player's place, a depth function and her own seeded chances: thirteen modes (`SealMode`), each with a clip
  (`SEAL_CLIPS`). `src/game/Seal.ts` only draws a state. `Game.follow` steps the rule every frame, paused or not.
  Before her answer she keeps to her own water off the west beach (`SEAL.home`), rests flat, rises to watch a player
  within 60 m and dives when one comes within 10 m. Called, she surfaces off the landing, swims in, walks up the
  sand beside the rock, stays while the player is within 30 m (50 s at most) and goes back. The tune played again
  while she is on the sand starts her stay again; played while she is going back, it turns her round. After her answer she
  follows: once a second she looks for the nearest sea at least 2 m deep to the player (`nearestDeep`, rings of 16
  bearings out to 150 m), swims there if the way is short and deep all along, and otherwise dives and comes up
  there. With the player inland she is not drawn. She is not saved: a page load or a new hunt starts her afresh.
* **Her page** opens by itself the first time she lands after the tune that gave her answer, in that page load, if
  the player is on foot within 30 m with nothing open; otherwise it waits on the questions page. Without her model
  it opens at the tune.
* **The questions page** gains "Who answers the whistle, and what do they want?" between the keeper's and the
  coat's: it appears with the whistle, gains a fact for each half of the tune known, and is answered by
  `sealAnswer`. The coat's question gains the fact that the coat is hers.
* **The model** is `public/assets/life/seal.glb` (1.74 MiB): a friend of the author's seal, cut from 53 clips to the
  twelve she plays with `tools/keep-clips.ts`, then compressed with `tools/optimize-glb.ts --maxtex 1024 --maxaux
  512`. The original stays outside `public/`. S87 reads the file's JSON chunk: one skinned mesh, 25 joints, the
  twelve clips by name, KTX2 only.

### Gotchas
* **She is loaded before the game and primed with the island.** `main.ts` awaits `loadSeal()` beside the hero and
  adds her to the scene before `prime`; `Seal.primingOver()` is called after the last priming pass, and only then
  may she be hidden. Hiding is `visible = false` on her root, which keeps her out of every pass. Showing her later
  compiles nothing (S92). She costs two pipelines at load and three draw calls when drawn.
* **If her file cannot be had** `loadSeal` warns and returns `null`; `state().seal` is `null`, the rules are the
  same and her page opens at the tune. The walk checks this with the file's request refused.
* **Her bounds are a fixed sphere** set on the skinned mesh (`mesh.boundingSphere`), because the bind pose's sphere
  does not hold her upright pose and three.js would compute it once and keep it.
* **Her material** is one `MeshStandardNodeMaterial` in `sunLit()`: the sun and the torch only, as the plants are.
* **Her height** is the sea's at her own place (wave probe 7, set from `game.sealPlace` each frame) less
  `SEAL_SINK` for the mode, in the model's metres (she is scaled 1.25, to 1.6 m). A reading that is not a finite
  number counts as 0. On the sand she lies along the slope, measured over 1.2 m under her.
* **Her head turns** after the mixer has posed her: three bones (`Neck_1_013`, `Neck_2_014`, `Head_015`) share a
  turn about the world's vertical of at most 0.9 rad. It is done in world space so it does not depend on the bones'
  own axes.
* **Her depth function** (`Game.sealDepth`) is the sea only: the pool, the river, dry land and anywhere a deck or a
  rock's collider stands all read as no sea. S86's test sea has a pool for that reason.
* **The clips that play once** (`SEAL_ONCE`: surfacing, rising, settling, diving) have their lengths written in
  `follower.ts`; they are the clips' own lengths in the file (0.83 s and 1.67 s). A new model needs them read again.
* From the beach she is about 45 m off and small. The spyglass shows her well.

## Follower thread, second part (the sea cave, the seal coat, the choice)

* **Where it sits in the story.** The second of the follower's three cards: the sea cave under the west cliffs,
  the seal coat the captain hid in it, and the story's one choice. The haunting's three settings are the last card.
* **Same shape again.** `src/game/cave.ts` holds all of it as pure data and rules, and imports only from
  `keeper.ts` (the tide) and types. `thread.ts` imports `cave.ts`; `follower.ts` does not (it reads the save's
  `'coatGiven'` by its literal name), so there is no import circle. Three `MADE` things, appended last: `sealCoat`
  (the coat, with a page), `coatKept` and `coatGiven` (markers without pages). No new save key, no new hidden thing,
  so the spots baseline is unchanged.
* **The cave opens at low water only** (`lowWater` of `keeper.ts`, the hour's mark is 1). It is entered from the
  raft: within `CAVE.reach` (9 m) of the mouth the rider's action is "Go into the sea cave" in place of "Step off
  the raft". At any other water the cave says why. Someone who holds the keeper's last note is asked whether to
  wait; the wait moves the clock to the low-water part of the day, as the tide post's does, and the action is then
  pressed again to go in. The coat is found once; its page answers the `coat` question.
* **The choice** is asked each time the seal lands beside someone who holds the coat: "Give it back" or "Keep it
  for now". Keeping wears the coat, which multiplies the swim speed by `COAT_SWIM` (1.6) through
  `Player.swimFactor`; she can be called and asked again. Giving opens the last page and cannot be undone except
  by a new hunt. There is no losing answer and no timer.
* **After the gift** `sealStep` is told `gone`: she goes down the sand and dives, no tune brings her (the rock says
  the gone-home line), she keeps to her home water (`SEAL.homeWater`, 45 m) and shows by day only.
* **The two-button page** is the lock page with `kind: 'choice'`: one slot, words on the buttons from `labels`,
  no slot row and no "Start again". The wait at the mouth and the coat's choice both use it.

### Gotchas
* **The cave's place was chosen in the running game, not from the height field alone.** S100 proves a cliff, deep
  water and 40 m from everything else on the height field, but it cannot see the scattered rocks: the first place
  it passed, (-868, -68), has a rock whose collider keeps a raft 30 m off. The mouth is at (-814, -210); the walk's
  `cave` section is what proves a raft comes within reach. Move the cave and both must be run.
* **Nothing of the cave can be walked into or stood on.** `CAVE_BLOCKS` is the list of its solid pieces in the
  mouth's own frame; `Landmarks.seaCave` builds a box and a collider from each, and S100 reads the same list (no
  top between -1 and 2 m, no gap a walker could pass). The dark inside is a solid block just behind the arch.
* **The water in the mouth** is one dark slab and a pale line in their own kit group, moved up and down by
  `Landmarks.setTide` together with the tide post's pointer. It has no collider. At mark 1 its top is under the sea.
* **The mouth's frame** (`cavePoint(across, along)`) takes `CAVE.out` with x by sine and z by cosine. That is not
  the compass bearing of `story.ts`, where north is -z.
* **She keeps clear of the mouth.** `Game.sealDepth` reads no sea within `CAVE.keepOff` (14 m) of it, so she never
  swims through the arch while following a rider.
* **The arch and the water are stand-ins** made from the landmarks' own `stone`, `dark` and `paper` materials. The
  arch reads as built stone against the cliff, and the water at high tide as a flat wall. A drawn cave would
  replace `seaCave`'s boxes and keep `CAVE_BLOCKS` for the colliders.
* **With no seal model** the first right tune reads her answer and a later one asks about the coat at the rock.
* **A test that writes `game.sailing = false` by hand** leaves the player standing as if on the deck. Measure
  anything about swimming before the raft is used, or step off as the game does.
