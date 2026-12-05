/**
 * The hunt's on-screen parts, all plain DOM over the canvas: the "pick up" prompt, the banner when something is
 * found, a small found-count badge, and the journal (the bag): one card per item, a clue while it is hidden, a tap
 * to hold it once found. Sized for small hands on a tablet.
 */
import type { ItemDef } from './items';

export interface JournalEntry {
  def: ItemDef;
  found: boolean;
  equipped: boolean;
  clue: string;
}

export interface JournalActions {
  equip(id: string | null): void;
  setFinder(on: boolean): void;
  newHunt(): void;
  closed(): void;
}

const CSS = `
  #hunt { position: fixed; inset: 0; z-index: 25; pointer-events: none; font: 500 15px/1.4 ui-sans-serif, system-ui, "Segoe UI", sans-serif; color: #f6efe2; }
  #hunt .prompt { position: absolute; left: 50%; bottom: 20%; transform: translateX(-50%); padding: 10px 18px; border-radius: 999px;
    background: rgba(20, 14, 8, 0.6); font-size: 17px; opacity: 0; transition: opacity 0.2s; white-space: nowrap; }
  #hunt .prompt b { display: inline-block; min-width: 1.5em; margin-right: 8px; padding: 1px 7px; border-radius: 6px; background: #f6efe2; color: #2a1c10; text-align: center; }
  #hunt .banner { position: absolute; left: 50%; bottom: 11%; transform: translate(-50%, 8px); padding: 14px 28px; border-radius: 16px;
    background: rgba(246, 239, 226, 0.94); color: #2a1c10; font-size: 24px; font-weight: 700; opacity: 0; transition: opacity 0.4s, transform 0.4s; text-align: center; }
  #hunt .banner.on { opacity: 1; transform: translate(-50%, 0); }
  #hunt .banner small { display: block; font-size: 14px; font-weight: 500; opacity: 0.75; }
  #hunt .count { position: absolute; right: 22px; top: 18px; padding: 6px 12px; border-radius: 999px; background: rgba(20, 14, 8, 0.45); font-size: 14px; letter-spacing: 0.04em; }
  #hunt .helper { position: absolute; left: 22px; top: 18px; width: 76px; padding: 10px 0 8px; border-radius: 18px; background: rgba(20, 14, 8, 0.5); text-align: center; font-size: 14px; font-weight: 600; display: none; }
  #hunt .helper i { display: block; width: 0; height: 0; margin: 2px auto 8px; border-left: 15px solid transparent; border-right: 15px solid transparent; border-bottom: 34px solid #ffd45a; }
  #hunt .book { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; background: rgba(12, 8, 4, 0.55); pointer-events: auto; }
  #hunt .book.on { display: flex; }
  #hunt .page { width: min(680px, 92vw); max-height: 88vh; overflow: auto; padding: 22px; border-radius: 20px; background: #f6efe2; color: #2a1c10; box-sizing: border-box; }
  #hunt .page h2 { margin: 0 0 4px; font-size: 24px; }
  #hunt .page p.sub { margin: 0 0 14px; opacity: 0.7; }
  #hunt .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; }
  #hunt .card { padding: 14px; border-radius: 14px; border: 2px solid rgba(42, 28, 16, 0.15); background: #fffaf0; text-align: left; font: inherit; color: inherit; min-height: 104px; }
  #hunt .card.hidden { background: rgba(42, 28, 16, 0.06); border-style: dashed; }
  #hunt .card.held { border-color: #d6402f; box-shadow: 0 0 0 3px rgba(214, 64, 47, 0.2); }
  #hunt .card h3 { margin: 0 0 6px; font-size: 17px; }
  #hunt .card .tag { display: inline-block; margin-top: 8px; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #d6402f; }
  #hunt .row { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 16px; }
  #hunt .row button { padding: 11px 16px; border-radius: 12px; border: 0; background: #2a1c10; color: #f6efe2; font: 600 15px/1 inherit; }
  #hunt .row button.soft { background: rgba(42, 28, 16, 0.12); color: #2a1c10; }
`;

