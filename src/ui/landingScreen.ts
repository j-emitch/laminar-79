import './landingScreen.css';
import type { FlightWorld } from '../sim/flightMastery';
import type { CraftTierId } from '../sim/types';

export type LandingMode = 'expedition' | 'sortie' | 'hoverboard' | 'windsurf' | 'on_foot';

export interface LandingWorldCard {
  id: FlightWorld;
  name: string;
  biomeTag: string;
  gravityG: number;
  tempC: number;
  karmanAltitudeM: number;
  charted: boolean;
  surfaceStatus?: string;
  accentColor?: string;
}

export interface LandingCraftCard {
  id: CraftTierId;
  tierNumber: 1 | 2 | 3 | 4;
  codeName: string;
  title: string;
  tagline: string;
  accentColor: string;
  owned: boolean;
  selected: boolean;
  costCredits?: number;
  requiredXp?: number;
}

export interface LandingDossierSummary {
  xp: number;
  credits: number;
  discoveredCount: number;
  totalWorlds: number;
  cradleRatingG: number;
  peakMach: number;
  peakG: number;
  bestFlowChain: number;
  labUnlockActive: boolean;
  activeWorldId: FlightWorld;
  activeCraftId: CraftTierId;
  activeMode: LandingMode;
  surfaceStatus?: string;
}

export interface LandingScreenState {
  worlds: readonly LandingWorldCard[];
  crafts: readonly LandingCraftCard[];
  dossier: LandingDossierSummary;
}

export interface LandingScreenCallbacks {
  onLaunch: (mode: LandingMode, worldId: FlightWorld, craftId: CraftTierId) => void;
  onSelectMode?: (mode: LandingMode) => void;
  onSelectWorld?: (worldId: FlightWorld) => void;
  onSelectCraft?: (craftId: CraftTierId) => void;
  onToggleLabUnlock?: (enabled: boolean) => void;
  onOpenHangar: (tab?: 'missions' | 'hangar' | 'jev' | 'controls') => void;
}

export interface LandingScreenController {
  update(state: LandingScreenState): void;
  setTelemetry(patch: {
    gravityG?: number;
    tempC?: number;
    karmanAltitudeM?: number;
    surfaceStatus?: string;
    worldName?: string;
  }): void;
  show(focusPrimary?: boolean): void;
  hide(): void;
  isVisible(): boolean;
  getActiveMode(): LandingMode;
  getActiveWorld(): FlightWorld;
  getActiveCraft(): CraftTierId;
  destroy(): void;
}

interface ModeSpec {
  id: LandingMode;
  label: string;
  desc: string;
  ctaSub: string;
}

const MODE_SPECS: readonly ModeSpec[] = [
  {
    id: 'expedition',
    label: 'EXPEDITION',
    desc: '8-world seamless orbital flight',
    ctaSub: 'ENTER // LAUNCH EXPEDITION',
  },
  {
    id: 'sortie',
    label: 'SORTIE',
    desc: 'Encounter mission & rival duel',
    ctaSub: 'ENTER // LAUNCH SORTIE',
  },
  {
    id: 'hoverboard',
    label: 'HOVERBOARD',
    desc: 'Amphibious land + water free-ride',
    ctaSub: 'ENTER // DEPLOY BOARD',
  },
  {
    id: 'windsurf',
    label: 'WINDSURF',
    desc: 'Hydro-foil & mag-skate free-ride',
    ctaSub: 'ENTER // RIG HYDRO-SAIL',
  },
  {
    id: 'on_foot',
    label: 'ON FOOT',
    desc: 'Parkour, tools & scanner trek',
    ctaSub: 'ENTER // DEPLOY ON FOOT',
  },
];

const HIDE_DISSOLVE_MS = 260;

