import type { DirectiveSnapshot } from './directiveDirector';

// Never resume half a bearing or a stale call after another instruction takes priority.
export class RadioCaption {
  private pages: string[] = [];
  private elapsed = 0;
  private seconds = 0;
  squelch = false;

  tune(text: string, duration: number, squelch = true) {
    this.clear();
    this.squelch = squelch;
    for (const word of text.trim().replace(/^\[VHF[^\]]*\]\s*/, '').split(/\s+/)) {
      if (!word) continue;
      const index = this.pages.length - 1;
      if (index < 0 || this.pages[index].length + word.length >= 76) this.pages.push(word);
      else this.pages[index] += ' ' + word;
    }
    this.seconds = Math.max(1.6, duration / Math.max(1, this.pages.length));
  }

  clear() {
    this.pages.length = 0;
    this.elapsed = 0;
  }

  advance(dt: number) {
    this.elapsed += dt;
    const page = Math.floor(this.elapsed / this.seconds);
    return this.pages[page] ?? '';
  }
}

export function helmetChannel(
  snapshot: DirectiveSnapshot, hazard: string, guidance: string, caption: string, pure: boolean,
) {
  const dir = snapshot.directive;
  if (pure) return 'off';
  if (hazard) return 'hazard';
  const hero = dir.visible && dir.stage === 'hero' && !dir.suppressedByHazard;
  if (hero && dir.category === 'EMERGENCY RECOVERY') return 'directive';
  if (guidance) return 'guidance';
  if (hero) return 'directive';
  if (caption) return 'radio';
  if (snapshot.insight.visible) return 'insight';
  if (dir.visible && !dir.suppressedByHazard) return 'directive';
  return 'ambient';
}
