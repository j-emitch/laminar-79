import type { FlightState } from '../sim/flightMastery';
import type { DirectiveSnapshot } from './directiveDirector';

// Never resume half a bearing or a stale call after another instruction takes priority.
export class RadioCaption {
  private pages: string[] = [];
  private panelText = '';
  private panelLines: string[] = [];
  private elapsed = 0;
  private seconds = 1;
  private world?: FlightState['world'];
  private medium?: FlightState['medium'];
  private destination?: FlightState['destination'];
  private targetWorld?: FlightState['targetWorld'];
  private cue?: string;
  private passage: 'local' | 'transit' | 'crossing' = 'local';
  private fresh = false;
  private story?: Readonly<FlightState>;
  private lines: string[] = [];
  squelch = false;
  requested = false;

  get transmitting() { return !!this.story; }

  // A stamped event stays true through a changing range or course. Let it
  // finish a sentence, without extending the life of any tactical vector.
  transmit(source: Readonly<FlightState>, text: string, duration: number) {
    if (this.requested) return;
    this.clear();
    this.tune(text, duration, true, false, source);
    this.story = source;
    this.lines = [];
    for (const word of text.trim().split(/\s+/)) {
      const i = this.lines.length - 1;
      if (i < 0 || this.lines[i].length + word.length >= 22) this.lines.push(word);
      else this.lines[i] += ' ' + word;
    }
    this.seconds = Math.max(this.seconds, 1.65 * this.lines.length);
  }

  transmissionLine(flight?: Readonly<FlightState>): string {
    if (!this.story || !this.advance(0, flight)) return '';
    return this.lines[Math.floor(this.elapsed * this.lines.length / this.seconds)] ?? '';
  }

  tune(text: string, duration: number, squelch = true, requested = false, source?: Readonly<FlightState>) {
    if ((this.requested || this.story) && !requested) return;
    this.clear();
    this.fresh = true;
    this.requested = requested;
    this.squelch = squelch;
    for (const word of text.trim().replace(/^\[VHF[^\]]*\]\s*/, '').split(/\s+/)) {
      if (!word) continue;
      const index = this.pages.length - 1;
      if (index < 0 || this.pages[index].length + word.length >= 76) this.pages.push(word);
      else this.pages[index] += ' ' + word;
    }
    this.seconds = Math.max(1.6, duration / Math.max(1, this.pages.length));
    // R can arrive before this frame's simulation steps. Snapshot its origin
    // now, so the first display cannot inherit a report from a different cue.
    if (source) this.advance(0, source);
  }

  // The physical display paints before the helmet. Peek at the same
  // requested page without ticking its clock twice or resuming stale data.
  cockpitReport(flight?: Readonly<FlightState>): readonly string[] | undefined {
    if (!this.requested) return;
    const text = this.advance(0, flight);
    if (!text) return;
    if (text !== this.panelText) {
      this.panelText = text;
      // A caption page holds at most 76 characters. Four short rows fit
      // between the live loads and the reserve scale at cockpit distance.
      this.panelLines = [];
      let rest = text;
      while (rest.length > 26 && this.panelLines.length < 3) {
        const space = rest.lastIndexOf(' ', 26);
        const end = space > 0 ? space : 26;
        this.panelLines.push(rest.slice(0, end));
        rest = rest.slice(end).trimStart();
      }
      this.panelLines.push(rest);
    }
    return this.panelLines;
  }

  clear() {
    this.story = undefined;
    this.pages.length = 0;
    this.elapsed = 0;
    this.requested = false;
    this.fresh = false;
  }

  advance(dt: number, flight?: Readonly<FlightState>) {
    // The contract mutates in place. Remember values, never the FlightState reference.
    const transit = flight?.transit ?? 0;
    const passage = transit >= 0.99 ? 'crossing' : transit > 0 ? 'transit' : 'local';
    // Physics can queue a new arrival or bearing before this frame's first HUD update.
    // Bind that caption to the new context, then invalidate on subsequent changes.
    const changed = this.story ? this.story !== flight : passage !== this.passage ||
      flight?.medium !== this.medium || flight?.destination !== this.destination ||
      flight?.targetWorld !== this.targetWorld || flight?.cue !== this.cue;
    if (this.pages.length && !this.fresh && (changed || flight?.world !== this.world)) {
      this.clear();
    }
    this.fresh = false;
    this.passage = passage;
    this.world = flight?.world;
    this.medium = flight?.medium;
    this.destination = flight?.destination;
    this.targetWorld = flight?.targetWorld;
    this.cue = flight?.cue;
    if (!this.pages.length) return '';
    this.elapsed += dt;
    const page = Math.floor(this.elapsed / this.seconds);
    const value = this.pages[page];
    if (!value) this.clear();
    return value ?? '';
  }
}

export function helmetChannel(
  snapshot: DirectiveSnapshot, hazard: string, guidance: string, caption: string, pure: boolean, requested = false, timed = false,
) {
  const dir = snapshot.directive;
  if (pure) return 'off';
  if (hazard) return 'hazard';
  const hero = dir.visible && dir.stage === 'hero' && !dir.suppressedByHazard;
  if (hero && dir.category === 'EMERGENCY RECOVERY') return 'directive';
  if (timed && guidance) return 'guidance';
  // An explicit vector request replaces routine guidance until its last page.
  if (requested && caption) return 'radio';
  if (guidance) return 'guidance';
  if (hero) return 'directive';
  if (caption) return 'radio';
  if (snapshot.insight.visible) return 'insight';
  if (dir.visible && !dir.suppressedByHazard) return 'directive';
  return 'ambient';
}
