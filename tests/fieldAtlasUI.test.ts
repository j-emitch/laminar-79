import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SECRET_SITES,
  SECRET_SITE_BY_ID,
  TIER1_LANDMARKS,
  TIER2_POIS,
  createEmptyScannerOutput,
  evaluateHarmonicScanner,
  getSecretsForWorld,
  type HarmonicScannerOutput,
  type ScannerBearingCone,
  type WorldTellKind,
} from '../src/sim/discoveryAtlas';
import { FLIGHT_WORLDS, type FlightWorld } from '../src/sim/flightMastery';
import {
  ATLAS_WORLD_LABELS,
  TELL_KIND_LABELS,
  createFieldAtlas,
  formatParkourTimeMs,
  formatSecretCoords,
  getTotalAtlasProgress,
  getWorldAtlasProgress,
} from '../src/ui/fieldAtlas';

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
  focused = false;
  dataset: Record<string, string> = {};
  childNodes: FakeNode[] = [];
  private _className = '';
  readonly classList: FakeClassList;
  readonly attributes = new Map<string, string>();
  readonly styleProps = new Map<string, string>();
  readonly style = {
    width: '',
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
    const walk = (node: FakeElement) => {
      for (const child of node.childNodes) {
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

function collectTextAndSemanticAttrs(el: FakeElement): string {
  const parts: string[] = [el.textContent];
  const walk = (node: FakeElement) => {
    for (const [k, v] of node.attributes.entries()) {
      if (k.startsWith('data-') || k === 'aria-label' || k === 'title') {
        parts.push(`${k}=${v}`);
      }
    }
    for (const [k, v] of Object.entries(node.dataset)) parts.push(`data-${k}=${v}`);
    for (const child of node.childNodes) {
      if (child instanceof FakeElement) walk(child);
    }
  };
  walk(el);
  return parts.join('\n');
}

function installFakeDom() {
  const doc = {
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => new FakeNode(text),
    createDocumentFragment: () => new FakeDocumentFragment(),
  };
  const winListeners = new Map<string, Set<Listener>>();
  const win = {
    addEventListener: (type: string, fn: Listener) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent: (event: FakeEvent) => {
      const set = winListeners.get(typeOr(event));
      if (set) {
        for (const fn of [...set]) fn(event);
      }
      return !event.defaultPrevented;
    },
    listenerCount: (type: string) => winListeners.get(type)?.size ?? 0,
  };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  return { doc, win };
}

function typeOr(event: FakeEvent): string {
  return event.type;
}

describe('fieldAtlas UI & passive Harmonic Resonance Scanner', () => {
  let root: FakeElement;
  let win: ReturnType<typeof installFakeDom>['win'];

  beforeEach(() => {
    const dom = installFakeDom();
    win = dom.win;
    root = new FakeElement('div');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses zero innerHTML / outerHTML / insertAdjacentHTML XSS sinks', () => {
    const src = readFileSync(resolve(__dirname, '../src/ui/fieldAtlas.ts'), 'utf8');
    expect(src).not.toMatch(/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval)\b/);
    expect(src).not.toMatch(/new\s+Function\b/);
  });

  it('formats parkour times, coordinates, and progress helpers cleanly', () => {
    expect(formatParkourTimeMs(18420)).toBe('00:18.420');
    expect(formatParkourTimeMs(72345)).toBe('01:12.345');
    expect(formatParkourTimeMs(0)).toBe('--:--.---');
    expect(formatParkourTimeMs(-500)).toBe('--:--.---');
    expect(formatParkourTimeMs(Number.NaN)).toBe('--:--.---');
    expect(formatSecretCoords({ x: -740.4, y: 141.2, z: -1020.1 })).toBe('-740 / 141m / -1020');

    expect(getTotalAtlasProgress()).toEqual({ discovered: 0, total: SECRET_SITES.length });
    const sample = new Set(['aurelia_glacier_chime', 'pelagia_sunken_astrolabe']);
    expect(getWorldAtlasProgress('calibration', sample)).toEqual({ discovered: 1, total: 2 });
    expect(getTotalAtlasProgress(sample)).toEqual({ discovered: 2, total: SECRET_SITES.length });
  });

  it('enforces strict anti-spoiler rendering for ALL 16 undiscovered secrets across ALL 8 worlds', () => {
    const atlas = createFieldAtlas(root as unknown as HTMLElement);
    atlas.update({ activeWorldId: 'calibration', discoveredSecrets: [] });
    atlas.show();

    for (const worldId of FLIGHT_WORLDS) {
      atlas.selectWorld(worldId);
      const secrets = getSecretsForWorld(worldId);
      const secretCards = root.querySelectorAll('.fa-secret-card');
      expect(secretCards.length).toBe(secrets.length);

      for (const card of secretCards) {
        expect(card.dataset.discovered).toBe('false');
        expect(card.dataset.secretId).toBeUndefined();
        expect(card.querySelector('.fa-tell-svg')).not.toBeNull();
        expect(card.querySelector('.fa-secret-clue')?.textContent.length).toBeGreaterThan(20);

        const dump = collectTextAndSemanticAttrs(card);
        expect(card.textContent).not.toMatch(/\d/);
        for (const secret of secrets) {
          // Real name and secret ID must NEVER appear in text or semantic attributes.
          expect(dump).not.toContain(secret.name);
          expect(dump).not.toContain(secret.id);
          // Coordinates, numeric distances, claim radii, and scanner freq/radius must NEVER appear.
          expect(dump).not.toContain(String(secret.pos.x));
          expect(dump).not.toContain(String(secret.pos.y));
          expect(dump).not.toContain(String(secret.pos.z));
          expect(dump).not.toContain(String(secret.scannerRadiusM));
          expect(dump).not.toContain(String(secret.scannerFreqHz));
          expect(dump).not.toContain(String(secret.claimRadiusM));
          expect(dump).not.toMatch(/\b\d+\s*m\b/i);
        }
      }

      // Every undiscovered card displays its exact cryptic clue + tell label.
      const combined = secretCards.map((c) => c.textContent).join('\n');
      for (const secret of secrets) {
        expect(combined).toContain(secret.clue);
        expect(combined).toContain(TELL_KIND_LABELS[secret.tellKind]);
      }

      // Tier-1 landmarks & Tier-2 POIs for the world remain visible.
      const t1Cards = root.querySelectorAll('.fa-entry-card').filter((c) => c.dataset.tier === '1');
      const t2Cards = root.querySelectorAll('.fa-entry-card').filter((c) => c.dataset.tier === '2');
      expect(t1Cards.length).toBe(TIER1_LANDMARKS.filter((e) => e.worldId === worldId).length);
      expect(t2Cards.length).toBe(TIER2_POIS.filter((e) => e.worldId === worldId).length);
    }

    atlas.destroy();
  });

  it('reveals full name, coordinates, band, and claim mode once a secret is discovered while keeping sibling secret redacted', () => {
    const atlas = createFieldAtlas(root as unknown as HTMLElement);
    const found = SECRET_SITE_BY_ID.aurelia_glacier_chime!;
    const hidden = SECRET_SITE_BY_ID.aurelia_wind_bell_saddle!;

    atlas.update({
      activeWorldId: 'calibration',
      discoveredSecrets: [found.id, 'bogus_nonexistent_id', '__proto__'],
      spottedPois: ['aurelia_tarn_shore'],
      parkourBestMs: {
        calibration_glacier_run: 19450,
        twin_mirrors_atoll_flow: 16210,
        toString: 9999,
        bad_negative: -10,
      },
    });
    atlas.show();

    // Per-world and total progress counters
    expect(root.querySelector('.fa-stat-pill')?.textContent).toContain('1/2');
    expect(root.querySelector('.fa-progress-cluster')?.textContent).toContain('1/16');

    // Tier-2 spotted status
    const tarnCard = root.querySelector('[data-entry-id="aurelia_tarn_shore"]');
    expect(tarnCard?.dataset.spotted).toBe('true');
    expect(tarnCard?.textContent).toContain('SPOTTED');

    // Discovered secret card reveals name + coords + claim mode + band
    const discoveredCard = root.querySelector(`[data-secret-id="${found.id}"]`);
    expect(discoveredCard).not.toBeNull();
    expect(discoveredCard?.dataset.discovered).toBe('true');
    expect(discoveredCard?.textContent).toContain(found.name);
    expect(discoveredCard?.textContent).toContain('-740 / 141m / -1020');
    expect(discoveredCard?.textContent).toContain('PARKOUR');
    expect(discoveredCard?.textContent).toContain('INNER / MID');
    expect(discoveredCard?.textContent).toContain('DISCOVERED');

    // Sibling undiscovered secret stays strictly redacted
    const undiscoveredCards = root.querySelectorAll('.fa-secret-card').filter((c) => c.dataset.discovered === 'false');
    expect(undiscoveredCards.length).toBe(1);
    const hiddenDump = collectTextAndSemanticAttrs(undiscoveredCards[0]);
    expect(hiddenDump).not.toContain(hidden.name);
    expect(hiddenDump).not.toContain(hidden.id);
    expect(hiddenDump).not.toContain(String(hidden.pos.x));
    expect(hiddenDump).not.toContain(String(hidden.pos.z));
    expect(hiddenDump).toContain(hidden.clue);

    // Parkour PBs sorted with active world first & invalid/prototype entries ignored
    const pkRows = root.querySelectorAll('.fa-parkour-row');
    expect(pkRows.length).toBe(2);
    expect(pkRows[0].dataset.courseId).toBe('calibration_glacier_run');
    expect(pkRows[0].classList.contains('is-current-world')).toBe(true);
    expect(pkRows[0].textContent).toContain('00:19.450');
    expect(pkRows[1].dataset.courseId).toBe('twin_mirrors_atoll_flow');
    expect(pkRows[1].textContent).toContain('00:16.210');

    atlas.destroy();
  });

  it('displays live Harmonic Resonance Scanner bearing cone, pulse bar, waveform, and tell icon across all cones', () => {
    const atlas = createFieldAtlas(root as unknown as HTMLElement);
    const hud = root.querySelector('.fa-scanner-hud')!;
    const panel = hud.querySelector('.fa-scanner-panel')!;
    const coneLabel = hud.querySelector('.fa-cone-label')!;
    const fill = hud.querySelector('.fa-pulse-fill')!;
    const wave = hud.querySelector('.fa-wave-line')!;
    const tellText = hud.querySelector('.fa-scanner-tell-text')!;

    // Initially passive HUD visible in standby (NONE)
    expect(hud.hidden).toBe(false);
    expect(coneLabel.textContent).toBe('NONE');
    expect(panel.classList.contains('is-active')).toBe(false);

    const cones: ScannerBearingCone[] = ['AHEAD', 'LEFT', 'RIGHT', 'BEHIND', 'NONE'];
    const tells: Array<WorldTellKind | null> = ['sun_glint', 'aurora_pillar', 'magma_glow', 'coral_beacon', null];

    for (let i = 0; i < cones.length; i++) {
      const cone = cones[i];
      const active = cone !== 'NONE';
      const strength = active ? 0.65 : 0;
      const output: HarmonicScannerOutput = {
        active,
        signalStrength: strength,
        bearingCone: cone,
        pulseRateHz: active ? 4.4 : 0,
        resonanceFreqHz: active ? 432 : 0,
        tellKind: tells[i],
      };

      atlas.updateScanner(output, 1.2 + i * 0.3);

      expect(coneLabel.textContent).toBe(cone);
      expect(panel.dataset.bearingCone).toBe(cone);
      expect(panel.classList.contains('is-active')).toBe(active);
      expect(panel.classList.contains('is-strong')).toBe(active);
      expect(fill.style.width).toBe(active ? '65.0%' : '0.0%');

      const activeSectors = panel.querySelectorAll('.fa-cone-sector').filter((s) => s.classList.contains('is-active'));
      if (active) {
        expect(activeSectors.length).toBe(1);
        expect(activeSectors[0].dataset.cone).toBe(cone);
        expect(tellText.textContent).toBe(TELL_KIND_LABELS[tells[i]!]);
        expect(panel.querySelector('.fa-scanner-tell-icon')).not.toBeNull();
      } else {
        expect(activeSectors.length).toBe(0);
        expect(tellText.textContent).toBe('NO RESONANCE');
      }

      const pts = wave.getAttribute('points') ?? '';
      expect(pts.split(' ').length).toBe(25);
    }

    // Verify end-to-end integration with real evaluateHarmonicScanner()
    const scanOut = createEmptyScannerOutput();
    const target = SECRET_SITE_BY_ID.aurelia_glacier_chime!;
    evaluateHarmonicScanner(
      scanOut,
      { x: target.pos.x, y: target.pos.y, z: target.pos.z + 250 },
      0, // heading 0 faces -Z toward the secret
      'calibration',
      new Set()
    );
    atlas.updateScanner(scanOut, 2.5);
    expect(coneLabel.textContent).toBe('AHEAD');
    expect(hud.textContent).not.toContain(target.name);
    expect(hud.textContent).not.toContain(String(target.pos.x));
    expect(hud.textContent).not.toMatch(/\b\d+\s*m\b/i);

    // Scanner HUD hides while Atlas overlay is open and mirrors inside dialog
    atlas.show();
    expect(hud.hidden).toBe(true);
    const atlasScanner = root.querySelector('.fa-atlas-scanner')!;
    expect(atlasScanner.dataset.bearingCone).toBe('AHEAD');
    expect(atlasScanner.textContent).not.toContain(target.name);

    // Closing overlay restores HUD scanner readout
    atlas.hide();
    expect(hud.hidden).toBe(false);

    atlas.setScannerVisible(false);
    expect(hud.hidden).toBe(true);

    atlas.destroy();
  });

  it('closes via Escape, F2, and M, ignores M when modifier held, switches worlds, and cleans up listeners', () => {
    const onClose = vi.fn();
    const onSelectWorld = vi.fn();
    const atlas = createFieldAtlas(root as unknown as HTMLElement, { onClose, onSelectWorld });
    expect(win.listenerCount('keydown')).toBe(1);

    // Closed overlay ignores M so flight KeyM isn't hijacked
    const mClosed = makeEvent('keydown', { key: 'm' });
    win.dispatchEvent(mClosed);
    expect(mClosed.defaultPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    // Open and close via Escape
    atlas.show();
    expect(atlas.isVisible()).toBe(true);
    expect(root.querySelector('.fa-close-btn')?.focused).toBe(true);

    const esc = makeEvent('keydown', { key: 'Escape' });
    win.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(atlas.isVisible()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Open and close via F2
    expect(atlas.toggle()).toBe(true);
    const f2 = makeEvent('keydown', { key: 'F2' });
    win.dispatchEvent(f2);
    expect(f2.defaultPrevented).toBe(true);
    expect(atlas.isVisible()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(2);

    // Open, ignore Ctrl+M, then close via M
    atlas.show();
    const ctrlM = makeEvent('keydown', { key: 'm', ctrlKey: true });
    win.dispatchEvent(ctrlM);
    expect(ctrlM.defaultPrevented).toBe(false);
    expect(atlas.isVisible()).toBe(true);

    const plainM = makeEvent('keydown', { key: 'M' });
    win.dispatchEvent(plainM);
    expect(plainM.defaultPrevented).toBe(true);
    expect(atlas.isVisible()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(3);

    // World tab click selects world and triggers callback
    const vulTab = root.querySelector('[data-world-id="vulcan_caldera"]')!;
    vulTab.click();
    expect(atlas.getSelectedWorld()).toBe('vulcan_caldera');
    expect(onSelectWorld).toHaveBeenCalledWith('vulcan_caldera');
    expect(root.querySelector('.fa-stat-label')?.textContent).toContain(ATLAS_WORLD_LABELS.vulcan_caldera);

    // Destroy removes DOM nodes and keydown listener cleanly
    atlas.destroy();
    expect(win.listenerCount('keydown')).toBe(0);
    expect(root.childNodes.length).toBe(0);
  });

  it('escapes HTML-like strings in parkour course IDs as inert text nodes', () => {
    const atlas = createFieldAtlas(root as unknown as HTMLElement);
    const payload = '<img src=x onerror=alert(1)>';
    atlas.update({
      activeWorldId: 'calibration',
      parkourBestMs: { [payload]: 12345 },
    });
    atlas.show();

    expect(root.querySelector('img')).toBeNull();
    const row = root.querySelector('.fa-parkour-row');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain('<IMG SRC=X ONERROR=ALERT(1)>');
    expect(row?.textContent).toContain('00:12.345');

    atlas.destroy();
  });

  it('matches, highlights, and sorts authored parkour course IDs first for ALL 8 worlds', () => {
    const worldCourses: ReadonlyArray<{ worldId: FlightWorld; courseId: string }> = [
      { worldId: 'calibration', courseId: 'aurelia_glacier_flow' },
      { worldId: 'twin_mirrors', courseId: 'pelagia_mirror_skip' },
      { worldId: 'roche_slingshot', courseId: 'orion_twilight_shear' },
      { worldId: 'grand_harmonic', courseId: 'sahara_playa_cascade' },
      { worldId: 'velvet_shear', courseId: 'velvet_shear' },
      { worldId: 'vulcan_caldera', courseId: 'vulcan_caldera' },
      { worldId: 'borealis_fjord', courseId: 'borealis_fjord' },
      { worldId: 'free_flight', courseId: 'free_flight' },
    ];
    const parkourBestMs: Record<string, number> = {};
    worldCourses.forEach(({ courseId }, idx) => {
      parkourBestMs[courseId] = 20000 + idx * 1000;
    });

    const atlas = createFieldAtlas(root as unknown as HTMLElement);
    atlas.update({ activeWorldId: 'calibration', parkourBestMs });
    atlas.show();

    for (const { worldId, courseId } of worldCourses) {
      atlas.selectWorld(worldId);
      const rows = root.querySelectorAll('.fa-parkour-row');
      expect(rows.length).toBe(worldCourses.length);
      expect(rows[0].dataset.courseId).toBe(courseId);
      expect(rows[0].classList.contains('is-current-world')).toBe(true);
      const highlighted = rows.filter((r) => r.classList.contains('is-current-world'));
      expect(highlighted.length).toBe(1);
    }

    atlas.destroy();
  });

  it('badges outer_frontier secret cards as EXPEDITION ONLY during Sortie (extended === false) with zero spoilers', () => {
    const atlas = createFieldAtlas(root as unknown as HTMLElement);
    atlas.update({
      activeWorldId: 'calibration',
      discoveredSecrets: [],
      extended: false,
    });
    atlas.show();

    for (const worldId of FLIGHT_WORLDS) {
      atlas.selectWorld(worldId);
      const secrets = getSecretsForWorld(worldId);
      const cards = root.querySelectorAll('.fa-secret-card');
      expect(cards.length).toBe(secrets.length);

      const outerCards = cards.filter((c) => c.dataset.expeditionOnly === 'true');
      const innerCards = cards.filter((c) => c.dataset.expeditionOnly !== 'true');
      expect(outerCards.length).toBe(secrets.filter((s) => s.band === 'outer_frontier').length);
      expect(innerCards.length).toBe(secrets.filter((s) => s.band === 'inner_mid').length);

      for (const card of outerCards) {
        expect(card.textContent).toContain('EXPEDITION ONLY');
        expect(card.dataset.secretId).toBeUndefined();
        expect(card.textContent).not.toMatch(/\d/);
        const dump = collectTextAndSemanticAttrs(card);
        for (const secret of secrets) {
          expect(dump).not.toContain(secret.name);
          expect(dump).not.toContain(secret.id);
          expect(dump).not.toContain(String(secret.pos.x));
          expect(dump).not.toContain(String(secret.pos.z));
        }
      }
      for (const card of innerCards) {
        expect(card.textContent).not.toContain('EXPEDITION ONLY');
      }
    }

    // Switching back to Expedition (extended: true) removes EXPEDITION ONLY badges
    atlas.update({
      activeWorldId: 'calibration',
      discoveredSecrets: [],
      extended: true,
    });
    expect(root.querySelectorAll('.fa-secret-card').some((c) => c.textContent.includes('EXPEDITION ONLY'))).toBe(false);
    expect(root.querySelectorAll('[data-expedition-only="true"]').length).toBe(0);

    // Partial updates without explicit `extended` keep Sortie state sticky, and discovered outer cards still badge truthfully
    const outerFound = SECRET_SITE_BY_ID.aurelia_wind_bell_saddle!;
    atlas.update({
      activeWorldId: 'calibration',
      discoveredSecrets: [outerFound.id],
      extended: false,
    });
    atlas.update({
      activeWorldId: 'calibration',
      discoveredSecrets: [outerFound.id],
    });
    const foundOuterCard = root.querySelector(`[data-secret-id="${outerFound.id}"]`);
    expect(foundOuterCard?.dataset.expeditionOnly).toBe('true');
    expect(foundOuterCard?.textContent).toContain('EXPEDITION ONLY');

    atlas.destroy();
  });
});
