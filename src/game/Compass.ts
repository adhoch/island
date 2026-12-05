/**
 * A compass strip at the top of the screen: a tape of N, NE, E ... that slides as the camera turns, under a fixed
 * mark. On Hard it also gives the bearing in degrees, for following the keeper's directions. Plain DOM, like the Hud.
 */
import { POINTS_16, normalizeDegrees } from './story';

/** tape pixels per degree */
const SCALE = 2;

const CSS = `
  #compass { position: fixed; left: 50%; top: 14px; z-index: 24; width: 260px; margin-left: -130px; pointer-events: none; text-align: center;
    font: 600 13px/1 ui-sans-serif, system-ui, "Segoe UI", sans-serif; color: #f6efe2; text-shadow: 0 1px 3px rgba(0, 0, 0, 0.7); }
  #compass .window { position: relative; height: 30px; overflow: hidden; border-radius: 999px; background: rgba(20, 14, 8, 0.45);
    -webkit-mask-image: linear-gradient(90deg, transparent, #000 18%, #000 82%, transparent); mask-image: linear-gradient(90deg, transparent, #000 18%, #000 82%, transparent); }
  #compass .tape { position: absolute; left: 50%; top: 0; height: 30px; will-change: transform; }
  #compass .tape span { position: absolute; top: 8px; width: 40px; margin-left: -20px; }
  #compass .tape span.main { top: 6px; font-size: 16px; color: #ffd45a; }
  #compass .tape i { position: absolute; top: 24px; width: 1px; height: 5px; background: rgba(246, 239, 226, 0.6); }
  #compass .mark { position: absolute; left: 50%; top: 0; width: 2px; height: 7px; margin-left: -1px; background: #ffd45a; }
  #compass .degrees { margin-top: 4px; font-size: 12px; letter-spacing: 0.06em; opacity: 0.9; }
`;

export class Compass {
  private root = document.createElement('div');
  private tape = document.createElement('div');
  private degrees = document.createElement('div');
  private shown = -1;
  private shownWithDegrees = false;
  private visible = true;

  constructor() {
    const css = document.createElement('style');
    css.textContent = CSS;
    document.head.appendChild(css);
    this.root.id = 'compass';
    const windowEl = document.createElement('div');
    windowEl.className = 'window';
    this.tape.className = 'tape';
    // two turns of tape, so the window never runs off either end
    for (let degree = -360; degree <= 720; degree += 22.5) {
      const point = POINTS_16[Math.round(normalizeDegrees(degree) / 22.5) % 16];
      if (point.length <= 2) {
        const label = document.createElement('span');
        label.textContent = point;
        if (point.length === 1) label.className = 'main';
        label.style.left = `${degree * SCALE}px`;
        this.tape.appendChild(label);
      } else {
        const tick = document.createElement('i');
        tick.style.left = `${degree * SCALE}px`;
        this.tape.appendChild(tick);
      }
    }
    const mark = document.createElement('div');
    mark.className = 'mark';
    windowEl.append(this.tape, mark);
    this.degrees.className = 'degrees';
    this.root.append(windowEl, this.degrees);
    document.body.appendChild(this.root);
  }

  show(v: boolean) {
    if (v === this.visible) return;
    this.visible = v;
    this.root.style.display = v ? 'block' : 'none';
  }

  /** point the compass: `bearing` is the camera's, in degrees clockwise from north */
  set(bearing: number, withDegrees: boolean) {
    const tenths = Math.round(normalizeDegrees(bearing) * 10) / 10;
    if (tenths === this.shown && withDegrees === this.shownWithDegrees) return;
    this.shown = tenths;
    this.shownWithDegrees = withDegrees;
    this.tape.style.transform = `translateX(${(-tenths * SCALE).toFixed(1)}px)`;
    this.root.dataset.bearing = String(tenths);
    this.degrees.textContent = withDegrees ? `${Math.round(tenths) % 360}°` : '';
  }
}
