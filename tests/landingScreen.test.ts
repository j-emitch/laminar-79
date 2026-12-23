import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CRAFT_TIER_IDS } from '../src/sim/craftSpecs';
import { FLIGHT_WORLDS, type FlightWorld } from '../src/sim/flightMastery';
import type { CraftTierId } from '../src/sim/types';
import {
  createLandingScreen,
  type LandingCraftCard,
  type LandingMode,
  type LandingScreenCallbacks,
  type LandingScreenState,
  type LandingWorldCard,
} from '../src/ui/landingScreen';

type Listener = (event: FakeEvent) => void;

interface FakeEvent {
  type: string;
  key?: string;
  target?: unknown;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

function makeEvent(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
  return {
    type,
    key: init.key,
    target: init.target,
    metaKey: init.metaKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
  };
}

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
  open = false;
  focused = false;
  scrolledIntoView = 0;
  dataset: Record<string, string> = {};
  childNodes: FakeNode[] = [];
  private _className = '';
  readonly classList: FakeClassList;
  readonly attributes = new Map<string, string>();
  readonly styleProps = new Map<string, string>();
  readonly style = {
    setProperty: (k: string, v: string) => {
      this.styleProps.set(k, v);
    },
    getPropertyValue: (k: string) => this.styleProps.get(k) ?? '',
  };
  private readonly listeners = new Map<string, Set<Listener>>();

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

