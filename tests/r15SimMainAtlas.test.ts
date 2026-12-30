import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FluidSimEngine, FIXED_DT } from '../src/sim/engine';
import {
  SECRET_SITE_BY_ID,
  checkSecretDiscoveryClaim,
  createEmptyClaimResult,
  getSecretsForWorld,
  type SecretClaimMode,
} from '../src/sim/discoveryAtlas';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { createEmptySpeederControl } from '../src/sim/vehicleMode';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { CLAIM_MODE_LABELS, createFieldAtlas } from '../src/ui/fieldAtlas';

const mainSource = readFileSync(resolve(__dirname, '../src/main.ts'), 'utf8');
const engineSource = readFileSync(resolve(__dirname, '../src/sim/engine.ts'), 'utf8');

function createSimForWorld(worldId: 'calibration' | 'twin_mirrors', expedition = true): FluidSimEngine {
  const enc = ENCOUNTERS.find((e) => e.id === worldId)!;
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    expedition,
    encounterId: enc.id,
    title: expedition ? 'Expedition' : enc.title,
    subtitle: enc.subtitle,
    bpm: enc.bpm,
    shearLayers: enc.shearLayers,
    thermals: enc.thermals,
    skylabActive: enc.skylabActive,
    hudDisabledPureFlow: false,
    calibrationRings: enc.calibrationRings,
    spawns: [
      {
        id: 'player',
        name: 'Operator',
        isPlayer: true,
        tier: 'sol_drifter',
        upgrades: {
          governorStripped: true,
          counterRotatingRotor: true,
          harmonicCapacitor: true,
          vortexSculptor: true,
        },
        pos: enc.playerSpawnPos,
        vel: enc.playerSpawnVel,
        harmony: 100,
        autoTrim: true,
      },
    ],
  });
  return sim;
}

class FakeNode {
  parentNode: FakeElement | null = null;
  constructor(public rawText = '') {}
  get textContent(): string {
    return this.rawText;
  }
  set textContent(v: string) {
    this.rawText = String(v ?? '');
  }
}

