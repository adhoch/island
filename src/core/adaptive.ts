/**
 * Adaptive resolution: when the frame rate sags the picture is rendered at fewer pixels (the cheapest thing to give
 * up on a tablet or a laptop's built-in graphics), and it comes back up when there is headroom again. It never goes
 * above the preset's own render scale, and never below ~0.6 of a device pixel.
 */
import type { Engine } from './Engine';

const LOW_FPS = 38, HIGH_FPS = 56, WINDOW_MS = 2000, WARMUP_MS = 6000;

export function adaptiveScale(engine: Engine) {
  const top = engine.renderScale;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const floor = Math.min(top, Math.max(0.3, 0.6 / dpr));
  let scale = top;
  let t0 = 0, frames = 0, last = 0, good = 0, started = 0;
  return () => {
    const now = performance.now();
    if (!started) started = now;
    // a hidden tab or a shader compile is not a slow GPU: start the window again
    if (now - last > 500 || now - started < WARMUP_MS) {
      t0 = now;
      frames = 0;
    }
    last = now;
    frames++;
    if (now - t0 < WINDOW_MS) return;
    const fps = (frames * 1000) / (now - t0);
    t0 = now;
    frames = 0;
    if (fps < LOW_FPS && scale > floor) {
      // (a big shortfall takes a bigger step)
      scale = Math.max(floor, scale * (fps < 24 ? 0.75 : 0.87));
      good = 0;
      engine.setRenderScale(scale);
    } else if (fps > HIGH_FPS && scale < top) {
      // three good windows in a row before trying more pixels, so it does not see-saw
      if (++good >= 3) {
        scale = Math.min(top, scale * 1.1);
        good = 0;
        engine.setRenderScale(scale);
      }
    } else good = 0;
  };
}