export class Journal {
  private root = document.createElement('div');
  private prompt = document.createElement('div');
  private banner = document.createElement('div');
  private count = document.createElement('div');
  private helper = document.createElement('div');
  private needle = document.createElement('i');
  private far = document.createElement('span');
  private farShown = -1;
  private book = document.createElement('div');
  private page = document.createElement('div');
  private bannerT = 0;
  private armed = false;
  open = false;

  constructor(private actions: JournalActions) {
    const css = document.createElement('style');
    css.textContent = CSS;
    document.head.appendChild(css);
    this.root.id = 'hunt';
    this.prompt.className = 'prompt';
    this.banner.className = 'banner';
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
    this.root.append(this.count, this.helper, this.prompt, this.banner, this.book);
    document.body.appendChild(this.root);
  }

  show(v: boolean) {
    this.root.style.display = v ? 'block' : 'none';
  }

  /** "pick up" line; null hides it */
  setPrompt(name: string | null, touch: boolean) {
    if (!name) {
      this.prompt.style.opacity = '0';
      return;
    }
    this.prompt.replaceChildren();
    const key = document.createElement('b');
    key.textContent = touch ? 'Grab' : 'E';
    this.prompt.append(key, `Pick up the ${name}`);
    this.prompt.style.opacity = '1';
  }

  /** point the helper arrow `angle` radians clockwise from straight ahead; null hides it */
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
    this.banner.replaceChildren(`You found the ${name}!`);
    const s = document.createElement('small');
    s.textContent = left === 0 ? 'That is every one of them. Amazing!' : left === 1 ? 'Just 1 more to find.' : `${left} more to find.`;
    this.banner.appendChild(s);
    this.banner.classList.add('on');
    this.bannerT = 4.5;
  }

  update(dt: number) {
    if (this.bannerT > 0) {
      this.bannerT -= dt;
      if (this.bannerT <= 0) this.banner.classList.remove('on');
    }
  }

  toggle(on = !this.open) {
    if (on === this.open) return;
    this.open = on;
    this.armed = false;
    this.book.classList.toggle('on', on);
    // the mouse is needed for the cards
    if (on) document.exitPointerLock?.();
    else this.actions.closed();
  }

  render(entries: JournalEntry[], finder: boolean, touch: boolean) {
    const found = entries.filter((e) => e.found).length;
    this.count.textContent = `Found ${found} of ${entries.length}${touch ? '' : ' · J opens your bag'}`;
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') => {
      const n = document.createElement(tag);
      n.textContent = text;
      if (cls) n.className = cls;
      return n;
    };
    const cards = el('div', '', 'cards');
    for (const e of entries) {
      const card = el('button', '', `card${e.found ? '' : ' hidden'}${e.equipped ? ' held' : ''}`);
      card.append(el('h3', e.found ? e.def.name : '???'), el('div', e.found ? e.def.blurb : e.clue));
      if (e.found) {
        card.append(el('span', e.equipped ? 'In your hand' : 'Tap to hold', 'tag'));
        card.addEventListener('click', () => this.actions.equip(e.equipped ? null : e.def.id));
      } else card.disabled = true;
      cards.appendChild(card);
    }
    const row = el('div', '', 'row');
    const close = el('button', 'Back to the island');
    close.addEventListener('click', () => this.toggle(false));
    const fin = el('button', `Helper arrow and beeps: ${finder ? 'on' : 'off'}`, 'soft');
    fin.addEventListener('click', () => this.actions.setFinder(!finder));
    const again = el('button', this.armed ? 'Tap again to hide everything' : 'Start a new hunt', 'soft');
    again.addEventListener('click', () => {
      if (!this.armed) {
        this.armed = true;
        again.textContent = 'Tap again to hide everything';
        return;
      }
      this.armed = false;
      this.actions.newHunt();
    });
    row.append(close, fin, again);
    this.page.replaceChildren(
      el('h2', 'Your bag'),
      el('p', found === entries.length ? 'You found everything on the island!' : 'Read a clue, then go and look. The yellow arrow points to the nearest one.', 'sub'),
      cards,
      row,
    );
  }
}
