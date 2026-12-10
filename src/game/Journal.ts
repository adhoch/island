/**
 * The hunt's on-screen parts, all plain DOM over the canvas: the prompt, the banner when something is found, a small
 * found-count badge, a line for hints, and the journal (the bag). The bag lists the weapons (a clue while one is
 * hidden, a tap to hold it once found), the other things found, made or given (two of them can be put together),
 * and the keeper's log. The lamp dial in the lighthouse opens here too, and so do a new page of the log, the moment it
 * is earned, and the locks of the two chests. Sized for small hands on a tablet: every choice is a button, and nothing
 * is ever typed.
 */
import type { Thing } from './items';
import type { Difficulty } from './Save';
import { POINTS_16, SIGNS, signPath, type PictureClue } from './story';
import type { QuestionView } from './thread';

export interface JournalEntry {
  def: Thing;
  found: boolean;
  equipped: boolean;
  clue: string;
  /** used up in a combination: still found, no longer in the bag */
  used?: boolean;
  /** goes in the hand (weapons and tools); other things are only for combining or belong to the log */
  holdable?: boolean;
}

export interface LogEntry {
  title: string;
  text: string;
  /** Easy's picture clue to the next place */
  clue: PictureClue | null;
  /** a row of signs the page carries under its words (a code, or words written in signs); -1 is a gap */
  signs: number[] | null;
}

/** one of the captain's marks as the bag and the chest's lock show it: `picture` is five rows of five cells, `#` lit */
export interface MarkView {
  hint: string;
  seen: boolean;
  name: string;
  picture: string[];
}

/**
 * A chest's lock. `choices` are the buttons in the order they are laid out, `slots` how many must be tapped. Signs:
 * `letters` shows each sign's letter on its button (Hard: the stone's half of the key); `answer` is drawn above to
 * be copied (Easy). Marks: `pictures` gives each choice its picture and, on Easy, the place it stands for. The ship's
 * bell: each choice is a number of bells to ring, and `lines` are what the crew's things say, shown above the slots.
 * The tide post: one choice, a part of the day to wait for, each button showing its word from `labels`. The bone
 * whistle: each choice is a hole to play, and `lines` are the halves of the tune that are known. A choice: one tap
 * on one of a few buttons, each showing its words from `labels` (the wait at the sea cave, the seal coat).
 */
export interface LockView {
  kind: 'signs' | 'marks' | 'bell' | 'tide' | 'whistle' | 'choice';
  title: string;
  sub: string;
  choices: number[];
  slots: number;
  letters: boolean;
  answer: number[] | null;
  pictures: { picture: string[]; label: string | null }[] | null;
  lines?: string[];
  labels?: string[];
}

/** everything the bag shows besides the weapons */
export interface JournalMore {
  others: JournalEntry[];
  log: LogEntry[];
  difficulty: Difficulty;
  /** the secret note, once the player has it: sign numbers, -1 for a space */
  note: number[] | null;
  /** the signs the player can read (Hard: the first stone's half, then the whole cipher key) */
  key: number[] | null;
  /** the captain's marks, once his letter is read: a hint for each, and its picture and name once it is seen */
  marks: MarkView[] | null;
  /** what is still unexplained, and what is known so far about each (thread.ts) */
  questions?: QuestionView[];
}

export interface JournalActions {
  equip(id: string | null): void;
  setFinder(on: boolean): void;
  newHunt(): void;
  closed(): void;
  combine?(a: string, b: string): void;
  setDifficulty?(difficulty: Difficulty): void;
  /** read again the page of a thing shown on the questions page */
  read?(id: string): void;
}

