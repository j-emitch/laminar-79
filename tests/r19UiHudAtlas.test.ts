import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlightHud } from '../src/render/hud';
import { createFieldAtlas } from '../src/ui/fieldAtlas';

const REPO_ROOT = path.resolve(__dirname, '..');

class FakeClassList {
  private readonly set = new Set<string>();
  constructor(private readonly sync?: () => void) {}
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t);
    this.sync?.();
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t);
    this.sync?.();
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force);
    if (next) this.set.add(token);
    else this.set.delete(token);
    this.sync?.();
    return next;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  setFromString(v: string): void {
    this.set.clear();
    for (const tok of v.split(/\s+/)) if (tok) this.set.add(tok);
  }
  toString(): string {
    return Array.from(this.set).join(' ');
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
  isConnected = true;
  innerHTML = '';
  dataset: Record<string, string> = {};
  childNodes: FakeNode[] = [];
  children: FakeElement[] = [];
  private _className = '';
  readonly classList: FakeClassList;
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Array<(ev: Event) => void>>();
  readonly style: Record<string, unknown> = {
    width: '',
    display: '',
    color: '',
    textShadow: '',
    background: '',
    borderColor: '',
    boxShadow: '',
    opacity: '',
    left: '',
    transform: '',
    setProperty(k: string, v: string) {
      this[k] = v;
    },
    removeProperty(k: string) {
      delete this[k];
    },
  };
  focused = false;
  focusCalls = 0;
  blurCalls = 0;

  constructor(tag: string) {
    super('');
    this.tagName = tag.toUpperCase();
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
    this.children = [];
    super.textContent = v;
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
    if (k === 'id') this.id = String(v);
    if (k === 'class') this.className = String(v);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  appendChild<T extends FakeNode>(node: T): T {
    if (node instanceof FakeDocumentFragment) {
      const items = [...node.childNodes];
      node.childNodes = [];
      node.children = [];
      for (const item of items) this.appendChild(item);
      return node;
    }
    node.remove();
    node.parentNode = this;
    this.childNodes.push(node);
    if (node instanceof FakeElement) this.children.push(node);
    return node;
  }
  append(...nodes: FakeNode[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  replaceChildren(...nodes: FakeNode[]): void {
    for (const child of [...this.childNodes]) child.parentNode = null;
    this.childNodes = [];
    this.children = [];
    this.append(...nodes);
  }
  contains(target: FakeNode | null): boolean {
    let cur: FakeNode | null = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (selector === '[hidden]' && cur.hidden) return cur;
      if (selector.startsWith('.') && cur.classList.contains(selector.slice(1))) return cur;
      if (selector.startsWith('#') && cur.id === selector.slice(1)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  addEventListener(type: string, fn: (ev: Event) => void): void {
    let list = this.listeners.get(type);
    if (!list) {
      list = [];
      this.listeners.set(type, list);
    }
    list.push(fn);
  }
  removeEventListener(type: string, fn: (ev: Event) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  focus(): void {
    this.focused = true;
    this.focusCalls += 1;
  }
  blur(): void {
    this.focused = false;
    this.blurCalls += 1;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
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

class FakeWindow {
  readonly listeners = new Map<string, Array<(ev: Event) => void>>();
  addEventListener(type: string, fn: (ev: Event) => void): void {
    let list = this.listeners.get(type);
    if (!list) {
      list = [];
      this.listeners.set(type, list);
    }
    list.push(fn);
  }
  removeEventListener(type: string, fn: (ev: Event) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: Event): void {
    const list = [...(this.listeners.get(ev.type) ?? [])];
    for (const fn of list) fn(ev);
  }
}

function makeKeyEvent(init: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }) {
  const ev = {
    type: 'keydown',
    key: init.key,
    ctrlKey: Boolean(init.ctrlKey),
    metaKey: Boolean(init.metaKey),
    altKey: Boolean(init.altKey),
    target: null as unknown,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {
      ev.propagationStopped = true;
    },
  };
  return ev as unknown as Event & { defaultPrevented: boolean; propagationStopped: boolean };
}

function extractSetAtlasOpenFn(): (this: Record<string, unknown>, open: boolean) => void {
  const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
  const start = mainSrc.indexOf('private setAtlasOpen(open: boolean): void {');
  expect(start).toBeGreaterThan(-1);
  const bodyOpen = mainSrc.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = bodyOpen; i < mainSrc.length; i++) {
    if (mainSrc[i] === '{') depth++;
    else if (mainSrc[i] === '}') {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  expect(end).toBeGreaterThan(bodyOpen);
  const methodSrc = mainSrc.slice(start, end).replace(/^private\s+/, 'function ');
  const transpiled = ts.transpileModule(methodSrc, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return new Function(`${transpiled}\nreturn setAtlasOpen;`)() as (
    this: Record<string, unknown>,
    open: boolean
  ) => void;
}

function createStubHudRoot() {
  const elements = new Map<string, FakeElement>();
  const makeEl = (tag = 'div'): FakeElement => {
    const el = new FakeElement(tag);
    el.querySelector = (sel: string): FakeElement => {
      let found = elements.get(sel);
      if (!found) {
        found = makeEl('div');
        elements.set(sel, found);
      }
      return found;
    };
    return el;
  };
  const root = makeEl('div');
  vi.stubGlobal('document', {
    createElement: (tag: string) => makeEl(tag),
  });
  return { root, elements };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Round 19 UI/HUD/Atlas P2 fixes', () => {
  it('[P2][D7] does not focus toggleAtlasBtn on keyboard close and blurs active overlay/toggle element when return focus is absent', () => {
    const setAtlasOpen = extractSetAtlasOpenFn();
    const body = new FakeElement('body');
    const html = new FakeElement('html');
    const atlasRoot = new FakeElement('div');
    atlasRoot.id = 'field-atlas';
    const overlay = new FakeElement('div');
    overlay.className = 'fa-overlay';
    const closeBtn = new FakeElement('button');
    closeBtn.className = 'fa-close-btn';
    overlay.appendChild(closeBtn);
    atlasRoot.appendChild(overlay);
    const toggleAtlasBtn = new FakeElement('button');
    const unrelatedBtn = new FakeElement('button');
    const returnBtn = new FakeElement('button');

    const docStub = {
      activeElement: body as FakeElement,
      body,
      documentElement: html,
      getElementById: (id: string) => (id === 'field-atlas' ? atlasRoot : null),
    };
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('document', docStub);

    const makeCtx = () => ({
      fieldAtlas: { show: vi.fn(), hide: vi.fn() },
      atlasOpen: false,
      atlasReturnFocus: null as FakeElement | null,
      modalFrameRendered: true,
      toggleAtlasBtn,
      releasePointerLockIfActive: vi.fn(),
      setKneeboardOpen: vi.fn(),
      clearHoverState: vi.fn(),
      pressedCodes: new Set<string>(),
      syncAtlasState: vi.fn(),
    });

    // 1. Keyboard-opened (atlasReturnFocus = null), activeElement trapped inside overlay -> blur overlay button, never focus toggleAtlasBtn
    const ctxOverlay = makeCtx();
    docStub.activeElement = body;
    setAtlasOpen.call(ctxOverlay, true);
    expect(ctxOverlay.atlasReturnFocus).toBeNull();
    docStub.activeElement = closeBtn;
    setAtlasOpen.call(ctxOverlay, false);
    expect(closeBtn.blurCalls).toBe(1);
    expect(toggleAtlasBtn.focusCalls).toBe(0);

    // 2. Keyboard-opened, activeElement equals toggleAtlasBtn -> blur toggleAtlasBtn, never re-focus it
    const ctxToggle = makeCtx();
    docStub.activeElement = body;
    setAtlasOpen.call(ctxToggle, true);
    docStub.activeElement = toggleAtlasBtn;
    setAtlasOpen.call(ctxToggle, false);
    expect(toggleAtlasBtn.blurCalls).toBe(1);
    expect(toggleAtlasBtn.focusCalls).toBe(0);

    // 3. Keyboard-opened, activeElement is unrelated outside overlay -> leave it alone
    const ctxOther = makeCtx();
    docStub.activeElement = body;
    setAtlasOpen.call(ctxOther, true);
    docStub.activeElement = unrelatedBtn;
    setAtlasOpen.call(ctxOther, false);
    expect(unrelatedBtn.blurCalls).toBe(0);
    expect(toggleAtlasBtn.focusCalls).toBe(0);

    // 4. Connected visible returnTarget -> restore focus strictly to returnTarget
    const ctxReturn = makeCtx();
    docStub.activeElement = returnBtn;
    setAtlasOpen.call(ctxReturn, true);
    expect(ctxReturn.atlasReturnFocus).toBe(returnBtn);
    docStub.activeElement = closeBtn;
    setAtlasOpen.call(ctxReturn, false);
    expect(returnBtn.focusCalls).toBe(1);
    expect(toggleAtlasBtn.focusCalls).toBe(0);
    expect(closeBtn.blurCalls).toBe(1); // from case 1 only

    // 5. Detached/hidden returnTarget -> do NOT fall back to toggleAtlasBtn; blur activeElement in overlay
    const ctxDetached = makeCtx();
    const detachedBtn = new FakeElement('button');
    docStub.activeElement = detachedBtn;
    setAtlasOpen.call(ctxDetached, true);
    detachedBtn.isConnected = false;
    docStub.activeElement = closeBtn;
    setAtlasOpen.call(ctxDetached, false);
    expect(detachedBtn.focusCalls).toBe(0);
    expect(toggleAtlasBtn.focusCalls).toBe(0);
    expect(closeBtn.blurCalls).toBe(2);
  });

  it('[P2][D7] ignores Ctrl+F2, Meta+F2, and Alt+F2 in standalone fieldAtlas while closing on unmodified F2', () => {
    const win = new FakeWindow();
    const root = new FakeElement('div');
    vi.stubGlobal('document', {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createTextNode: (text: string) => new FakeNode(text),
      createDocumentFragment: () => new FakeDocumentFragment(),
    });
    vi.stubGlobal('window', win);

    const onClose = vi.fn();
    const atlas = createFieldAtlas(root as unknown as HTMLElement, { onClose });
    atlas.show();
    expect(atlas.isVisible()).toBe(true);

    for (const mods of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      const ev = makeKeyEvent({ key: 'F2', ...mods });
      win.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
      expect(ev.propagationStopped).toBe(false);
      expect(atlas.isVisible()).toBe(true);
      expect(onClose).not.toHaveBeenCalled();
    }

    const plainF2 = makeKeyEvent({ key: 'F2' });
    win.dispatchEvent(plainF2);
    expect(plainF2.defaultPrevented).toBe(true);
    expect(plainF2.propagationStopped).toBe(true);
    expect(atlas.isVisible()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    atlas.destroy();
  });

  it('[P2][D9] widens hero banner exclusion box to 0.20..0.80, checks full halfW, and adds full topExtent', () => {
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 720 });
    const { root } = createStubHudRoot();
    const hud = new FlightHud(root as unknown as HTMLElement);
    const internal = hud as unknown as {
      lastAlertTopPct: number;
      lastDirVis: boolean;
      lastDirStage: string;
      lastDirSuppressed: boolean;
      isAlertStackVisible: () => boolean;
      applyMarkerExclusionZones: (
        m: { x: number; y: number; halfW: number; topExtent: number; botExtent: number },
        w: number,
        h: number,
        baseMirrorY: number
      ) => void;
    };

    internal.isAlertStackVisible = () => false;
    internal.lastDirVis = true;
    internal.lastDirStage = 'hero';
    internal.lastDirSuppressed = false;
    internal.lastAlertTopPct = 31.0;

    // Wide POLLUX-79-sized marker at top/mid behind WORLD ENTRY banner (31.0% + 17.5% = 48.5% => 349px at 720p)
    const polluxMarker = { x: 640, y: 260, halfW: 112, topExtent: 34, botExtent: 18 };
    internal.applyMarkerExclusionZones(polluxMarker, 1280, 720, 188);
    const heroBottom31 = Math.max(346, Math.round(720 * ((31.0 + 17.5) / 100)));
    expect(polluxMarker.y).toBe(heroBottom31 + polluxMarker.topExtent);
    expect(polluxMarker.y - polluxMarker.topExtent).toBeGreaterThanOrEqual(heroBottom31);

    // At 38.2% shifted alert-top on 720p, heroBottom38 (390) + topExtent (34) = 424 exceeds glareshieldMaxY (402.3),
    // so the marker clears the rendered WORLD ENTRY hero banner (min(540px, 54vw) = [370, 910]) laterally instead of peeking behind it.
    internal.lastAlertTopPct = 38.2;
    const polluxBoost = { x: 640, y: 260, halfW: 112, topExtent: 34, botExtent: 18 };
    internal.applyMarkerExclusionZones(polluxBoost, 1280, 720, 188);
    const renderedHeroHalfW = Math.min(540, 1280 * 0.54) * 0.5;
    const clearedLaterally =
      polluxBoost.x - polluxBoost.halfW >= 640 + renderedHeroHalfW ||
      polluxBoost.x + polluxBoost.halfW <= 640 - renderedHeroHalfW;
    expect(clearedLaterally).toBe(true);

    // At 1080p cruise (31.0%), vertical clearance reserves full topExtent without clamping
    internal.lastAlertTopPct = 31.0;
    const pollux1080 = { x: 960, y: 360, halfW: 112, topExtent: 34, botExtent: 18 };
    internal.applyMarkerExclusionZones(pollux1080, 1920, 1080, 188);
    const heroBottom1080 = Math.max(346, Math.round(1080 * ((31.0 + 17.5) / 100)));
    expect(pollux1080.y).toBe(heroBottom1080 + pollux1080.topExtent);
    expect(pollux1080.y - pollux1080.topExtent).toBeGreaterThanOrEqual(heroBottom1080);

    // Non-hero alert stack keeps its compact 0.24..0.76 / 0.6*halfW / (topExtent - 14) contract
    internal.isAlertStackVisible = () => true;
    internal.lastDirVis = false;
    internal.lastAlertTopPct = 38.2;
    const alertMarker = { x: 640, y: 200, halfW: 54, topExtent: 14, botExtent: 38 };
    internal.applyMarkerExclusionZones(alertMarker, 1280, 720, 188);
    expect(alertMarker.y).toBe(Math.round(720 * ((38.2 + 5.5) / 100)));

    // Verify source bounds for widened hero box and full halfW in hud.ts
    const hudSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/render/hud.ts'), 'utf8');
    expect(hudSrc).toContain('const alertLeft = heroActive ? w * 0.20 : w * 0.24;');
    expect(hudSrc).toContain('const alertRight = heroActive ? w * 0.80 : w * 0.76;');
    expect(hudSrc).toContain('const alertHalfW = heroActive ? m.halfW : m.halfW * 0.6;');
    expect(hudSrc).toContain('(heroActive ? m.topExtent : Math.max(0, m.topExtent - 14))');
  });

  it('[GR22 follow-up] pauses simulation and O2 drain while Field Atlas is open without mutating this.paused', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/main.ts'), 'utf8');
    expect(mainSrc).toContain('const simPaused = this.paused || this.atlasOpen;');
    expect(mainSrc).toContain('if (!simPaused) {');
    expect(mainSrc).toContain('if (!this.paused && !this.atlasOpen) {\n        this.onFootBreathHoldSec =');
    expect(mainSrc).toContain('this.syncSpeederFrame(simPaused ? 0 : frameDt, alpha);');

    const setAtlasOpen = extractSetAtlasOpenFn();
    const body = new FakeElement('body');
    const html = new FakeElement('html');
    const atlasRoot = new FakeElement('div');
    const toggleAtlasBtn = new FakeElement('button');
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('document', {
      activeElement: body as FakeElement,
      body,
      documentElement: html,
      getElementById: (id: string) => (id === 'field-atlas' ? atlasRoot : null),
    });

    for (const initialPaused of [false, true] as const) {
      const ctx = {
        paused: initialPaused,
        fieldAtlas: { show: vi.fn(), hide: vi.fn() },
        atlasOpen: false,
        atlasReturnFocus: null as FakeElement | null,
        modalFrameRendered: true,
        toggleAtlasBtn,
        releasePointerLockIfActive: vi.fn(),
        setKneeboardOpen: vi.fn(),
        clearHoverState: vi.fn(),
        pressedCodes: new Set<string>(['KeyW']),
        syncAtlasState: vi.fn(),
      };
      setAtlasOpen.call(ctx, true);
      expect(ctx.atlasOpen).toBe(true);
      expect(ctx.paused).toBe(initialPaused);
      expect(ctx.modalFrameRendered).toBe(false);
      expect(ctx.pressedCodes.size).toBe(0);
      setAtlasOpen.call(ctx, false);
      expect(ctx.atlasOpen).toBe(false);
      expect(ctx.paused).toBe(initialPaused);
      expect(ctx.modalFrameRendered).toBe(false);
    }
  });
});
