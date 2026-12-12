import { clamp, smoothstep } from './math';
import type { AircraftState } from './types';

// Cavitation number σ = (p∞ − pv) / q. Use the atmosphere over the water
// and 20 °C vapour pressure as a reference. Pressures here are all kPa.
export function pressureMargin(p: AircraftState, depth: number, gravity: number) {
  const air = p.flowSample.density * .28705 * (273.15 + (p.aero.tempC ?? 15));
  return clamp(air, 15, 240) + 1.025 * Math.max(0, gravity * depth) - 2.34;
}

// Closing the ventilated cavity exposes more hull. The range models a
// sharp leading edge with a wider wake aft. Drag always opposes slip.
// A powered sheath keeps the hull clear but costs Stardust boost charge.
export function wetDrag(margin: number, speed: number, sheath: number) {
  const sigma = margin / Math.max(1, .5 * 1.025 * speed * speed);
  return 1 + .28 * smoothstep(.22, .58, sigma) * (1 - sheath);
}

// The acoustic head can resolve the weak second track once the minimum
// local pressure on the hull (Cp = −0.8) stays above vapour pressure.
export function quietLimit(margin: number) {
  return Math.sqrt(margin / (.8 * .5 * 1.025));
}