const CSS = `
  #hunt { position: fixed; inset: 0; z-index: 25; pointer-events: none; font: 500 15px/1.4 ui-sans-serif, system-ui, "Segoe UI", sans-serif; color: #f6efe2; }
  #hunt .prompt { position: absolute; left: 50%; bottom: 20%; transform: translateX(-50%); padding: 10px 18px; border-radius: 999px;
    background: rgba(20, 14, 8, 0.6); font-size: 17px; opacity: 0; transition: opacity 0.2s; white-space: nowrap; }
  #hunt .prompt b { display: inline-block; min-width: 1.5em; margin-right: 8px; padding: 1px 7px; border-radius: 6px; background: #f6efe2; color: #2a1c10; text-align: center; }
  #hunt .banner { position: absolute; left: 50%; bottom: 11%; transform: translate(-50%, 8px); padding: 14px 28px; border-radius: 16px;
    background: rgba(246, 239, 226, 0.94); color: #2a1c10; font-size: 24px; font-weight: 700; opacity: 0; transition: opacity 0.4s, transform 0.4s; text-align: center; max-width: 86vw; }
  #hunt .banner.on { opacity: 1; transform: translate(-50%, 0); }
  #hunt .banner small { display: block; font-size: 14px; font-weight: 500; opacity: 0.75; }
  #hunt .say { position: absolute; left: 50%; bottom: 29%; transform: translateX(-50%); max-width: min(560px, 86vw); padding: 10px 18px; border-radius: 14px;
    background: rgba(20, 14, 8, 0.9); font-size: 16px; text-align: center; opacity: 0; transition: opacity 0.3s; }
  #hunt .say.on { opacity: 1; }
  #hunt .count { position: absolute; right: 22px; top: 18px; padding: 6px 12px; border-radius: 999px; background: rgba(20, 14, 8, 0.45); font-size: 14px; letter-spacing: 0.04em; }
  #hunt .pulse { position: absolute; left: 22px; top: 18px; padding: 7px 14px 9px 8px; border-radius: 14px; background: rgba(20, 14, 8, 0.5); font-size: 15px; font-weight: 600; overflow: hidden; }
  #hunt .pulse b { display: inline-block; min-width: 1.5em; margin-right: 8px; padding: 1px 7px; border-radius: 6px; background: #f6efe2; color: #2a1c10; text-align: center; }
  #hunt .pulse i { position: absolute; left: 0; bottom: 0; height: 4px; width: calc(var(--charge, 1) * 100%); background: #ffd45a; }
  #hunt .pulse[data-ready="0"] { color: rgba(255, 255, 255, 0.55); }
  #hunt .pulse[data-ready="0"] b { opacity: 0.55; }
  #hunt .helper { position: absolute; left: 22px; top: 66px; width: 76px; padding: 10px 0 8px; border-radius: 18px; background: rgba(20, 14, 8, 0.5); text-align: center; font-size: 14px; font-weight: 600; display: none; }
  #hunt .helper i { display: block; width: 0; height: 0; margin: 2px auto 8px; border-left: 15px solid transparent; border-right: 15px solid transparent; border-bottom: 34px solid #ffd45a; }
  #hunt .book { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; background: rgba(12, 8, 4, 0.55); pointer-events: auto; }
  #hunt .book.on { display: flex; }
  #hunt .page { width: min(720px, 94vw); max-height: 90vh; overflow: auto; overscroll-behavior: contain; padding: 22px; border-radius: 20px; background: #f6efe2; color: #2a1c10; box-sizing: border-box; }
  #hunt .page h2 { margin: 18px 0 4px; font-size: 22px; }
  #hunt .marks ul { margin: 6px 0 0; padding-left: 22px; }
  #hunt .marks li { margin: 3px 0; }
  #hunt .marks li.seen { color: #2f6b3a; font-weight: 700; }
  #hunt .marks li svg { width: 34px; height: 34px; margin-right: 8px; vertical-align: middle; }
  #hunt svg.pic { background: #fffaf0; border-radius: 4px; }
  #hunt svg.pic path { fill: #b3261a; stroke: none; }
  #hunt .lock .slots { display: flex; gap: 8px; margin: 8px 0; }
  #hunt .lock .slots span { width: 44px; height: 44px; border-radius: 10px; border: 2px dashed rgba(42, 28, 16, 0.35); display: flex; align-items: center; justify-content: center; }
  #hunt .lock .slots span.full { border-style: solid; background: #fffaf0; }
  #hunt .lock .slots svg { width: 32px; height: 32px; }
  #hunt .lock .choices { display: flex; flex-wrap: wrap; gap: 6px; }
  #hunt .lock .choices button { min-width: 50px; min-height: 50px; padding: 2px 4px; border-radius: 10px; border: 2px solid rgba(42, 28, 16, 0.25); background: #fffaf0; color: #2a1c10; font: 700 13px/1.1 inherit; }
  #hunt .lock .choices button:disabled { opacity: 0.3; }
  #hunt .lock .choices svg { display: block; width: 30px; height: 30px; margin: 0 auto; }
  #hunt .lock .row { margin-top: 10px; }
  @media (max-height: 420px) {
    #hunt .page.lock { padding: 12px 16px; }
    #hunt .page.lock h2:first-child { font-size: 19px; }
    #hunt .page.lock p.sub { margin-bottom: 4px; font-size: 14px; }
    #hunt .lock .signs { margin: 2px 0; }
  }
  #hunt .lock .lines { margin: 0 0 6px; padding-left: 20px; }
  #hunt .page[data-lock="bell"] .choices button { min-width: 56px; min-height: 56px; }
  #hunt .page[data-lock="bell"] .choices b { display: block; font-size: 22px; }
  #hunt .page[data-lock="bell"] .slots b { font-size: 20px; }
  #hunt .page[data-lock="whistle"] .choices button { min-width: 64px; min-height: 56px; }
  #hunt .page[data-lock="whistle"] .choices b { display: block; font-size: 22px; }
  #hunt .page[data-lock="whistle"] .slots b { font-size: 20px; }
  #hunt .page.lock[data-lock="whistle"] .choices { max-width: 150px; }
  #hunt .page[data-lock="tide"] .choices button { min-width: 104px; min-height: 56px; }
  #hunt .page[data-lock="tide"] .choices b { display: block; font-size: 17px; }
  #hunt .page.lock[data-lock="tide"] .choices { max-width: 230px; }
  #hunt .page.lock[data-lock="tide"] .slots, #hunt .page.lock[data-lock="tide"] .row .soft { display: none; }
  #hunt .page[data-lock="choice"] .choices button { min-width: 150px; min-height: 56px; }
  #hunt .page[data-lock="choice"] .choices b { display: block; font-size: 17px; }
  #hunt .page.lock[data-lock="choice"] .choices { max-width: 330px; }
  #hunt .page.lock[data-lock="choice"] .slots, #hunt .page.lock[data-lock="choice"] .row .soft { display: none; }
  #hunt .questions .question { padding: 10px 0; border-top: 1px solid rgba(42, 28, 16, 0.14); }
  #hunt .questions h3 { margin: 0 0 4px; font-size: 17px; }
  #hunt .questions h3 span { margin-left: 8px; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #d6402f; }
  #hunt .questions [data-state="answered"] h3 span { color: #2f6b3a; }
  #hunt .questions p { margin: 4px 0; }
  #hunt .questions ul { margin: 4px 0; padding-left: 22px; }
  #hunt .questions .crew, #hunt .questions .walk { display: flex; align-items: center; gap: 10px; margin: 6px 0; }
  #hunt .questions .crew span, #hunt .questions .walk span { flex: 1; }
  #hunt .questions .crew[data-found="0"] span, #hunt .questions .walk[data-found="0"] span { opacity: 0.7; }
  #hunt .questions button.read { flex: 0 0 auto; min-width: 72px; min-height: 48px; padding: 0 14px; border-radius: 12px; border: 0; background: #2a1c10; color: #f6efe2; font: 600 15px/1 inherit; }
  #hunt .page h2:first-child { margin-top: 0; font-size: 24px; }
  #hunt .page p.sub { margin: 0 0 12px; opacity: 0.7; }
  #hunt .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; }
  #hunt .card { padding: 14px; border-radius: 14px; border: 2px solid rgba(42, 28, 16, 0.15); background: #fffaf0; text-align: left; font: inherit; color: inherit; min-height: 104px; }
  #hunt .card.hidden { background: rgba(42, 28, 16, 0.06); border-style: dashed; }
  #hunt .card.held { border-color: #d6402f; box-shadow: 0 0 0 3px rgba(214, 64, 47, 0.2); }
  #hunt .card.picked { border-color: #2f7fd6; box-shadow: 0 0 0 3px rgba(47, 127, 214, 0.25); }
  #hunt .card h3 { margin: 0 0 6px; font-size: 17px; }
  #hunt .card .tag { display: inline-block; margin-top: 8px; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #d6402f; }
  #hunt .row { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
  #hunt .row button { padding: 11px 16px; border-radius: 12px; border: 0; background: #2a1c10; color: #f6efe2; font: 600 15px/1 inherit; }
  #hunt .row button.soft { background: rgba(42, 28, 16, 0.12); color: #2a1c10; }
  #hunt .row button.on { background: #2f7fd6; color: #fff; }
  #hunt .entry { display: flex; gap: 14px; align-items: flex-start; padding: 12px 0; border-top: 1px solid rgba(42, 28, 16, 0.14); }
  #hunt .entry h3 { margin: 0 0 4px; font-size: 17px; }
  #hunt .entry p { margin: 0; }
  #hunt .entry .clue { flex: 0 0 104px; text-align: center; font-size: 13px; font-weight: 600; }
  #hunt .entry .clue svg { display: block; width: 72px; height: 72px; margin: 0 auto 4px; }
  #hunt .signs { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin: 8px 0; }
  #hunt .signs svg, #hunt .dial svg { width: 30px; height: 30px; }
  #hunt .signs .gap { width: 16px; }
  #hunt .key { display: grid; grid-template-columns: repeat(auto-fill, minmax(52px, 1fr)); gap: 6px; margin: 8px 0; }
  #hunt .key div { display: flex; align-items: center; gap: 2px; padding: 2px 4px; border-radius: 8px; background: rgba(42, 28, 16, 0.07); font-weight: 700; }
  #hunt .key svg { width: 24px; height: 24px; }
  #hunt svg path, #hunt svg circle { fill: none; stroke: #2a1c10; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
  #hunt .dial { position: relative; width: min(340px, 78vw); height: min(340px, 78vw); margin: 14px auto 0; border-radius: 50%; border: 3px solid rgba(42, 28, 16, 0.25); background: #fffaf0; }
  #hunt .dial button { position: absolute; width: 54px; height: 54px; margin: -27px 0 0 -27px; border-radius: 50%; border: 2px solid rgba(42, 28, 16, 0.25); background: #f6efe2; color: #2a1c10; font: 700 14px/1 inherit; }
`;