  get offsetWidth(): number {
    return 1280;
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

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(event: FakeEvent): boolean {
    if (event.target === undefined) event.target = this;
    const set = this.listeners.get(event.type);
    if (set) {
      for (const fn of [...set]) fn(event);
    }
    return !event.defaultPrevented;
  }

  click(): void {
    this.dispatchEvent(makeEvent('click', { target: this }));
  }

  focus(): void {
    this.focused = true;
  }

  scrollIntoView(): void {
    this.scrolledIntoView++;
  }

  private matchesSimple(selector: string): boolean {
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    const attrMatch = selector.match(/^\[([a-z-]+)="([^"]*)"\]$/);
    if (attrMatch) {
      const [, attr, val] = attrMatch;
      if (attr.startsWith('data-')) {
        const camel = attr.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
        return this.dataset[camel] === val;
      }
      return this.getAttribute(attr) === val;
    }
    return this.tagName === selector.toUpperCase();
  }

  querySelector(selector: string): FakeElement | null {
    for (const child of this.childNodes) {
      if (!(child instanceof FakeElement)) continue;
      if (child.matchesSimple(selector)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement) => {
      for (const child of el.childNodes) {
        if (!(child instanceof FakeElement)) continue;
        if (child.matchesSimple(selector)) out.push(child);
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

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}
class FakeInputElement extends FakeElement {
  constructor() {
    super('input');
  }
}
class FakeTextAreaElement extends FakeElement {
  constructor() {
    super('textarea');
  }
}
class FakeSelectElement extends FakeElement {
  constructor() {
    super('select');
  }
}
class FakeDialogElement extends FakeElement {
  constructor() {
    super('dialog');
  }
}

interface DomHarness {
  container: FakeElement;
  hangarDialog: FakeDialogElement;
  dispatchKeyDown: (key: string, opts?: Partial<FakeEvent>) => FakeEvent;
  windowListenerCount: () => number;
  flushRaf: () => void;
}

function installFakeDom(): DomHarness {
  const windowListeners = new Map<string, Set<Listener>>();
  const rafQueue: FrameRequestCallback[] = [];
  const hangarDialog = new FakeDialogElement();
  hangarDialog.id = 'hangar-dialog';
  hangarDialog.open = false;

  const createEl = (tag: string): FakeElement => {
    switch (tag.toLowerCase()) {
      case 'button':
        return new FakeButtonElement();
      case 'input':
        return new FakeInputElement();
      case 'textarea':
        return new FakeTextAreaElement();
      case 'select':
        return new FakeSelectElement();
      case 'dialog':
        return new FakeDialogElement();
      default:
        return new FakeElement(tag);
    }
  };

  vi.stubGlobal('HTMLButtonElement', FakeButtonElement);
  vi.stubGlobal('HTMLInputElement', FakeInputElement);
  vi.stubGlobal('HTMLTextAreaElement', FakeTextAreaElement);
  vi.stubGlobal('HTMLSelectElement', FakeSelectElement);
  vi.stubGlobal('HTMLDialogElement', FakeDialogElement);

  vi.stubGlobal('document', {
    createElement: createEl,
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => new FakeNode(text),
    createDocumentFragment: () => new FakeDocumentFragment(),
    getElementById: (id: string) => (id === 'hangar-dialog' ? hangarDialog : null),
  });

  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: Listener) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      windowListeners.get(type)?.delete(fn);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
  });

  return {
    container: new FakeElement('div'),
    hangarDialog,
    dispatchKeyDown(key: string, opts: Partial<FakeEvent> = {}) {
      const ev = makeEvent('keydown', { key, ...opts });
      for (const fn of [...(windowListeners.get('keydown') ?? [])]) {
        fn(ev);
      }
      return ev;
    },
    windowListenerCount() {
      return windowListeners.get('keydown')?.size ?? 0;
    },
    flushRaf() {
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const cb of batch) cb(performance.now());
    },
  };
}

function makeFixtureState(overrides: Partial<LandingScreenState['dossier']> = {}): LandingScreenState {
  const worlds: LandingWorldCard[] = FLIGHT_WORLDS.map((id, idx) => ({
    id,
    name: `World ${idx + 1} ${id}`,
    biomeTag: `BIOME_${idx + 1}`,
    gravityG: 0.45 + idx * 0.2,
    tempC: -20 + idx * 10,
    karmanAltitudeM: 1200 + idx * 100,
    charted: idx < 3,
    surfaceStatus: idx % 2 === 0 ? 'LAMINAR // READY' : 'MARINE // SWELL',
    accentColor: '#38f8b0',
  }));

  const crafts: LandingCraftCard[] = CRAFT_TIER_IDS.map((id, idx) => ({
    id,
    tierNumber: (idx + 1) as 1 | 2 | 3 | 4,
    codeName: `CODE-${idx + 1}`,
    title: `Craft ${idx + 1}`,
    tagline: `Tagline ${idx + 1}`,
    accentColor: ['#42ffd2', '#ff5890', '#ffd166', '#38f8b0'][idx],
    owned: idx < 2,
    selected: idx === 0,
  }));

  return {
    worlds,
    crafts,
    dossier: {
      xp: 4250,
      credits: 1850,
      discoveredCount: 3,
      totalWorlds: FLIGHT_WORLDS.length,
      cradleRatingG: 9.0,
      peakMach: 2.34,
      peakG: 11.4,
      bestFlowChain: 6,
      labUnlockActive: false,
      activeWorldId: 'calibration',
      activeCraftId: 'sol_drifter',
      activeMode: 'expedition',
      ...overrides,
    },
  };
}

describe('createLandingScreen', () => {
  let harness: DomHarness;

  beforeEach(() => {
    vi.useFakeTimers();
    harness = installFakeDom();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('supports all 4 modes, updates active state/CTA subtitle, and passes active mode to onLaunch', () => {
    const onLaunch = vi.fn();
    const callbacks: LandingScreenCallbacks = {
      onLaunch,
      onOpenHangar: vi.fn(),
    };
    const screen = createLandingScreen(harness.container as unknown as HTMLElement, callbacks);
    screen.update(makeFixtureState());

    const modes: readonly LandingMode[] = ['expedition', 'sortie', 'hoverboard', 'windsurf'];
    const launchBtn = harness.container.querySelector('#ls-launch-btn')!;
    const launchSub = harness.container.querySelector('.ls-launch-sub')!;

    for (const mode of modes) {
      const btn = harness.container.querySelector(`[data-mode="${mode}"]`)!;
      expect(btn).not.toBeNull();
      btn.click();
      expect(screen.getActiveMode()).toBe(mode);
      expect(btn.getAttribute('aria-checked')).toBe('true');
      expect(btn.classList.contains('is-active')).toBe(true);
      expect(launchSub.textContent.length).toBeGreaterThan(5);

      launchBtn.click();
      expect(onLaunch).toHaveBeenLastCalledWith(mode, 'calibration', 'sol_drifter');
    }

    expect(onLaunch).toHaveBeenCalledTimes(4);
    screen.destroy();
  });

  it('renders all 8 worlds, selects on click, wraps via prev/next buttons, and launches on dblclick', () => {
    const onSelectWorld = vi.fn();
    const onLaunch = vi.fn();
    const screen = createLandingScreen(harness.container as unknown as HTMLElement, {
      onLaunch,
      onSelectWorld,
      onOpenHangar: vi.fn(),
    });
    screen.update(makeFixtureState());

    const cards = harness.container.querySelectorAll('.ls-world-card');
    expect(cards).toHaveLength(8);

    // Click each of the 8 world cards
    for (const worldId of FLIGHT_WORLDS) {
      const card = harness.container.querySelector(`[data-world-id="${worldId}"]`)!;
      card.click();
      expect(screen.getActiveWorld()).toBe(worldId);
      expect(card.getAttribute('aria-selected')).toBe('true');
      expect(card.classList.contains('is-selected')).toBe(true);
      expect(card.scrolledIntoView).toBeGreaterThan(0);
    }
    expect(onSelectWorld).toHaveBeenCalledTimes(8);

    // Wrap next from last -> first, prev from first -> last
    const nextBtn = harness.container.querySelector('[aria-label="Next world"]')!;
    const prevBtn = harness.container.querySelector('[aria-label="Previous world"]')!;
    nextBtn.click();
    expect(screen.getActiveWorld()).toBe(FLIGHT_WORLDS[0]);
    prevBtn.click();
    expect(screen.getActiveWorld()).toBe(FLIGHT_WORLDS[7]);

    // Double click launches that world directly
    const targetWorld: FlightWorld = 'borealis_fjord';
    const fjordCard = harness.container.querySelector(`[data-world-id="${targetWorld}"]`)!;
    fjordCard.dispatchEvent(makeEvent('dblclick', { target: fjordCard }));
    expect(onLaunch).toHaveBeenCalledWith('expedition', targetWorld, 'sol_drifter');

    screen.destroy();
  });

  it('handles all 4 crafts, locked hangar routing, and LAB UNLOCK toggle', () => {
    const onSelectCraft = vi.fn();
    const onOpenHangar = vi.fn();
    const onToggleLabUnlock = vi.fn();
    const screen = createLandingScreen(harness.container as unknown as HTMLElement, {
      onLaunch: vi.fn(),
      onSelectCraft,
      onOpenHangar,
      onToggleLabUnlock,
    });
    screen.update(makeFixtureState());

    const craftBtns = harness.container.querySelectorAll('.ls-craft-btn');
    expect(craftBtns).toHaveLength(4);

    // Owned craft selects normally
    const saucerBtn = harness.container.querySelector('[data-craft-id="velvet_saucer"]')!;
    saucerBtn.click();
    expect(screen.getActiveCraft()).toBe('velvet_saucer');
    expect(onSelectCraft).toHaveBeenCalledWith('velvet_saucer');

    // Locked craft opens hangar when LAB UNLOCK is OFF
    const chronosBtn = harness.container.querySelector('[data-craft-id="chronos_dart"]')!;
    expect(chronosBtn.classList.contains('is-locked')).toBe(true);
    expect(chronosBtn.querySelector('.ls-craft-badge')!.textContent).toBe('LOCKED');
    chronosBtn.click();
    expect(onOpenHangar).toHaveBeenCalledWith('hangar');
    expect(screen.getActiveCraft()).toBe('velvet_saucer');

    // Toggle LAB UNLOCK ON -> unlocks tier 3 & tier 4
    const labBtn = harness.container.querySelector('#ls-lab-unlock-btn')!;
    const labState = harness.container.querySelector('.ls-lab-state')!;
    expect(labBtn.getAttribute('aria-pressed')).toBe('false');
    expect(labState.textContent).toBe('OFF');

    labBtn.click();
    expect(labBtn.getAttribute('aria-pressed')).toBe('true');
    expect(labState.textContent).toBe('ON');
    expect(onToggleLabUnlock).toHaveBeenCalledWith(true);
    expect(chronosBtn.classList.contains('is-locked')).toBe(false);
    expect(chronosBtn.querySelector('.ls-craft-badge')!.textContent).toBe('LAB');

    // Now selecting chronos_dart succeeds without opening hangar
    const stardustBtn = harness.container.querySelector('[data-craft-id="stardust"]')!;
    stardustBtn.click();
    expect(screen.getActiveCraft()).toBe('stardust');
    chronosBtn.click();
    expect(screen.getActiveCraft()).toBe('chronos_dart');
    expect(onSelectCraft).toHaveBeenLastCalledWith('chronos_dart');
    expect(onOpenHangar).toHaveBeenCalledTimes(1);

    screen.destroy();
  });

  it('handles ArrowRight, ArrowLeft, Enter, Escape, focus/modal guards, and hidden suppression', () => {
    const onLaunch = vi.fn();
    const onSelectWorld = vi.fn();
    const onOpenHangar = vi.fn();
    const screen = createLandingScreen(harness.container as unknown as HTMLElement, {
      onLaunch,
      onSelectWorld,
      onOpenHangar,
    });
    screen.update(makeFixtureState());

    // Hidden -> keyboard shortcuts ignored
    harness.dispatchKeyDown('ArrowRight');
    harness.dispatchKeyDown('Enter');
    harness.dispatchKeyDown('Escape');
    expect(onSelectWorld).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
    expect(onOpenHangar).not.toHaveBeenCalled();

    screen.show(true);
    harness.flushRaf();
    const launchBtn = harness.container.querySelector('#ls-launch-btn')!;
    expect(launchBtn.focused).toBe(true);

    // ArrowRight & ArrowLeft cycle worlds
    const rightEv = harness.dispatchKeyDown('ArrowRight');
    expect(rightEv.defaultPrevented).toBe(true);
    expect(screen.getActiveWorld()).toBe(FLIGHT_WORLDS[1]);

    harness.dispatchKeyDown('ArrowLeft');
    expect(screen.getActiveWorld()).toBe(FLIGHT_WORLDS[0]);
    harness.dispatchKeyDown('ArrowLeft');
    expect(screen.getActiveWorld()).toBe(FLIGHT_WORLDS[7]);

    // Modifiers ignored
    harness.dispatchKeyDown('ArrowRight', { ctrlKey: true });
    expect(screen.getActiveWorld()).toBe(FLIGHT_WORLDS[7]);

    // Enter ignored on inputs & utility buttons
    harness.dispatchKeyDown('Enter', { target: new FakeInputElement() });
    harness.dispatchKeyDown('Enter', { target: harness.container.querySelector('#ls-lab-unlock-btn')! });
    harness.dispatchKeyDown('Enter', { target: launchBtn });
    expect(onLaunch).not.toHaveBeenCalled();

    // Enter on mode button switches mode & launches
    const windsurfBtn = harness.container.querySelector('[data-mode="windsurf"]')!;
    const enterEv = harness.dispatchKeyDown('Enter', { target: windsurfBtn });
    expect(enterEv.defaultPrevented).toBe(true);
    expect(enterEv.propagationStopped).toBe(true);
    expect(onLaunch).toHaveBeenCalledWith('windsurf', FLIGHT_WORLDS[7], 'sol_drifter' as CraftTierId);

    // Escape opens hangar
    const escEv = harness.dispatchKeyDown('Escape');
    expect(escEv.defaultPrevented).toBe(true);
    expect(escEv.propagationStopped).toBe(true);
    expect(onOpenHangar).toHaveBeenCalledWith('hangar');

    // Hangar dialog open suppresses all shortcuts
    harness.hangarDialog.open = true;
    harness.dispatchKeyDown('ArrowRight');
    harness.dispatchKeyDown('Escape');
    expect(screen.getActiveWorld()).toBe(FLIGHT_WORLDS[7]);
    expect(onOpenHangar).toHaveBeenCalledTimes(1);

    screen.destroy();
  });

  it('updates dossier stats & partial telemetry ticker patches safely', () => {
    const screen = createLandingScreen(harness.container as unknown as HTMLElement, {
      onLaunch: vi.fn(),
      onOpenHangar: vi.fn(),
    });
    screen.update(makeFixtureState({ xp: Number.NaN, credits: 900, peakMach: 1.75 }));

    const tickerVals = harness.container.querySelectorAll('.ls-ticker-val');
    expect(tickerVals).toHaveLength(5);
    expect(tickerVals[0].textContent).toBe('WORLD 1 CALIBRATION');
    expect(tickerVals[1].textContent).toBe('0.45 g');
    expect(tickerVals[2].textContent).toBe('-20°C');
    expect(tickerVals[3].textContent).toBe('1,200 m');
    expect(tickerVals[4].textContent).toBe('LAMINAR // READY');

    // Partial patch changes only specified slots
    screen.setTelemetry({ tempC: 32, surfaceStatus: 'mag-skate ready' });
    expect(tickerVals[0].textContent).toBe('WORLD 1 CALIBRATION');
    expect(tickerVals[1].textContent).toBe('0.45 g');
    expect(tickerVals[2].textContent).toBe('+32°C');
    expect(tickerVals[4].textContent).toBe('MAG-SKATE READY');

    screen.setTelemetry({ worldName: 'aurora fjord', gravityG: 1.12, karmanAltitudeM: 2500 });
    expect(tickerVals[0].textContent).toBe('AURORA FJORD');
    expect(tickerVals[1].textContent).toBe('1.12 g');
    expect(tickerVals[3].textContent).toBe('2,500 m');

    // NaN xp safely formats as 0
    const stats = harness.container.querySelectorAll('.ls-stat-val');
    expect(stats[0].textContent).toBe('0');
    expect(stats[1].textContent).toBe('900 CR');
    expect(stats[2].textContent).toBe('3/8');
    expect(stats[4].textContent).toBe('M 1.75');

    screen.destroy();
  });

  it('manages show(), hide(), dissolve timer, isVisible(), and idempotent destroy()', () => {
    const onOpenHangar = vi.fn();
    const screen = createLandingScreen(harness.container as unknown as HTMLElement, {
      onLaunch: vi.fn(),
      onOpenHangar,
    });
    expect(screen.isVisible()).toBe(false);
    expect(harness.windowListenerCount()).toBe(1);

    screen.show(false);
    expect(screen.isVisible()).toBe(true);
    expect(harness.container.hidden).toBe(false);
    expect(harness.container.classList.contains('is-visible')).toBe(true);

    // Hide starts dissolve timer; re-showing before 260 ms cancels hiding
    screen.hide();
    expect(screen.isVisible()).toBe(false);
    expect(harness.container.classList.contains('is-hiding')).toBe(true);
    vi.advanceTimersByTime(100);
    screen.show(false);
    vi.advanceTimersByTime(300);
    expect(screen.isVisible()).toBe(true);
    expect(harness.container.hidden).toBe(false);

    // Full hide completes after dissolve timer
    screen.hide();
    vi.advanceTimersByTime(260);
    expect(harness.container.hidden).toBe(true);
    expect(harness.container.classList.contains('is-hiding')).toBe(false);

    // destroy() cleans listeners, DOM children, visibility, and is idempotent
    screen.destroy();
    screen.destroy();
    expect(screen.isVisible()).toBe(false);
    expect(harness.container.hidden).toBe(true);
    expect(harness.container.childNodes).toHaveLength(0);
    expect(harness.windowListenerCount()).toBe(0);
    harness.dispatchKeyDown('Escape');
    expect(onOpenHangar).not.toHaveBeenCalled();
  });
});
