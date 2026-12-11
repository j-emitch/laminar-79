import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('portable Vite build', () => {
  let root: string;
  const write = (path: string, content: string) => writeFileSync(join(root, path), content);
  const bundle = () => spawnSync(process.execPath, [resolve('scripts/build-portable.ts')], {
    cwd: root, encoding: 'utf8',
  });
  const output = () => join(root, 'dist/Laminar-79.html');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'portable-'));
    mkdirSync(join(root, 'dist/assets'), { recursive: true });
    mkdirSync(join(root, 'node_modules/three'), { recursive: true });
    write('LICENSE', 'Game copyright');
    write('node_modules/three/LICENSE', 'Three.js copyright');
    write('dist/index.html', '<head><script type="module" crossorigin src="/assets/index-a.js"></script>' +
      '<link rel="stylesheet" crossorigin href="/assets/index-b.css"></head><body>Hangar</body>');
    write('dist/assets/index-b.css', 'body { color: gold }');
    write('dist/assets/index-a.js', 'const label = "Pilot $& </script>";');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function packaged() {
    const result = bundle();
    expect(result.status, result.stderr).toBe(0);
    const html = readFileSync(output(), 'utf8');
    expect(html).not.toMatch(/\/assets\/| src=| href=/);
    const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
    if (!script) throw new Error('No inline game module');
    return { html, script };
  }

  it('preserves both licenses, styles and literal script content in the playable file', () => {
    const { html, script } = packaged();
    expect(html).toContain('Game copyright');
    expect(html).toContain('Three.js copyright');
    expect(html).toContain('body { color: gold }');
    expect(html).toContain('<body>Hangar</body>');
    expect(runInNewContext(script + '\nlabel')).toBe('Pilot $& </script>');
  });

  it('reuses one classic worker URL on file origins that reject blob modules', async () => {
    const worker = 'self.postMessage("Écho $& </script>");';
    write('dist/assets/region.worker-c.js', worker);
    write('dist/assets/index-a.js', 'function prepare(){return new Worker(' +
      'new URL("/assets/region.worker-c.js",import.meta.url),{type:"module"})}');
    const { script } = packaged();
    class FileWorker {
      constructor(public url: string, options?: WorkerOptions) {
        if (options?.type === 'module') throw new Error('Module worker blocked on file origin');
      }
    }
    const [first, second]: string[] = runInNewContext(
      script + '\n[prepare().url,prepare().url]',
      { URL, Blob, Worker: FileWorker },
    );
    try {
      expect(first).toMatch(/^blob:/);
      expect(second).toBe(first);
      expect(await (await fetch(first)).text()).toBe(worker);
    } finally {
      URL.revokeObjectURL(first);
    }
  });

  it.each([
    ['dist/assets/extra.js', 'export const extra = true'],
    ['dist/assets/index-a.js', 'import("./extra.js")'],
    ['dist/assets/index-b.css', 'body { background: url(https://example.invalid/art.png) }'],
    ['dist/index.html', '<script type="module" src="https://example.invalid/app.js"></script>'],
  ])('rejects an unsupported asset in %s before writing', (path, content) => {
    write(path, content);
    const result = bundle();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/unsupported/i);
    expect(existsSync(output())).toBe(false);
  });
});