class FakeClassList {
  private readonly set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) this.set.add(token);
    else this.set.delete(token);
    return force;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public readonly classList = new FakeClassList();
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly style: Record<string, string> = {};
  public childNodes: FakeNode[] = [];
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';

  constructor(tagName: string) {
    super('');
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return '';
  }
  set className(v: string) {
    for (const token of v.split(/\s+/)) {
      if (token) this.classList.add(token);
    }
  }
  get textContent(): string {
    if (this.childNodes.length === 0) return this.rawText;
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.rawText = String(v ?? '');
    this.childNodes = [];
  }
  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attributes.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'class') this.className = str;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  appendChild<T extends FakeNode>(child: T): T {
    if (child instanceof FakeDocumentFragment) {
      for (const n of [...child.childNodes]) this.appendChild(n);
      return child;
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  append(...nodes: FakeNode[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  replaceChildren(...nodes: FakeNode[]): void {
    for (const child of [...this.childNodes]) child.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  focus(): void {}
  remove(): void {
    if (this.parentNode) {
      this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this);
      this.parentNode = null;
    }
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

describe('Round 15 sim, main & Field Atlas regressions (GR14 D3/D7/D10/D11/D12)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('1. switches sampleSupportDeckInfo, isNearVineAnchor, and pushOut1PCameraFromParkourWalls to getParkourPhysicsPieces()', () => {
    const extractMethod = (name: string): string => {
      const start = mainSource.indexOf(`private ${name}(`);
      expect(start).toBeGreaterThan(-1);
      const next = mainSource.indexOf('\n  private ', start + 1);
      return mainSource.slice(start, next === -1 ? mainSource.length : next);
    };

    for (const methodName of [
      'sampleSupportDeckInfo',
      'isNearVineAnchor',
      'pushOut1PCameraFromParkourWalls',
    ]) {
      const body = extractMethod(methodName);
      expect(body).toContain('this.sim.getParkourPhysicsPieces()');
      expect(body).not.toContain('getParkourCourse');
    }
  });

  it('2. re-samples stageY/stageOnWater after reclampParkedCraftLateral in handleCraftRecall and clears interact scratch on warp', () => {
    const recallStart = mainSource.indexOf('private handleCraftRecall(');
    const recallEnd = mainSource.indexOf('private handleDeploySpeederKey(', recallStart);
    expect(recallStart).toBeGreaterThan(-1);
    expect(recallEnd).toBeGreaterThan(recallStart);
    const recallBody = mainSource.slice(recallStart, recallEnd);
    expect(recallBody).toMatch(
      /this\.reclampParkedCraftLateral\(this\.parkedCraftPosScratch, ofs\.pos\.y, 2\.5, craftYaw\);\s*const reclampedSurf = this\.sampleCraftParkingSurface\(\s*this\.parkedCraftPosScratch\.x,\s*ofs\.pos\.y,\s*this\.parkedCraftPosScratch\.z,\s*s\s*\);\s*stageY = reclampedSurf\.y;\s*stageOnWater = reclampedSurf\.onWater;\s*this\.parkedCraftPosScratch\.y = stageY;/
    );

    const presentStart = mainSource.indexOf('private presentWorld(');
    const presentEnd = mainSource.indexOf('private handleLandingLaunch(', presentStart);
    const presentBody = mainSource.slice(presentStart, presentEnd);
    expect(presentBody).toContain("hudScratch.interactPrompt = '';");
    expect(presentBody).toContain('hudScratch.interactHoldProgress = 0;');
  });

  it('3. checks calibration rings with a zero-GC for loop and scalar segmentPointDistSq math', () => {
    const sectionStart = engineSource.indexOf('// 4. Check Calibration Rings sequentially');
    const sectionEnd = engineSource.indexOf('// 5. Step Resonance Lock', sectionStart);
    expect(sectionStart).toBeGreaterThan(-1);
    expect(sectionEnd).toBeGreaterThan(sectionStart);
    const loopBody = engineSource.slice(sectionStart, sectionEnd);

    expect(loopBody).not.toContain('.find(');
    expect(loopBody).not.toContain('const segmentPointDist =');
    expect(loopBody).not.toContain('vSub(');
    expect(loopBody).not.toContain('vAddScaled(');
    expect(loopBody).not.toContain('vLen(');
    expect(loopBody).toContain('for (let i = 0; i < rings.length; i++)');
    expect(loopBody).toContain('segmentPointDistSq(');

    // Functional check: flying through the first calibration ring marks it passed
    const sim = createSimForWorld('calibration', false);
    expect(sim.encounter.calibrationRings.length).toBeGreaterThan(0);
    const ring = sim.encounter.calibrationRings[0];
    expect(ring.passed).toBe(false);
    const p = sim.getPlayer()!;
    p.pos = { x: ring.pos.x, y: ring.pos.y, z: ring.pos.z - 5 };
    p.prevPos = { x: ring.pos.x, y: ring.pos.y, z: ring.pos.z + 5 };
    p.vel = { x: 0, y: 0, z: -20 };
    sim.step({ player: createEmptyRawKeys() }, FIXED_DT);
    expect(ring.passed).toBe(true);
  });

  it('4. supports windsurf as a first-class SecretClaimMode, emits it on windsurf claims, includes altClaimModes in wrongModeHint, and renders it on Field Atlas', () => {
    const mode: SecretClaimMode = 'windsurf';
    expect(CLAIM_MODE_LABELS[mode]).toBe('WINDSURF');

    const shrine = SECRET_SITE_BY_ID.pelagia_western_seamount_shrine!;
    expect(shrine.claimMode).toBe('hoverboard');
    expect(shrine.altClaimModes).toEqual(['windsurf']);

    const out = createEmptyClaimResult();
    checkSecretDiscoveryClaim(
      { worldId: 'twin_mirrors', pos: shrine.pos, activeMode: 'on_foot', includeOuterFrontier: true },
      out
    );
    expect(out.claimed).toBe(false);
    expect(out.wrongModeHint).toBe('hoverboard / windsurf');

    // Engine windsurf claim emits claimMode: 'windsurf' in DiscoveryEvent
    const sim = createSimForWorld('twin_mirrors', true);
    sim.deploySpeeder('windsurf', { ...shrine.pos }, 0);
    sim.getWindsurfState().pos = { ...shrine.pos };
    sim.stepSpeeder(createEmptySpeederControl(), FIXED_DT);
    const ev = sim.getLastDiscoveryEvent();
    expect(ev?.secretId).toBe(shrine.id);
    expect(ev?.claimMode).toBe('windsurf');

    // Field Atlas discovered card renders HOVERBOARD / WINDSURF while undiscovered card stays redacted
    const doc = {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createTextNode: (text: string) => new FakeNode(text),
      createDocumentFragment: () => new FakeDocumentFragment(),
    };
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', {
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    const root = new FakeElement('div');
    const atlas = createFieldAtlas(root as unknown as HTMLElement);
    atlas.show();

    // Redacted state: must not leak HOVERBOARD or WINDSURF
    atlas.update({ activeWorldId: 'twin_mirrors', discoveredSecrets: [], extended: true });
    const redactedCard = root.querySelectorAll('.fa-secret-card').find((c) => c.dataset.discovered === 'false');
    expect(redactedCard).toBeDefined();
    expect(redactedCard?.textContent).not.toContain('HOVERBOARD');
    expect(redactedCard?.textContent).not.toContain('WINDSURF');

    // Discovered state: must display HOVERBOARD / WINDSURF
    atlas.update({
      activeWorldId: 'twin_mirrors',
      discoveredSecrets: [shrine.id],
      extended: true,
    });
    const pelagiaSecrets = getSecretsForWorld('twin_mirrors');
    expect(pelagiaSecrets.some((s) => s.id === shrine.id)).toBe(true);
    const discoveredCard = root.querySelector(`[data-secret-id="${shrine.id}"]`);
    expect(discoveredCard).not.toBeNull();
    expect(discoveredCard?.textContent).toContain('HOVERBOARD / WINDSURF');
    atlas.destroy();
  });
});
