// Keep the displayed actions paired with FlightKeys.sample, including the arrow aliases.
const yoke = { down: 'W', up: 'S', downArrow: '↑', upArrow: '↓' } as const;
const arcade = { down: 'S', up: 'W', downArrow: '↓', upArrow: '↑' } as const;

export function pitchKeys(inverted = false) {
  return inverted ? arcade : yoke;
}

// Separation can persist through neutral incidence. Don't command a reverse
// departure as the wing reattaches, or push deeper into a negative-alpha stall.
export function stallAction(alpha: number, inverted = false) {
  if (alpha > 0.1) return inverted ? 'NOSE DOWN [S]' : 'NOSE DOWN [W]';
  if (alpha < -0.1) return inverted ? 'NOSE UP [W]' : 'NOSE UP [S]';
  return 'CENTER STICK';
}

// Adapt the two authored calibration callouts before pagination. Leave compass
// directions and bearings alone. Resolve the key only when the page is shown.
export function instructorTemplate(text: string) {
  return text.replace('yoke back (S)', 'yoke back ({up})').replace('push W to unload', 'push {down} to unload');
}

export function pitchText(template: string, inverted = false) {
  const keys = pitchKeys(inverted);
  return template.replace('{down}', keys.down).replace('{up}', keys.up);
}
