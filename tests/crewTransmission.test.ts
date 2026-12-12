import { describe, expect, it } from 'vitest';
import { chorusGuidance, isTransmission } from '../src/cockpit/formationScope';
import { TRANSMISSIONS } from '../src/campaign/rescue';
import { RadioCaption } from '../src/hud/helmetChannel';
import { ChorusFlight } from '../src/sim/chorus';
import { createFlight } from '../src/sim/flightMastery';

const message = 'Velvet · “That dust column carried both of us.”';

describe('the crew frequency', () => {
  it('finishes a story while the range changes and limits each physical line to 22 characters', () => {
    const flight = createFlight('grand_harmonic');
    const feed = Object.assign(new ChorusFlight('rescue', flight.world), { journey: { message, lastWasCrossing: false } });
    expect(isTransmission(feed, message)).toBe(true);
    expect(isTransmission(feed, 'incoming weather')).toBe(false);
    feed.journey.lastWasCrossing = true;
    expect(isTransmission(feed, message)).toBe(false);
    const radio = new RadioCaption();
    radio.transmit(flight, message, 6);
    const lines: string[] = [];
    for (let i = 0; i < 24; i++) {
      flight.cue = 'Dust ' + (450 - 2 * i) + 'm';
      radio.tune('routine weather', 1);
      const text = radio.transmissionLine(flight);
      if (text !== lines.at(-1)) lines.push(text);
      expect(text.length).toBeLessThanOrEqual(22);
      radio.advance(0.25, flight);
    }
    expect(lines.join(' ')).toBe(message);
    expect(radio.transmitting).toBe(false);
  });

  it('lets explicit requests interrupt and never replays an old sentence after crossing', () => {
    const flight = createFlight('grand_harmonic');
    const radio = new RadioCaption();
    radio.transmit(flight, message, 6);
    radio.tune('next bearing', 3, true, true, flight);
    expect(radio.advance(0, flight)).toBe('next bearing');
    expect(radio.transmissionLine(flight)).toBe('');
    radio.clear();
    radio.transmit(flight, message, 6);
    flight.world = 'velvet_shear';
    expect(radio.transmissionLine(flight)).toBe('');
    expect(radio.transmitting).toBe(false);
  });
});

it.each(['home', 'return'] as const)('preserves the %s quote while giving the panel a short result', end => {
  const f = createFlight('calibration');
  const text = TRANSMISSIONS[end];
  f.chorus = Object.assign(new ChorusFlight(end === 'home' ? 'rescue' : 'reverse', f.world), {
    journey: { message: text, lastWasCrossing: false }, objective: text,
  });
  expect(chorusGuidance(f)).toBe(end === 'home' ? 'CHORUS HOME' : 'BOTH WAYS HOME');
  expect(f.chorus.journey?.message).toBe(text);
});