function safeNum(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function formatTemp(tempC: number): string {
  const rounded = Math.round(safeNum(tempC, 0));
  return `${rounded > 0 ? '+' : ''}${rounded}°C`;
}

function formatGravity(g: number): string {
  return `${safeNum(g, 1).toFixed(2)} g`;
}

function formatKarman(m: number): string {
  return `${Math.round(Math.max(0, safeNum(m, 1200))).toLocaleString('en-US')} m`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function createCrestSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 36 36');
  svg.setAttribute('class', 'ls-crest-svg');
  svg.setAttribute('aria-hidden', 'true');

  const frame = document.createElementNS(ns, 'rect');
  frame.setAttribute('x', '1.5');
  frame.setAttribute('y', '1.5');
  frame.setAttribute('width', '33');
  frame.setAttribute('height', '33');
  frame.setAttribute('rx', '8');
  frame.setAttribute('fill', 'rgba(5, 19, 20, 0.9)');
  frame.setAttribute('stroke', 'rgba(56, 248, 176, 0.65)');
  frame.setAttribute('stroke-width', '1.4');
  svg.appendChild(frame);

  const ring = document.createElementNS(ns, 'circle');
  ring.setAttribute('cx', '18');
  ring.setAttribute('cy', '18');
  ring.setAttribute('r', '12.5');
  ring.setAttribute('fill', 'none');
  ring.setAttribute('stroke', '#38f8b0');
  ring.setAttribute('stroke-width', '1.3');
  ring.setAttribute('stroke-opacity', '0.72');
  svg.appendChild(ring);

  const disc = document.createElementNS(ns, 'path');
  disc.setAttribute('d', 'M6 19.5c4.5-1.7 19.5-1.7 24 0');
  disc.setAttribute('fill', 'none');
  disc.setAttribute('stroke', '#42ffd2');
  disc.setAttribute('stroke-width', '2.1');
  disc.setAttribute('stroke-linecap', 'round');
  svg.appendChild(disc);

  const dome = document.createElementNS(ns, 'path');
  dome.setAttribute('d', 'M12 18c1.7-5.2 10.3-5.2 12 0z');
  dome.setAttribute('fill', '#38f8b0');
  svg.appendChild(dome);

  const beacon = document.createElementNS(ns, 'circle');
  beacon.setAttribute('cx', '18');
  beacon.setAttribute('cy', '23.2');
  beacon.setAttribute('r', '1.8');
  beacon.setAttribute('fill', '#ffd166');
  svg.appendChild(beacon);

  return svg;
}

export function createLandingScreen(
  container: HTMLElement,
  callbacks: LandingScreenCallbacks
): LandingScreenController {
  let visible = false;
  let hideTimer: number | null = null;
  let activeMode: LandingMode = 'expedition';
  let activeWorldId: FlightWorld = 'calibration';
  let activeCraftId: CraftTierId = 'sol_drifter';
  let labUnlockActive = false;
  let worlds: LandingWorldCard[] = [];
  let crafts: LandingCraftCard[] = [];

  // Build static accessible shell once; data updates mutate textContent/attributes in place.
  const shell = el('div', 'ls-shell');
  shell.setAttribute('role', 'region');
  shell.setAttribute('aria-label', 'LAMINAR // 79 Mission Control');

  // --- Top Command Band ---
  const topbar = el('header', 'ls-topbar');

  const brand = el('div', 'ls-brand');
  brand.appendChild(createCrestSvg());
  const brandCopy = el('div', 'ls-brand-copy');
  const title = el('h1', 'ls-title');
  title.append(document.createTextNode('LAMINAR '));
  const sep = el('span', 'ls-title-sep', '//');
  title.append(sep, document.createTextNode(' 79'));
  brandCopy.append(title, el('p', 'ls-subtitle', 'STRATOSPHERIC CIRCUIT · REV 07-79'));
  brand.appendChild(brandCopy);

  const ticker = el('div', 'ls-ticker');
  ticker.setAttribute('aria-live', 'polite');
  ticker.setAttribute('aria-label', 'Active world telemetry');

  const makeTickerItem = (label: string, valClass = '') => {
    const item = el('span', 'ls-ticker-item');
    item.appendChild(el('span', 'ls-ticker-label', label));
    const val = el('span', `ls-ticker-val ${valClass}`.trim(), '--');
    item.appendChild(val);
    return { item, val };
  };

  const tWorld = makeTickerItem('WORLD', 'is-emerald');
  const tGrav = makeTickerItem('GRAV');
  const tTemp = makeTickerItem('TEMP');
  const tKarman = makeTickerItem('KÁRMÁN', 'is-gold');
  const tSurface = makeTickerItem('SURFACE', 'is-emerald');

  const makeDot = () => el('span', 'ls-ticker-sep', '·');
  ticker.append(
    tWorld.item,
    makeDot(),
    tGrav.item,
    makeDot(),
    tTemp.item,
    makeDot(),
    tKarman.item,
    makeDot(),
    tSurface.item
  );

  const topActions = el('div', 'ls-topbar-actions');
  const hangarBtn = el('button', 'ls-hangar-btn');
  hangarBtn.type = 'button';
  hangarBtn.id = 'ls-open-hangar-btn';
  hangarBtn.append(el('span', 'ls-keycap', 'ESC'), document.createTextNode('FULL HANGAR'));
  hangarBtn.addEventListener('click', () => {
    callbacks.onOpenHangar('hangar');
  });
  topActions.appendChild(hangarBtn);

  topbar.append(brand, ticker, topActions);

  // --- Center Unobstructed Live-Canvas Aperture ---
  const aperture = el('div', 'ls-aperture');
  aperture.setAttribute('aria-hidden', 'true');

  // --- Lower Command Stack ---
  const lower = el('div', 'ls-lower');

  // 5-Mode Launcher Strip + Primary Launch Button
  const launchRow = el('div', 'ls-launch-row');
  const modeStrip = el('div', 'ls-mode-strip');
  modeStrip.id = 'landing-mode-strip';
  modeStrip.setAttribute('role', 'radiogroup');
  modeStrip.setAttribute('aria-label', 'Flight or free-ride mode');

  const modeButtons = new Map<LandingMode, HTMLButtonElement>();
  for (const spec of MODE_SPECS) {
    const btn = el('button', 'ls-mode-btn');
    btn.type = 'button';
    btn.dataset.mode = spec.id;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(spec.id === activeMode));
    btn.append(el('span', 'ls-mode-name', spec.label), el('span', 'ls-mode-desc', spec.desc));
    btn.addEventListener('click', () => {
      activeMode = spec.id;
      syncModeButtons();
      callbacks.onSelectMode?.(spec.id);
    });
    modeButtons.set(spec.id, btn);
    modeStrip.appendChild(btn);
  }

  const launchBtn = el('button', 'ls-launch-btn');
  launchBtn.type = 'button';
  launchBtn.id = 'ls-launch-btn';
  const launchMain = el('span', '', 'LAUNCH');
  const launchSub = el('span', 'ls-launch-sub', MODE_SPECS[0].ctaSub);
  launchBtn.append(launchMain, launchSub);
  launchBtn.addEventListener('click', () => {
    callbacks.onLaunch(activeMode, activeWorldId, activeCraftId);
  });

  launchRow.append(modeStrip, launchBtn);

  // Bottom Mission Deck (8-World Strip + 4-Craft Strip + Dossier Bar)
  const deck = el('div', 'ls-deck');

  const worldSection = el('div', 'ls-world-section');
  const scrollPrevBtn = el('button', 'ls-scroll-btn', '‹');
  scrollPrevBtn.type = 'button';
  scrollPrevBtn.setAttribute('aria-label', 'Previous world');
  scrollPrevBtn.addEventListener('click', () => cycleWorld(-1));

  const worldStrip = el('div', 'ls-world-strip');
  worldStrip.setAttribute('role', 'listbox');
  worldStrip.setAttribute('aria-orientation', 'horizontal');
  worldStrip.setAttribute('aria-label', 'Select world');

  const scrollNextBtn = el('button', 'ls-scroll-btn', '›');
  scrollNextBtn.type = 'button';
  scrollNextBtn.setAttribute('aria-label', 'Next world');
  scrollNextBtn.addEventListener('click', () => cycleWorld(1));

  worldSection.append(scrollPrevBtn, worldStrip, scrollNextBtn);

  const craftRow = el('div', 'ls-craft-row');
  const craftStrip = el('div', 'ls-craft-strip');
  craftStrip.setAttribute('role', 'radiogroup');
  craftStrip.setAttribute('aria-label', 'Quick-select aircraft');

  const labToggleBtn = el('button', 'ls-lab-toggle');
  labToggleBtn.type = 'button';
  labToggleBtn.id = 'ls-lab-unlock-btn';
  labToggleBtn.setAttribute('aria-pressed', 'false');
  labToggleBtn.append(el('span', '', 'LAB UNLOCK'));
  const labStateSpan = el('span', 'ls-lab-state', 'OFF');
  labToggleBtn.appendChild(labStateSpan);
  labToggleBtn.addEventListener('click', () => {
    labUnlockActive = !labUnlockActive;
    syncLabToggle();
    syncCraftSelection();
    callbacks.onToggleLabUnlock?.(labUnlockActive);
  });

  craftRow.append(craftStrip, labToggleBtn);

  // Dossier Summary Bar
  const dossierBar = el('footer', 'ls-dossier-bar');
  const statsWrap = el('div', 'ls-dossier-stats');

  const makeStat = (label: string, valClass = '') => {
    const wrap = el('span', 'ls-stat');
    wrap.appendChild(el('span', 'ls-stat-lbl', label));
    const val = el('span', `ls-stat-val ${valClass}`.trim(), '--');
    wrap.appendChild(val);
    return { wrap, val };
  };

  const sXp = makeStat('XP', 'emerald');
  const sCredits = makeStat('CREDITS', 'gold');
  const sDiscovered = makeStat('CHARTED');
  const sCradle = makeStat('CRADLE');
  const sMach = makeStat('PEAK MACH', 'emerald');
  const sPeakG = makeStat('PEAK G', 'gold');
  const sChain = makeStat('BEST CHAIN');

  statsWrap.append(
    sXp.wrap,
    sCredits.wrap,
    sDiscovered.wrap,
    sCradle.wrap,
    sMach.wrap,
    sPeakG.wrap,
    sChain.wrap
  );

  const kbHint = el(
    'span',
    'ls-kb-hint',
    '←/→ WORLD · TAB FOCUS · ENTER LAUNCH · ESC HANGAR'
  );
  dossierBar.append(statsWrap, kbHint);

  deck.append(worldSection, craftRow, dossierBar);
  lower.append(launchRow, deck);
  shell.append(topbar, aperture, lower);

  container.replaceChildren(shell);

  // Dynamic card node pools keyed by ID
  const worldNodes = new Map<FlightWorld, HTMLButtonElement>();
  const craftNodes = new Map<CraftTierId, HTMLButtonElement>();
  let renderedWorldOrder: FlightWorld[] = [];
  let renderedCraftOrder: CraftTierId[] = [];

  function syncModeButtons(): void {
    const activeSpec = MODE_SPECS.find((m) => m.id === activeMode) ?? MODE_SPECS[0];
    for (const [id, btn] of modeButtons) {
      const active = id === activeMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
      btn.tabIndex = active ? 0 : -1;
    }
    launchSub.textContent = activeSpec.ctaSub;
  }

  function syncLabToggle(): void {
    labToggleBtn.setAttribute('aria-pressed', String(labUnlockActive));
    labStateSpan.textContent = labUnlockActive ? 'ON' : 'OFF';
  }

  function syncTelemetryFromWorld(world: LandingWorldCard | undefined, surfaceOverride?: string): void {
    if (!world) return;
    tWorld.val.textContent = world.name.toUpperCase();
    tGrav.val.textContent = formatGravity(world.gravityG);
    tTemp.val.textContent = formatTemp(world.tempC);
    tKarman.val.textContent = formatKarman(world.karmanAltitudeM);
    tSurface.val.textContent = (surfaceOverride ?? world.surfaceStatus ?? 'LAMINAR // READY').toUpperCase();
  }

  function selectWorld(worldId: FlightWorld, notify: boolean): void {
    const target = worlds.find((w) => w.id === worldId);
    if (!target) return;
    activeWorldId = worldId;
    for (const [id, node] of worldNodes) {
      const sel = id === worldId;
      node.classList.toggle('is-selected', sel);
      node.setAttribute('aria-selected', String(sel));
      node.tabIndex = sel ? 0 : -1;
      if (sel) {
        const reducedMotion = Boolean(
          window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
        );
        node.scrollIntoView({
          behavior: reducedMotion ? 'auto' : 'smooth',
          block: 'nearest',
          inline: 'nearest',
        });
      }
    }
    syncTelemetryFromWorld(target);
    if (notify) callbacks.onSelectWorld?.(worldId);
  }

  function cycleWorld(delta: -1 | 1): void {
    if (worlds.length === 0) return;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const keepWorldFocus =
      typeof HTMLElement !== 'undefined' &&
      activeEl instanceof HTMLElement &&
      Boolean(worldStrip.contains?.(activeEl)) &&
      activeEl.getAttribute('role') === 'option';
    const idx = Math.max(0, worlds.findIndex((w) => w.id === activeWorldId));
    const nextIdx = (idx + delta + worlds.length) % worlds.length;
    const nextId = worlds[nextIdx].id;
    selectWorld(nextId, true);
    if (keepWorldFocus) {
      worldNodes.get(nextId)?.focus?.();
    }
  }

  function renderWorlds(nextWorlds: readonly LandingWorldCard[]): void {
    worlds = [...nextWorlds];
    const seen = new Set<FlightWorld>();
    let orderMatches = renderedWorldOrder.length === nextWorlds.length;
    if (orderMatches) {
      for (let i = 0; i < nextWorlds.length; i++) {
        if (renderedWorldOrder[i] !== nextWorlds[i].id) {
          orderMatches = false;
          break;
        }
      }
    }

    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const focusedWorldId =
      !orderMatches &&
      typeof HTMLElement !== 'undefined' &&
      activeEl instanceof HTMLElement &&
      Boolean(worldStrip.contains?.(activeEl))
        ? (activeEl.closest?.<HTMLElement>('[data-world-id]')?.dataset.worldId as
            | FlightWorld
            | undefined)
        : undefined;
    const frag = orderMatches ? null : document.createDocumentFragment();
    const resolvedWorldId = nextWorlds.some((w) => w.id === activeWorldId)
      ? activeWorldId
      : nextWorlds[0]?.id;

    nextWorlds.forEach((w, idx) => {
      seen.add(w.id);
      let card = worldNodes.get(w.id);
      if (!card) {
        card = el('button', 'ls-world-card');
        card.type = 'button';
        card.dataset.worldId = w.id;
        card.setAttribute('role', 'option');

        const top = el('div', 'ls-world-top');
        top.append(el('span', 'ls-world-idx'), el('span', 'ls-world-charted'));

        const name = el('div', 'ls-world-name');
        const biome = el('div', 'ls-world-biome');

        const stats = el('div', 'ls-world-stats');
        stats.append(
          el('span', 'ls-world-grav'),
          el('span', 'ls-world-temp'),
          el('span', 'ls-world-karman')
        );

        card.append(top, name, biome, stats);
        card.addEventListener('click', () => {
          selectWorld(w.id, true);
        });
        card.addEventListener('dblclick', () => {
          selectWorld(w.id, true);
          callbacks.onLaunch(activeMode, w.id, activeCraftId);
        });
        worldNodes.set(w.id, card);
      }

      if (w.accentColor) {
        card.style.setProperty('--world-accent', w.accentColor);
      }
      const isSel = w.id === activeWorldId;
      card.classList.toggle('is-selected', isSel);
      card.setAttribute('aria-selected', String(isSel));
      card.tabIndex = w.id === resolvedWorldId ? 0 : -1;
      card.setAttribute(
        'aria-label',
        `${w.name}, ${w.biomeTag}, ${formatGravity(w.gravityG)}, ${formatTemp(w.tempC)}, Karman ${formatKarman(w.karmanAltitudeM)}${w.charted ? ', charted' : ''}`
      );

      card.querySelector('.ls-world-idx')!.textContent = String(idx + 1).padStart(2, '0');
      const chartedEl = card.querySelector('.ls-world-charted')!;
      chartedEl.textContent = w.charted ? '✓' : '○';
      chartedEl.classList.toggle('is-empty', !w.charted);
      card.querySelector('.ls-world-name')!.textContent = w.name;
      card.querySelector('.ls-world-biome')!.textContent = w.biomeTag;
      card.querySelector('.ls-world-grav')!.textContent = `${safeNum(w.gravityG, 1).toFixed(2)}g`;
      card.querySelector('.ls-world-temp')!.textContent = formatTemp(w.tempC);
      card.querySelector('.ls-world-karman')!.textContent = `${Math.round(safeNum(w.karmanAltitudeM, 1200))}m`;

      if (frag) frag.appendChild(card);
    });

    for (const [id, node] of worldNodes) {
      if (!seen.has(id)) {
        node.remove();
        worldNodes.delete(id);
      }
    }

    if (frag) {
      worldStrip.replaceChildren(frag);
      renderedWorldOrder = nextWorlds.map((w) => w.id);
      if (focusedWorldId) {
        worldNodes.get(focusedWorldId)?.focus?.();
      }
    }
  }

  function renderCrafts(nextCrafts: readonly LandingCraftCard[]): void {
    crafts = [...nextCrafts];
    const seen = new Set<CraftTierId>();
    let orderMatches = renderedCraftOrder.length === nextCrafts.length;
    if (orderMatches) {
      for (let i = 0; i < nextCrafts.length; i++) {
        if (renderedCraftOrder[i] !== nextCrafts[i].id) {
          orderMatches = false;
          break;
        }
      }
    }

    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const focusedCraftId =
      !orderMatches &&
      typeof HTMLElement !== 'undefined' &&
      activeEl instanceof HTMLElement &&
      Boolean(craftStrip.contains?.(activeEl))
        ? (activeEl.closest?.<HTMLElement>('[data-craft-id]')?.dataset.craftId as
            | CraftTierId
            | undefined)
        : undefined;
    const frag = orderMatches ? null : document.createDocumentFragment();

    for (const c of nextCrafts) {
      seen.add(c.id);
      let btn = craftNodes.get(c.id);
      if (!btn) {
        btn = el('button', 'ls-craft-btn');
        btn.type = 'button';
        btn.dataset.craftId = c.id;
        btn.setAttribute('role', 'radio');

        const main = el('div', 'ls-craft-main');
        main.append(el('span', 'ls-craft-code'), el('span', 'ls-craft-title'));
        const badge = el('span', 'ls-craft-badge');

        btn.append(main, badge);
        btn.addEventListener('click', () => {
          const current = crafts.find((item) => item.id === c.id);
          if (!current) return;
          if (current.owned || labUnlockActive) {
            activeCraftId = current.id;
            syncCraftSelection();
            callbacks.onSelectCraft?.(current.id);
          } else {
            callbacks.onOpenHangar('hangar');
          }
        });
        craftNodes.set(c.id, btn);
      }

      btn.style.setProperty('--craft-accent', c.accentColor);
      const selectable = c.owned || labUnlockActive;
      const selected = c.id === activeCraftId;
      btn.classList.toggle('is-selected', selected);
      btn.classList.toggle('is-locked', !selectable);
      btn.setAttribute('aria-checked', String(selected));
      btn.setAttribute(
        'aria-label',
        `Tier ${c.tierNumber} ${c.codeName} ${c.title}${selectable ? '' : ', locked — open Hangar or enable Lab Unlock'}`
      );

      btn.querySelector('.ls-craft-code')!.textContent = `T${c.tierNumber} // ${c.codeName}`;
      btn.querySelector('.ls-craft-title')!.textContent = c.title;
      btn.querySelector('.ls-craft-badge')!.textContent = selected
        ? 'ACTIVE'
        : c.owned
          ? 'READY'
          : labUnlockActive
            ? 'LAB'
            : 'LOCKED';

      if (frag) frag.appendChild(btn);
    }

    for (const [id, node] of craftNodes) {
      if (!seen.has(id)) {
        node.remove();
        craftNodes.delete(id);
      }
    }

    if (frag) {
      craftStrip.replaceChildren(frag);
      renderedCraftOrder = nextCrafts.map((c) => c.id);
      if (focusedCraftId) {
        craftNodes.get(focusedCraftId)?.focus?.();
      }
    }
    const currentFocusId =
      typeof HTMLElement !== 'undefined' &&
      activeEl instanceof HTMLElement &&
      Boolean(craftStrip.contains?.(activeEl))
        ? (activeEl.closest?.<HTMLElement>('[data-craft-id]')?.dataset.craftId as
            | CraftTierId
            | undefined)
        : undefined;
    setCraftRovingTabIndex(focusedCraftId ?? currentFocusId ?? activeCraftId);
  }

  function setCraftRovingTabIndex(focusId: CraftTierId | undefined): void {
    const resolvedId =
      focusId && craftNodes.has(focusId)
        ? focusId
        : craftNodes.has(activeCraftId)
          ? activeCraftId
          : crafts[0]?.id;
    for (const c of crafts) {
      const node = craftNodes.get(c.id);
      if (node) node.tabIndex = c.id === resolvedId ? 0 : -1;
    }
  }

  function syncCraftSelection(): void {
    for (const c of crafts) {
      const node = craftNodes.get(c.id);
      if (!node) continue;
      const selectable = c.owned || labUnlockActive;
      const selected = c.id === activeCraftId;
      node.classList.toggle('is-selected', selected);
      node.classList.toggle('is-locked', !selectable);
      node.setAttribute('aria-checked', String(selected));
      node.setAttribute(
        'aria-label',
        `Tier ${c.tierNumber} ${c.codeName} ${c.title}${selectable ? '' : ', locked — open Hangar or enable Lab Unlock'}`
      );
      node.querySelector('.ls-craft-badge')!.textContent = selected
        ? 'ACTIVE'
        : c.owned
          ? 'READY'
          : labUnlockActive
            ? 'LAB'
            : 'LOCKED';
    }
    setCraftRovingTabIndex(activeCraftId);
  }

  function isWithinElement(containerEl: HTMLElement, node: EventTarget | null): boolean {
    if (!node || typeof Node === 'undefined' || !(node instanceof Node)) return false;
    return Boolean(containerEl.contains?.(node));
  }

  function onModeStripKeyDown(e: KeyboardEvent): void {
    if (!visible || isHangarModalOpen()) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    let nextIdx = -1;
    const curIdx = Math.max(0, MODE_SPECS.findIndex((m) => m.id === activeMode));
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (curIdx + 1) % MODE_SPECS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      nextIdx = (curIdx - 1 + MODE_SPECS.length) % MODE_SPECS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = MODE_SPECS.length - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    activeMode = MODE_SPECS[nextIdx].id;
    syncModeButtons();
    callbacks.onSelectMode?.(activeMode);
    modeButtons.get(activeMode)?.focus?.();
  }

  function onCraftStripKeyDown(e: KeyboardEvent): void {
    if (!visible || isHangarModalOpen() || crafts.length === 0) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const focusedBtn =
      typeof HTMLElement !== 'undefined' &&
      activeEl instanceof HTMLElement &&
      craftStrip.contains?.(activeEl)
        ? activeEl.closest?.<HTMLElement>('[data-craft-id]')
        : null;
    const focusedId = focusedBtn?.dataset.craftId as CraftTierId | undefined;
    const curIdx = Math.max(
      0,
      crafts.findIndex((c) => c.id === (focusedId ?? activeCraftId))
    );
    let nextIdx = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (curIdx + 1) % crafts.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      nextIdx = (curIdx - 1 + crafts.length) % crafts.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = crafts.length - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    const targetCraft = crafts[nextIdx];
    if (targetCraft.owned || labUnlockActive) {
      activeCraftId = targetCraft.id;
      syncCraftSelection();
      callbacks.onSelectCraft?.(targetCraft.id);
    } else {
      setCraftRovingTabIndex(targetCraft.id);
    }
    craftNodes.get(targetCraft.id)?.focus?.();
  }

  function onWorldStripKeyDown(e: KeyboardEvent): void {
    if (!visible || isHangarModalOpen() || worlds.length === 0) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      cycleWorld(-1);
      worldNodes.get(activeWorldId)?.focus?.();
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      cycleWorld(1);
      worldNodes.get(activeWorldId)?.focus?.();
      return;
    }
    let nextIdx = -1;
    if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = worlds.length - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    const nextId = worlds[nextIdx].id;
    selectWorld(nextId, true);
    worldNodes.get(nextId)?.focus?.();
  }

  modeStrip.addEventListener('keydown', onModeStripKeyDown);
  craftStrip.addEventListener('keydown', onCraftStripKeyDown);
  worldStrip.addEventListener('keydown', onWorldStripKeyDown);

  function isHangarModalOpen(): boolean {
    const dlg = document.getElementById('hangar-dialog');
    return dlg instanceof HTMLDialogElement && dlg.open;
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!visible || isHangarModalOpen()) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const target = e.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ) {
      return;
    }

    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (
        isWithinElement(modeStrip, activeEl) ||
        isWithinElement(craftStrip, activeEl) ||
        isWithinElement(worldStrip, activeEl) ||
        isWithinElement(modeStrip, target) ||
        isWithinElement(craftStrip, target) ||
        isWithinElement(worldStrip, target)
      ) {
        return;
      }
      e.preventDefault();
      cycleWorld(e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      callbacks.onOpenHangar('hangar');
      return;
    }

    if (e.key === 'Enter') {
      if (target instanceof HTMLButtonElement) {
        if (
          target === hangarBtn ||
          target === labToggleBtn ||
          target === scrollPrevBtn ||
          target === scrollNextBtn ||
          target === launchBtn ||
          target.classList.contains('ls-craft-btn') ||
          target.classList.contains('ls-world-card') ||
          Boolean(target.closest?.('.ls-world-card'))
        ) {
          return;
        }
        if (target.classList.contains('ls-mode-btn')) {
          const modeAttr = target.dataset.mode as LandingMode | undefined;
          if (modeAttr && MODE_SPECS.some((m) => m.id === modeAttr)) {
            activeMode = modeAttr;
            syncModeButtons();
            callbacks.onSelectMode?.(modeAttr);
          }
        }
      } else if (
        typeof HTMLElement !== 'undefined' &&
        target instanceof HTMLElement &&
        Boolean(target.closest?.('.ls-world-card'))
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      callbacks.onLaunch(activeMode, activeWorldId, activeCraftId);
    }
  }

  window.addEventListener('keydown', onKeyDown, true);

  function update(state: LandingScreenState): void {
    const { dossier } = state;
    activeMode = dossier.activeMode;
    activeWorldId = dossier.activeWorldId;
    activeCraftId = dossier.activeCraftId;
    labUnlockActive = Boolean(dossier.labUnlockActive);

    syncModeButtons();
    syncLabToggle();
    renderWorlds(state.worlds);
    renderCrafts(state.crafts);

    const activeWorld =
      worlds.find((w) => w.id === activeWorldId) ?? worlds[0];
    if (activeWorld && activeWorld.id !== activeWorldId) {
      activeWorldId = activeWorld.id;
    }
    syncTelemetryFromWorld(activeWorld, dossier.surfaceStatus);

    const totalWorlds = Math.max(1, Math.round(safeNum(dossier.totalWorlds, worlds.length || 8)));
    const discovered = Math.max(0, Math.round(safeNum(dossier.discoveredCount, 0)));
    sXp.val.textContent = Math.round(safeNum(dossier.xp, 0)).toLocaleString('en-US');
    sCredits.val.textContent = `${Math.round(safeNum(dossier.credits, 0)).toLocaleString('en-US')} CR`;
    sDiscovered.val.textContent = `${discovered}/${totalWorlds}`;
    sCradle.val.textContent = `${safeNum(dossier.cradleRatingG, 7.5).toFixed(1)} g`;
    sMach.val.textContent = `M ${safeNum(dossier.peakMach, 0).toFixed(2)}`;
    sPeakG.val.textContent = `${safeNum(dossier.peakG, 1).toFixed(1)} G`;
    sChain.val.textContent = `×${Math.max(0, Math.round(safeNum(dossier.bestFlowChain, 0)))}`;
  }

  function setTelemetry(patch: {
    gravityG?: number;
    tempC?: number;
    karmanAltitudeM?: number;
    surfaceStatus?: string;
    worldName?: string;
  }): void {
    if (patch.worldName !== undefined) tWorld.val.textContent = patch.worldName.toUpperCase();
    if (patch.gravityG !== undefined) tGrav.val.textContent = formatGravity(patch.gravityG);
    if (patch.tempC !== undefined) tTemp.val.textContent = formatTemp(patch.tempC);
    if (patch.karmanAltitudeM !== undefined) {
      tKarman.val.textContent = formatKarman(patch.karmanAltitudeM);
    }
    if (patch.surfaceStatus !== undefined) {
      tSurface.val.textContent = patch.surfaceStatus.toUpperCase();
    }
  }

  function show(focusPrimary = true): void {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
    const wasHidden = container.hidden || !visible;
    visible = true;
    container.hidden = false;
    container.classList.remove('is-hiding');
    if (wasHidden) {
      // Flush layout once so opacity dissolve reliably animates from 0 -> 1.
      void container.offsetWidth;
    }
    container.classList.add('is-visible');
    if (focusPrimary) {
      window.requestAnimationFrame(() => {
        if (visible && !isHangarModalOpen()) {
          launchBtn.focus({ preventScroll: true });
        }
      });
    }
  }

  function hide(): void {
    if (!visible && container.hidden) return;
    visible = false;
    container.classList.remove('is-visible');
    container.classList.add('is-hiding');
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
    }
    hideTimer = window.setTimeout(() => {
      hideTimer = null;
      if (!visible) {
        container.hidden = true;
        container.classList.remove('is-hiding');
      }
    }, HIDE_DISSOLVE_MS);
  }

  function destroy(): void {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
    visible = false;
    window.removeEventListener('keydown', onKeyDown, true);
    container.classList.remove('is-visible', 'is-hiding');
    container.hidden = true;
    container.replaceChildren();
    worldNodes.clear();
    craftNodes.clear();
    renderedWorldOrder = [];
    renderedCraftOrder = [];
  }

  syncModeButtons();
  syncLabToggle();

  return {
    update,
    setTelemetry,
    show,
    hide,
    isVisible: () => visible,
    getActiveMode: () => activeMode,
    getActiveWorld: () => activeWorldId,
    getActiveCraft: () => activeCraftId,
    destroy,
  };
}