const SVG = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') {
  const n = document.createElement(tag);
  n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

function drawing(box: number, paths: string[], circles: [number, number, number][] = []) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${box} ${box}`);
  for (const d of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  for (const [cx, cy, r] of circles) {
    const circle = document.createElementNS(SVG, 'circle');
    circle.setAttribute('cx', String(cx));
    circle.setAttribute('cy', String(cy));
    circle.setAttribute('r', String(r));
    svg.appendChild(circle);
  }
  return svg;
}

const signDrawing = (sign: number) => drawing(24, [signPath(SIGNS[sign])]);

/** one of the captain's marks' pictures: its lit cells as squares on a 5 x 5 board */
function markPicture(picture: string[]) {
  const cells: string[] = [];
  picture.forEach((row, y) => [...row].forEach((cell, x) => {
    if (cell === '#') cells.push(`M${x} ${y}h1v1h-1z`);
  }));
  const svg = drawing(5, [cells.join(' ')]);
  svg.setAttribute('class', 'pic');
  return svg;
}

/** one page of the keeper's log: its picture clue, title, words, and the signs it carries */
function entryBox(entry: LogEntry) {
  const box = el('div', '', 'entry');
  const words = el('div');
  words.append(el('h3', entry.title), el('p', entry.text));
  if (entry.signs) words.append(signRow(entry.signs));
  if (entry.clue) box.append(pictureClue(entry.clue));
  box.append(words);
  return box;
}

/** a row of signs; -1 leaves a gap between words */
function signRow(signs: number[]) {
  const row = el('div', '', 'signs');
  for (const sign of signs) row.appendChild(sign < 0 ? el('span', '', 'gap') : signDrawing(sign));
  return row;
}

/** each readable sign beside its letter */
function keyTable(key: number[]) {
  const table = el('div', '', 'key');
  for (const sign of key) {
    const cell = el('div');
    cell.append(signDrawing(sign), String.fromCharCode(65 + sign));
    table.appendChild(cell);
  }
  return table;
}

/** Easy's clue: a little compass with an arrow on the bearing, the pace count, and where it leads */
function pictureClue(clue: PictureClue) {
  const a = (clue.bearing * Math.PI) / 180;
  const tip = [36 + Math.sin(a) * 24, 36 - Math.cos(a) * 24], tail = [36 - Math.sin(a) * 16, 36 + Math.cos(a) * 16];
  const barb = (turn: number) => `L${(tip[0] - Math.sin(a + turn) * 10).toFixed(1)} ${(tip[1] + Math.cos(a + turn) * 10).toFixed(1)}`;
  const arrow = `M${tail[0].toFixed(1)} ${tail[1].toFixed(1)} L${tip[0].toFixed(1)} ${tip[1].toFixed(1)} ${barb(0.5)} M${tip[0].toFixed(1)} ${tip[1].toFixed(1)} ${barb(-0.5)}`;
  const box = el('div', '', 'clue');
  // the "N" at the top of the ring
  box.append(drawing(72, [arrow, 'M33 9 L33 2 L39 9 L39 2'], [[36, 36, 26]]), `${clue.paces} paces to ${clue.to}`);
  return box;
}

export class Journal {
  private root = document.createElement('div');
  private prompt = document.createElement('div');
  private banner = document.createElement('div');
  private say = document.createElement('div');
  private count = document.createElement('div');
  private helper = document.createElement('div');
  private needle = document.createElement('i');
  private far = document.createElement('span');
  private farShown = -1;
  /** the Find control's marker: its key, and how far it has recharged */
  private pulse = document.createElement('div');
  private pulseShown = '';
  /** the touch screen's Find button, once it exists */
  private findButton: HTMLElement | null = null;
  private book = document.createElement('div');
  private page = document.createElement('div');
  private bannerT = 0;
  private sayT = 0;
  private armed = false;
  /** choosing two things to put together; the first choice, once made */
  private combining = false;
  private picked: string | null = null;
  private shown = true;
  /** the page shows the lamp dial, a new page of the log, or a lock: not the bag */
  private dialing = false;
  /** the heading over the page being read, for the test harness */
  heading = '';
  reading = false;
  locking = false;
  private last: { entries: JournalEntry[]; finder: boolean; touch: boolean; more?: JournalMore } | null = null;
  open = false;

  constructor(private actions: JournalActions) {
    const css = document.createElement('style');
    css.textContent = CSS;
    document.head.appendChild(css);
    this.root.id = 'hunt';
    this.prompt.className = 'prompt';
    this.banner.className = 'banner';
    this.say.className = 'say';
    this.count.className = 'count';
    this.book.className = 'book';
    this.page.className = 'page';
    this.book.appendChild(this.page);
    // a tap on the dimmed surround closes the bag
    this.book.addEventListener('pointerdown', (e) => {
      if (e.target === this.book) this.toggle(false);
    });
    this.helper.className = 'helper';
    this.helper.append(this.needle, this.far);
    // (the messages come after the book, so they show over the open bag: joining two things answers there)
    this.pulse.className = 'pulse';
    const pulseKey = document.createElement('b');
    pulseKey.textContent = 'G';
    this.pulse.append(pulseKey, 'Find', document.createElement('i'));
    this.root.append(this.count, this.pulse, this.helper, this.prompt, this.book, this.say, this.banner);
    document.body.appendChild(this.root);
  }

  /** hide everything (photo mode, or the HUD is off) */
  show(v: boolean) {
    if (v === this.shown) return;
    this.shown = v;
    this.root.style.display = v ? 'block' : 'none';
  }

  /** the line that says what the grab key does here ("Pick up the Slingshot"); null hides it */
  /** `control` is what does it: the grab control, or the look control (the spyglass) */
  setPrompt(action: string | null, touch: boolean, control: 'grab' | 'look' = 'grab') {
    if (!action) {
      this.prompt.style.opacity = '0';
      return;
    }
    this.prompt.replaceChildren();
    const key = document.createElement('b');
    key.textContent = control === 'look' ? (touch ? 'Look' : 'R') : touch ? 'Grab' : 'E';
    this.prompt.append(key, action);
    this.prompt.style.opacity = '1';
  }

  /**
   * The Find control: ready or not, and how far it has recharged (0 to 1). On a keyboard a marker names the key; on a
   * touch screen the Find button shows it. The marker is put away while the bag is open.
   */
  setPulse(ready: boolean, charge: number, touch: boolean) {
    // (the touch buttons are made at the first touch, so the Find button is looked for, on a touch screen, until it is there)
    if (touch && !this.findButton) this.findButton = document.querySelector<HTMLElement>('#touch button[data-code="KeyG"]');
    const shown = `${ready ? 1 : 0} ${charge.toFixed(2)} ${touch || this.open ? 0 : 1} ${this.findButton ? 1 : 0}`;
    if (shown === this.pulseShown) return;
    this.pulseShown = shown;
    this.pulse.style.display = touch || this.open ? 'none' : 'block';
    for (const control of [this.pulse, this.findButton]) {
      if (!control) continue;
      control.dataset.ready = ready ? '1' : '0';
      control.dataset.charge = charge.toFixed(2);
      control.style.setProperty('--charge', charge.toFixed(2));
    }
  }

  /** point the Find arrow `angle` radians clockwise from straight ahead; null hides it */
  setHelper(angle: number | null, metres: number) {
    if (angle === null) {
      if (this.farShown !== -1) this.helper.style.display = 'none';
      this.farShown = -1;
      return;
    }
    if (this.farShown === -1) this.helper.style.display = 'block';
    this.needle.style.transform = `rotate(${angle.toFixed(3)}rad)`;
    const m = Math.round(metres);
    if (m !== this.farShown) {
      this.farShown = m;
      this.far.textContent = m < 4 ? 'Here!' : `${m} m`;
    }
  }

  celebrate(name: string, left: number) {
    this.announce(`You found the ${name}!`, left === 0 ? 'That is every weapon. Amazing!' : left === 1 ? 'Just 1 more weapon to find.' : `${left} more weapons to find.`);
  }

  /** the big banner: something was found, made, or added to the log */
  announce(title: string, small: string) {
    this.banner.replaceChildren(title);
    const s = document.createElement('small');
    s.textContent = small;
    this.banner.appendChild(s);
    this.banner.classList.add('on');
    this.bannerT = 5;
  }

  /** a quiet line: why something is not ready yet */
  tell(text: string) {
    this.say.textContent = text;
    this.say.classList.add('on');
    this.sayT = 6;
  }

  update(dt: number) {
    if (this.bannerT > 0) {
      this.bannerT -= dt;
      if (this.bannerT <= 0) this.banner.classList.remove('on');
    }
    if (this.sayT > 0) {
      this.sayT -= dt;
      if (this.sayT <= 0) this.say.classList.remove('on');
    }
  }

  toggle(on = !this.open) {
    if (on === this.open) return;
    this.open = on;
    this.armed = false;
    this.combining = false;
    this.picked = null;
    this.showOnly(null);
    this.book.classList.toggle('on', on);
    // the mouse is needed for the cards
    if (on) {
      document.exitPointerLock?.();
      this.draw();
    } else this.actions.closed();
  }

  /** the book shows one thing in place of the bag (or the bag again: null) */
  private showOnly(view: 'dial' | 'page' | 'lock' | null) {
    this.dialing = view === 'dial';
    this.reading = view === 'page';
    this.locking = view === 'lock';
    this.page.classList.toggle('lock', view === 'lock');
    this.page.dataset.view = view ?? 'bag';
  }

  /** open the book on `view`, also when the bag is already open (a page earned by joining two things there) */
  private openOn(view: 'dial' | 'page' | 'lock') {
    this.toggle(true);
    this.combining = false;
    this.picked = null;
    this.showOnly(view);
  }

  render(entries: JournalEntry[], finder: boolean, touch: boolean, more?: JournalMore) {
    this.last = { entries, finder, touch, more };
    const found = entries.filter((e) => e.found).length;
    this.count.textContent = `Found ${found} of ${entries.length}${touch ? '' : ' · J opens your bag'}`;
    this.draw();
  }

  private card(e: JournalEntry) {
    const have = e.found && !e.used;
    const card = el('button', '', `card${have ? '' : ' hidden'}${e.equipped ? ' held' : ''}${this.picked === e.def.id ? ' picked' : ''}`);
    card.dataset.thing = e.def.id;
    card.append(el('h3', e.found ? e.def.name : '???'), el('div', e.used ? 'Used to make something new.' : e.found ? e.def.blurb : e.clue));
    if (!have) {
      card.disabled = true;
      return card;
    }
    if (this.combining) card.append(el('span', this.picked === e.def.id ? 'Chosen' : 'Tap to choose', 'tag'));
    else if (e.holdable !== false) card.append(el('span', e.equipped ? 'In your hand' : 'Tap to hold', 'tag'));
    card.addEventListener('click', () => {
      if (this.combining) this.choose(e.def.id);
      else if (e.holdable !== false) this.actions.equip(e.equipped ? null : e.def.id);
    });
    return card;
  }

  /** the first tap chooses a thing, the second puts the two together */
  private choose(id: string) {
    if (this.picked === id) this.picked = null;
    else if (this.picked === null) this.picked = id;
    else {
      const first = this.picked;
      this.combining = false;
      this.picked = null;
      this.actions.combine?.(first, id);
    }
    this.draw();
  }

  private draw() {
    if (!this.last || !this.open || this.dialing || this.reading || this.locking) return;
    const { entries, finder, more } = this.last;
    const found = entries.filter((e) => e.found).length;
    const cards = el('div', '', 'cards');
    for (const e of entries) cards.appendChild(this.card(e));
    const row = el('div', '', 'row');
    const close = el('button', 'Back to the island');
    close.addEventListener('click', () => this.toggle(false));
    row.append(close);
    if (more && this.actions.combine) {
      const join = el('button', this.combining ? 'Stop choosing' : 'Put two things together', this.combining ? 'on' : 'soft');
      join.dataset.action = 'combine';
      join.addEventListener('click', () => {
        this.combining = !this.combining;
        this.picked = null;
        this.draw();
      });
      row.append(join);
    }
    const fin = el('button', `Beeps near hidden things: ${finder ? 'on' : 'off'}`, 'soft');
    fin.addEventListener('click', () => this.actions.setFinder(!finder));
    row.append(fin);
    if (more && this.actions.setDifficulty) {
      const level = el('button', `Clues: ${more.difficulty === 'easy' ? 'Easy' : 'Hard'}`, 'soft');
      level.dataset.action = 'difficulty';
      level.addEventListener('click', () => this.actions.setDifficulty?.(more.difficulty === 'easy' ? 'hard' : 'easy'));
      row.append(level);
    }
    const again = el('button', this.armed ? 'Tap again: hide everything and start the story over' : 'Start a new hunt', 'soft');
    again.dataset.action = 'newHunt';
    again.addEventListener('click', () => {
      if (!this.armed) {
        this.armed = true;
        this.draw();
        return;
      }
      this.armed = false;
      this.actions.newHunt();
    });
    row.append(again);
    const sub = this.combining
      ? 'Tap two things to put them together.'
      : found === entries.length ? 'You found every weapon on the island!' : `Read a clue, then go and look. ${this.last.touch ? 'Tap Find' : 'Press G'} and an arrow shows the way for a moment.`;
    const parts: Node[] = [el('h2', 'Your bag'), el('p', sub, 'sub'), cards];
    parts.push(row);
    if (more) {
      if (more.log.length) {
        parts.push(el('h2', "The keeper's log"));
        if (more.note) {
          parts.push(el('p', more.key ? 'The secret note, and the signs you can read:' : 'The secret note:', 'sub'), signRow(more.note));
          if (more.key) parts.push(keyTable(more.key));
        } else if (more.key) parts.push(el('p', 'The signs you can read:', 'sub'), keyTable(more.key));
        // the newest entry first: it says where to go next
        [...more.log].reverse().forEach((entry) => parts.push(entryBox(entry)));
      }
      if (more.questions?.length) parts.push(this.questionsPart(more.questions));
      if (more.marks) {
        const seen = more.marks.filter((mark) => mark.seen).length;
        const section = el('div', '', 'marks');
        section.append(
          el('h2', "The captain's marks"),
          el('p', `The captain left five marks round the island. You have seen ${seen} of 5. Three are far away: hold the spyglass and look through it. Two only show at night: hold the torch and stand close. Each mark has its own picture, and his chest wants all five.`, 'sub'),
        );
        const list = el('ul');
        for (const mark of more.marks) {
          const item = el('li', '', mark.seen ? 'seen' : '');
          item.dataset.mark = mark.name;
          if (mark.seen) item.append(markPicture(mark.picture), `Seen! Its name is "${mark.name}". ${mark.hint}`);
          else item.append(mark.hint);
          list.append(item);
        }
        section.append(list);
        parts.push(section);
      }
      if (more.others.length) {
        const others = el('div', '', 'cards');
        for (const e of more.others) others.appendChild(this.card(e));
        parts.push(el('h2', 'Other things'), others);
      }
    }
    const top = this.page.scrollTop;
    this.page.replaceChildren(...parts);
    this.page.scrollTop = top;
  }

  /** what is still unexplained: each question, what is known so far, and the things that can be read again */
  private questionsPart(questions: QuestionView[]) {
    const section = el('div', '', 'questions');
    section.append(el('h2', 'Questions'), el('p', 'What is still a mystery on this island, and what you know so far.', 'sub'));
    const readButton = (id: string, about: string) => {
      const button = el('button', 'Read', 'read');
      button.dataset.read = id;
      button.setAttribute('aria-label', `Read about ${about}`);
      button.addEventListener('click', () => this.actions.read?.(id));
      return button;
    };
    for (const question of questions) {
      const box = el('div', '', 'question');
      box.dataset.question = question.id;
      box.dataset.state = question.answered ? 'answered' : question.untold ? 'untold' : 'open';
      const title = el('h3', question.title);
      title.append(el('span', question.answered ? 'Answered' : 'Still a mystery'));
      box.append(title);
      if (question.crew) {
        const found = question.crew.filter((row) => row.found).length;
        box.append(el('p', `You have found what ${found} of ${question.crew.length} of the crew left behind.`));
        for (const row of question.crew) {
          const line = el('div', '', 'crew');
          line.dataset.crew = row.id;
          line.dataset.found = row.found ? '1' : '0';
          line.append(el('span', row.found ? `${row.name}, ${row.job}. ${row.fate}` : `??? ${row.hint}`));
          if (row.found) line.append(readButton(row.id, row.name));
          box.append(line);
        }
      } else if (question.walk) {
        // the keeper's last walk: what is known beyond the finds (the slate's fact), then a row for each thing left
        const lines = question.walk.map((row) => row.line);
        for (const fact of question.known.filter((known) => !lines.includes(known))) box.append(el('p', fact));
        const found = question.walk.filter((row) => row.found).length;
        box.append(el('p', `You have found ${found} of ${question.walk.length} things the keeper left on the last walk.`));
        for (const row of question.walk) {
          const line = el('div', '', 'walk');
          line.dataset.walk = row.id;
          line.dataset.found = row.found ? '1' : '0';
          line.append(el('span', row.found ? `${row.name}. ${row.line}` : `??? ${row.hint}`));
          if (row.found) line.append(readButton(row.id, row.name));
          box.append(line);
        }
      } else if (question.known.length) {
        const list = el('ul');
        for (const fact of question.known) list.append(el('li', fact));
        box.append(list);
      }
      if (question.answer) box.append(el('p', question.answer, 'answer'));
      else if (question.untold) box.append(el('p', 'This part of the story has not been told yet.', 'untold'));
      for (const read of question.reads) {
        const line = el('div', '', 'crew');
        line.append(el('span', read.label), readButton(read.id, read.label));
        box.append(line);
      }
      section.append(box);
    }
    return section;
  }

  /**
   * The lamp dial: 8 signs (Easy) or 16 compass points (Hard) round a ring, north at the top. `pick` gets the
   * position tapped. The note (and the key, when the player can read it) is shown above, so nothing has to be
   * remembered.
   */
  openDial(points: 8 | 16, note: number[] | null, key: number[] | null, pick: (index: number) => void) {
    this.openOn('dial');
    const dial = el('div', '', 'dial');
    for (let i = 0; i < points; i++) {
      const a = (i / points) * Math.PI * 2;
      const button = el('button', points === 16 ? POINTS_16[i] : '');
      button.dataset.dial = String(i);
      if (points === 8) button.appendChild(signDrawing(i));
      button.style.left = `${50 + Math.sin(a) * 41}%`;
      button.style.top = `${50 - Math.cos(a) * 41}%`;
      button.addEventListener('click', () => {
        this.toggle(false);
        pick(i);
      });
      dial.appendChild(button);
    }
    const row = el('div', '', 'row');
    const close = el('button', 'Back to the island');
    close.addEventListener('click', () => this.toggle(false));
    row.append(close);
    const parts: Node[] = [el('h2', 'The lamp dial'), el('p', points === 8 ? "Tap the sign from the keeper's note." : 'Set the dial to the point of the compass the note names.', 'sub')];
    if (note) parts.push(signRow(note));
    if (key) parts.push(keyTable(key));
    parts.push(dial, row);
    this.page.replaceChildren(...parts);
    this.page.scrollTop = 0;
  }

  /**
   * A page put in front of the player the moment it is earned; it stays until it is closed. A page of the keeper's
   * log unless `heading` says what else it is.
   */
  openPage(entry: LogEntry, heading = "A new page in the keeper's log") {
    this.openOn('page');
    this.heading = heading;
    const row = el('div', '', 'row');
    const close = el('button', 'Back to the island');
    close.addEventListener('click', () => this.toggle(false));
    row.append(close);
    this.page.replaceChildren(el('h2', heading), entryBox(entry), row);
    this.page.scrollTop = 0;
  }

  /**
   * A chest's lock, or the ship's bell: tap the choices in order to fill the slots. `pick` gets what was set once
   * the last slot is full; `tapped` hears each tap as it is made. Closing it half set keeps nothing.
   */
  openLock(lock: LockView, pick: (code: number[]) => void, tapped?: (choice: number) => void) {
    this.openOn('lock');
    this.page.dataset.lock = lock.kind;
    const code: number[] = [];
    const worded = lock.kind === 'tide' || lock.kind === 'choice';
    const face = (choice: number) => (worded ? el('b', lock.labels?.[choice] ?? '') : lock.kind === 'bell' || lock.kind === 'whistle' ? el('b', String(choice)) : lock.pictures ? markPicture(lock.pictures[choice].picture) : signDrawing(choice));
    const slots = el('div', '', 'slots');
    const choices = el('div', '', 'choices');
    const fill = () => {
      slots.replaceChildren(...Array.from({ length: lock.slots }, (_, i) => {
        const slot = el('span', '', i < code.length ? 'full' : '');
        if (i < code.length) slot.append(face(code[i]));
        return slot;
      }));
      for (const button of choices.querySelectorAll('button')) button.disabled = code.includes(Number(button.dataset.lock));
    };
    for (const choice of lock.choices) {
      const button = el('button');
      button.dataset.lock = String(choice);
      button.append(face(choice));
      const label = worded ? null : lock.kind === 'whistle' ? (choice === lock.choices[0] ? 'low' : choice === lock.choices[lock.choices.length - 1] ? 'high' : null) : lock.kind === 'bell' ? (choice === 1 ? 'bell' : 'bells') : lock.pictures ? lock.pictures[choice].label : lock.letters ? String.fromCharCode(65 + choice) : null;
      if (label) button.append(label);
      button.addEventListener('click', () => {
        code.push(choice);
        fill();
        tapped?.(choice);
        if (code.length < lock.slots) return;
        this.toggle(false);
        pick(code);
      });
      choices.appendChild(button);
    }
    fill();
    const row = el('div', '', 'row');
    const again = el('button', 'Start again', 'soft');
    again.addEventListener('click', () => {
      code.length = 0;
      fill();
    });
    const close = el('button', 'Back to the island');
    close.addEventListener('click', () => this.toggle(false));
    row.append(again, close);
    const parts: Node[] = [el('h2', lock.title), el('p', lock.sub, 'sub')];
    if (lock.answer) parts.push(signRow(lock.answer));
    if (lock.lines) {
      const lines = el('ul', '', 'lines');
      for (const line of lock.lines) lines.append(el('li', line));
      parts.push(lines);
    }
    parts.push(slots, choices, row);
    this.page.replaceChildren(...parts);
    this.page.scrollTop = 0;
  }
}
