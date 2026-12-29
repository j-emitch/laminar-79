import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SIM_DIR = path.join(REPO_ROOT, 'src', 'sim');

const PURE_SURFACE_MODULES = [
  'src/sim/surface/shoreDocksData.ts',
  'src/sim/surface/speederPropsData.ts',
  'src/sim/surface/groundRampsData.ts',
  'src/sim/surface/waterWavesData.ts',
  'src/sim/surface/surfacePhysicsData.ts',
  'src/surface/surfacePhysics.ts',
] as const;

const FORBIDDEN_GLOBALS_RE =
  /\b(THREE|document|window|HTMLElement|HTMLCanvasElement|CanvasRenderingContext2D|WebGLRenderingContext|WebGL2RenderingContext)\b/;

function collectTsFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  out.sort();
  return out;
}

/**
 * Strip JS/TS single-line and block comments while keeping quoted strings intact
 * so comment text mentioning `three` never triggers false positives.
 */
function stripComments(source: string): string {
  let out = '';
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < len) {
        const sc = source[i];
        out += sc;
        if (sc === '\\' && i + 1 < len) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i++;
        if (sc === quote) break;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

function extractImportSpecifiers(source: string): string[] {
  const clean = stripComments(source);
  const specifiers: string[] = [];

  // Static import/export ... from 'spec' (multiline safe, covers `import type` and `export type`)
  const fromRe = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  for (const match of clean.matchAll(fromRe)) {
    const full = match[0];
    // Reject accidental matches like `export const foo = 'bar'` where there is no `from`
    // and it's not a bare side-effect `import 'spec'`.
    if (full.startsWith('export') && !/\bfrom\s+['"]/.test(full)) continue;
    if (full.startsWith('import') && !/\bfrom\s+['"]/.test(full)) {
      if (!/^import\s+['"][^'"]+['"]$/.test(full.trim())) continue;
    }
    specifiers.push(match[1]);
  }

  // Dynamic import('spec')
  const dynRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const match of clean.matchAll(dynRe)) {
    specifiers.push(match[1]);
  }

  return specifiers;
}

function isThreeSpecifier(specifier: string): boolean {
  return specifier === 'three' || specifier.startsWith('three/');
}

function resolveRelativeModule(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    base.endsWith('.js') ? `${base.slice(0, -3)}.ts` : '',
    base.endsWith('.mjs') ? `${base.slice(0, -4)}.ts` : '',
    path.join(base, 'index.ts'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function findThreeLeaks(entryFiles: readonly string[]): string[] {
  const leaks: string[] = [];
  const seenLeakKey = new Set<string>();

  for (const entry of entryFiles) {
    const visited = new Set<string>([entry]);
    const queue: Array<{ file: string; chain: string[] }> = [
      { file: entry, chain: [path.relative(REPO_ROOT, entry)] },
    ];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const source = fs.readFileSync(current.file, 'utf8');
      const specifiers = extractImportSpecifiers(source);

      for (const spec of specifiers) {
        if (isThreeSpecifier(spec)) {
          const chainText = `${current.chain.join(' -> ')} -> ${spec}`;
          if (!seenLeakKey.has(chainText)) {
            seenLeakKey.add(chainText);
            leaks.push(chainText);
          }
          continue;
        }
        const resolved = resolveRelativeModule(current.file, spec);
        if (!resolved || visited.has(resolved)) continue;
        visited.add(resolved);
        queue.push({
          file: resolved,
          chain: [...current.chain, path.relative(REPO_ROOT, resolved)],
        });
      }
    }
  }

  return leaks;
}

describe('sim purity (zero Three.js / DOM leaks)', () => {
  it('keeps extracted src/sim/surface/*Data.ts modules and src/surface/surfacePhysics.ts free of three and DOM globals', () => {
    const files = PURE_SURFACE_MODULES.map((rel) => path.join(REPO_ROOT, rel));
    for (const file of files) {
      expect(fs.existsSync(file), `missing ${path.relative(REPO_ROOT, file)}`).toBe(true);
      const code = stripComments(fs.readFileSync(file, 'utf8'));
      const globalMatch = code.match(FORBIDDEN_GLOBALS_RE);
      expect(
        globalMatch,
        `${path.relative(REPO_ROOT, file)} references forbidden global "${globalMatch?.[0] ?? ''}"`
      ).toBeNull();
    }

    const leaks = findThreeLeaks(files);
    expect(leaks, `unexpected three imports:\n${leaks.join('\n')}`).toEqual([]);
  });

  it('has zero transitive imports of three reachable from any file in src/sim/**', () => {
    const simFiles = collectTsFiles(SIM_DIR);
    expect(simFiles.length).toBeGreaterThan(0);

    const leaks = findThreeLeaks(simFiles);
    expect(
      leaks,
      `transitive three imports reachable from src/sim/**:\n${leaks.join('\n')}`
    ).toEqual([]);
  });
});
