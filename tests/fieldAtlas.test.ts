import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSecretsForWorld } from '../src/sim/discoveryAtlas';
import { createFieldAtlas } from '../src/ui/fieldAtlas';

type Listener = (event: Event) => void;

class FakeClassList {
  private readonly classes = new Set<string>();
  constructor(private readonly sync: () => void) {}

  setFromString(value: string): void {
    this.classes.clear();
    for (const tok of value.split(/\s+/)) {
      if (tok) this.classes.add(tok);
    }
  }

  toString(): string {
    return Array.from(this.classes).join(' ');
  }

  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.classes.add(t);
    this.sync();
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) this.classes.delete(t);
    this.sync();
  }

  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.classes.has(token) : force;
    if (next) this.classes.add(token);
    else this.classes.delete(token);
    this.sync();
    return next;
  }

  contains(token: string): boolean {
    return this.classes.has(token);
  }
}

class FakeNode {
  parentNode: FakeElement | null = null;
  nodeType = 3;
  private _text = '';

  constructor(text = '') {
    this._text = text;
  }

  get textContent(): string {
    return this._text;
  }

  set textContent(v: string) {
    this._text = v;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
}

class FakeElement extends FakeNode {
  override nodeType = 1;
  tagName: string;
  id = '';
  type = '';
  hidden = false;
  dataset: Record<string, string> = {};
  childNodes: FakeNode[] = [];
  private _className = '';
  readonly classList: FakeClassList;
  readonly attributes = new Map<string, string>();
  readonly style = {
    width: '',
    setProperty: () => {},
    getPropertyValue: () => '',
  };

  constructor(tagName: string) {
    super('');
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(() => {
      this._className = this.classList.toString();
    });
  }

  get className(): string {
    return this._className;
  }

  set className(v: string) {
    this._className = v;
    this.classList.setFromString(v);
  }

  override get textContent(): string {
    if (this.childNodes.length === 0) return super.textContent;
    return this.childNodes.map((n) => n.textContent).join('');
  }

  override set textContent(v: string) {
    this.childNodes = [];
    super.textContent = v;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[camel] = value;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild<T extends FakeNode>(node: T): T {
    if (node instanceof FakeDocumentFragment) {
      const items = [...node.childNodes];
      node.childNodes = [];
      for (const item of items) this.appendChild(item);
      return node;
    }
    node.remove();
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }

  append(...nodes: FakeNode[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  replaceChildren(...nodes: FakeNode[]): void {
    for (const child of [...this.childNodes]) child.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }

  addEventListener(_type: string, _fn: Listener): void {}
  removeEventListener(_type: string, _fn: Listener): void {}
  focus(): void {}

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.childNodes) {
        if (!(child instanceof FakeElement)) continue;
        const match =
          (selector.startsWith('.') && child.classList.contains(selector.slice(1))) ||
          (selector.startsWith('#') && child.id === selector.slice(1)) ||
          child.tagName === selector.toUpperCase();
        if (match) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

class FakeDocumentFragment extends FakeElement {
  constructor() {
    super('#fragment');
  }
}

describe('Field Atlas header formatting & HUD speeder hint deduplication (Wave 11A)', () => {
  beforeEach(() => {
    vi.stubGlobal('document', {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createTextNode: (text: string) => new FakeNode(text),
      createDocumentFragment: () => new FakeDocumentFragment(),
    });
    vi.stubGlobal('window', {
      addEventListener: () => {},
      removeEventListener: () => {},
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('[P2][D7] formats Tier-3 Field Atlas count header with DISCOVERED suffix matching other tiers', () => {
    const root = new FakeElement('div');
    const atlas = createFieldAtlas(root as unknown as HTMLElement);
    const secrets = getSecretsForWorld('calibration');
    expect(secrets.length).toBe(2);

    const readCounts = () =>
      root.querySelectorAll('.fa-section-count').map((el) => el.textContent);

    atlas.update({ activeWorldId: 'calibration', discoveredSecrets: [] });
    let counts = readCounts();
    expect(counts[0]).toMatch(/^\d+ CHARTED$/);
    expect(counts[1]).toMatch(/^\d+\/\d+ SPOTTED$/);
    expect(counts[2]).toBe('0/2 DISCOVERED');
    expect(counts[3]).toMatch(/^\d+ RECORDED$/);

    atlas.update({ activeWorldId: 'calibration', discoveredSecrets: [secrets[0].id] });
    counts = readCounts();
    expect(counts[2]).toBe('1/2 DISCOVERED');

    atlas.update({
      activeWorldId: 'calibration',
      discoveredSecrets: [secrets[0].id, secrets[1].id],
    });
    counts = readCounts();
    expect(counts[2]).toBe('2/2 DISCOVERED');

    atlas.destroy();
  });

  it('[P2][D9] drops duplicate [F2] ATLAS from #hud-speeder-hint with zero orphan separators', () => {
    const hudSrc = readFileSync(resolve(__dirname, '../src/render/hud.ts'), 'utf8');
    const expectedHint = '[O] CRAFT • [4] BOARD • [5] SAIL • [7] FOOT • [6] CAM • [F3] 1P';

    const markupMatch = hudSrc.match(/id="hud-speeder-hint"[^>]*>([^<]+)</);
    expect(markupMatch).not.toBeNull();
    expect(markupMatch![1]).toBe(expectedHint);
    expect(markupMatch![1]).not.toContain('[F2] ATLAS');
    expect(markupMatch![1]).not.toMatch(/(^•|•$|•\s*•)/);

    const updateMatch = hudSrc.match(
      /this\.speederHintEl\.textContent\s*=\s*isTransition\s*\?\s*'([^']+)'\s*:\s*'([^']+)'/
    );
    expect(updateMatch).not.toBeNull();
    expect(updateMatch![2]).toBe(expectedHint);
    expect(updateMatch![1]).not.toContain('[F2] ATLAS');
    expect(updateMatch![2]).not.toContain('[F2] ATLAS');
    expect(updateMatch![2]).not.toMatch(/(^•|•$|•\s*•)/);
  });
});
