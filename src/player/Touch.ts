/**
 * Touch controls for phones and tablets: a floating thumb-stick on the left half of the screen (it appears where the
 * thumb lands), drag-to-look on the right half, and round buttons that press a key code. Pushing the stick to its rim
 * sprints. Nothing is drawn until the first touch, so mouse and gamepad players never see it.
 *
 * Buttons are data: add an entry to TOUCH_BUTTONS and it shows up, and `Input.hit(code)` reports its taps.
 */

export interface TouchButton {
  /** the key code a tap presses (read through Input.hit / the Space jump) */
  code: string;
  label: string;
  /** centre of the button from the bottom-right corner, in CSS px */
  right: number;
  bottom: number;
  size: number;
}

export const TOUCH_BUTTONS: TouchButton[] = [
  { code: 'Space', label: 'Jump', right: 70, bottom: 80, size: 84 },
  { code: 'KeyE', label: 'Grab', right: 168, bottom: 62, size: 72 },
  { code: 'KeyJ', label: 'Bag', right: 60, bottom: 180, size: 60 },
  { code: 'KeyR', label: 'Look', right: 150, bottom: 160, size: 60 },
  { code: 'KeyG', label: 'Find', right: 250, bottom: 70, size: 60 },
];

export interface TouchIntent {
  moveX: number;
  moveY: number;
  lookX: number;
  lookY: number;
  sprint: boolean;
}

/** stick travel in CSS px, and the fraction of it past which the player sprints */
const STICK_R = 60;
const SPRINT_AT = 0.92;
const DEAD = 0.12;
/** radians of camera turn per CSS px dragged */
const LOOK = 0.0052;

export class TouchControls {
  /** a finger has touched the screen at least once */
  active = false;
  private moveId = -1;
  private ox = 0;
  private oy = 0;
  private mx = 0;
  private my = 0;
  private lookId = -1;
  private lx = 0;
  private ly = 0;
  private ldx = 0;
  private ldy = 0;
  private base: HTMLDivElement | null = null;
  private knob: HTMLDivElement | null = null;

  constructor(canvas: HTMLCanvasElement, private press: (code: string) => void) {
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', this.down);
    canvas.addEventListener('pointermove', this.move);
    canvas.addEventListener('pointerup', this.up);
    canvas.addEventListener('pointercancel', this.up);
    // a long press must not open the callout / selection loupe over the game
    canvas.addEventListener('contextmenu', (e) => { if (this.active) e.preventDefault(); });
    // Safari's own pinch gesture (it ignores the viewport's user-scalable): never zoom the page
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, (e) => e.preventDefault());
  }

  /** this frame's contribution; look deltas are consumed */
  read(): TouchIntent {
    const len = Math.hypot(this.mx, this.my);
    const live = len > DEAD;
    const out: TouchIntent = {
      moveX: live ? this.mx : 0,
      moveY: live ? this.my : 0,
      lookX: this.ldx * LOOK,
      lookY: this.ldy * LOOK,
      sprint: len >= SPRINT_AT,
    };
    this.ldx = 0;
    this.ldy = 0;
    return out;
  }

  private down = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    if (!this.active) this.build();
    e.preventDefault();
    const leftHalf = e.clientX < window.innerWidth * 0.45;
    if (leftHalf && this.moveId < 0) {
      this.moveId = e.pointerId;
      this.ox = e.clientX;
      this.oy = e.clientY;
      this.mx = this.my = 0;
      this.showStick(true);
    } else if (this.lookId < 0) {
      this.lookId = e.pointerId;
      this.lx = e.clientX;
      this.ly = e.clientY;
    }
  };

  private move = (e: PointerEvent) => {
    if (e.pointerId === this.moveId) {
      let dx = (e.clientX - this.ox) / STICK_R, dy = (e.clientY - this.oy) / STICK_R;
      const len = Math.hypot(dx, dy);
      if (len > 1) {
        dx /= len;
        dy /= len;
      }
      this.mx = dx;
      // screen up is forward
      this.my = -dy;
      if (this.knob) this.knob.style.transform = `translate(${dx * STICK_R}px, ${dy * STICK_R}px)`;
    } else if (e.pointerId === this.lookId) {
      this.ldx += e.clientX - this.lx;
      this.ldy += e.clientY - this.ly;
      this.lx = e.clientX;
      this.ly = e.clientY;
    }
  };

  private up = (e: PointerEvent) => {
    if (e.pointerId === this.moveId) {
      this.moveId = -1;
      this.mx = this.my = 0;
      this.showStick(false);
    } else if (e.pointerId === this.lookId) this.lookId = -1;
  };

  private showStick(on: boolean) {
    if (!this.base || !this.knob) return;
    this.base.style.opacity = on ? '1' : '0';
    this.base.style.left = `${this.ox}px`;
    this.base.style.top = `${this.oy}px`;
    this.knob.style.transform = 'translate(0px, 0px)';
  }

  private build() {
    this.active = true;
    const css = document.createElement('style');
    css.textContent = `
      #touch { position: fixed; inset: 0; z-index: 30; pointer-events: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
      #touch .base { position: absolute; width: ${STICK_R * 2}px; height: ${STICK_R * 2}px; margin: -${STICK_R}px 0 0 -${STICK_R}px; border-radius: 50%;
        background: rgba(244, 239, 227, 0.12); border: 2px solid rgba(244, 239, 227, 0.4); opacity: 0; transition: opacity 0.15s; }
      #touch .knob { position: absolute; left: 50%; top: 50%; width: 56px; height: 56px; margin: -28px 0 0 -28px; border-radius: 50%;
        background: rgba(244, 239, 227, 0.55); }
      #touch button { position: absolute; pointer-events: auto; touch-action: none; border-radius: 50%; border: 2px solid rgba(244, 239, 227, 0.5);
        background: rgba(20, 14, 8, 0.28); color: #f4efe3; font: 600 14px/1 ui-sans-serif, system-ui, sans-serif; letter-spacing: 0.06em;
        -webkit-tap-highlight-color: transparent; }
      #touch button.down { background: rgba(244, 239, 227, 0.4); }
      /* a button that is recharging (the game sets data-ready and --charge): dim, with a ring that fills */
      #touch button[data-ready="0"] { color: rgba(255, 255, 255, 0.5); background: conic-gradient(rgba(255, 212, 90, 0.5) calc(var(--charge, 0) * 360deg), rgba(20, 14, 8, 0.3) 0); }
    `;
    document.head.appendChild(css);
    const root = document.createElement('div');
    root.id = 'touch';
    this.base = document.createElement('div');
    this.base.className = 'base';
    this.knob = document.createElement('div');
    this.knob.className = 'knob';
    this.base.appendChild(this.knob);
    root.appendChild(this.base);
    for (const b of TOUCH_BUTTONS) {
      const el = document.createElement('button');
      el.textContent = b.label;
      el.dataset.code = b.code;
      el.style.width = el.style.height = `${b.size}px`;
      el.style.right = `calc(${b.right - b.size / 2}px + env(safe-area-inset-right, 0px))`;
      el.style.bottom = `calc(${b.bottom - b.size / 2}px + env(safe-area-inset-bottom, 0px))`;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.classList.add('down');
        this.press(b.code);
      });
      const release = () => el.classList.remove('down');
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('pointerleave', release);
      root.appendChild(el);
    }
    document.body.appendChild(root);
  }
}
