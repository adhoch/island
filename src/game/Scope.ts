/**
 * The view through the spyglass: a dark surround with a round window and a small mark at its middle. Plain DOM, like
 * the compass; the zoom itself is the camera's (CameraRig.setScope).
 */
const CSS = `
  #scope { position: fixed; inset: 0; z-index: 23; pointer-events: none; display: none;
    background: radial-gradient(circle at 50% 50%, transparent 0, transparent 39vmin, rgba(8, 6, 4, 0.55) 39.6vmin, rgba(8, 6, 4, 0.97) 41vmin); }
  #scope i { position: absolute; left: 50%; top: 50%; width: 18px; height: 18px; margin: -10px 0 0 -10px; border: 2px solid rgba(255, 212, 90, 0.85); border-radius: 50%; }
`;

export class Scope {
  private root = document.createElement('div');
  shown = false;

  constructor() {
    const css = document.createElement('style');
    css.textContent = CSS;
    document.head.appendChild(css);
    this.root.id = 'scope';
    this.root.appendChild(document.createElement('i'));
    document.body.appendChild(this.root);
  }

  show(on: boolean) {
    if (on === this.shown) return;
    this.shown = on;
    this.root.style.display = on ? 'block' : 'none';
  }
}
