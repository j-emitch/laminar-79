import { Vector2, Vector3 } from 'three';
import type { ScenicLandmarkDef, TerrainField } from '../sim/terrain';

/** The mirror mounts and their adjacent service tracks share these radii. */
export function heliostatRows(span: number) {
  return [
    { radius: Math.max(24, span * 0.56), count: 14, phase: 0 },
    { radius: Math.max(42, span * 0.96), count: 22, phase: 0.23 },
    { radius: Math.max(62, span * 1.40), count: 28, phase: 0.46 },
  ];
}

export function saltWorks(terrain: TerrainField) {
  const centre = new Vector2();
  const rows = new Vector3();
  const biome = terrain.config.biome;
  let field: ScenicLandmarkDef | undefined;
  if (biome === 'hyperion_trench' || biome === 'orrery_lab') {
    field = terrain.placeLandmarksForBiome().find(lm =>
      lm.kind === 'solar_array' && terrain.saltPlayaMaskAt(lm.pos.x, lm.pos.z) > 0.1);
    if (field) {
      const [inner, middle, outer] = heliostatRows(field.span);
      centre.set(field.pos.x, field.pos.z);
      rows.set(inner.radius, middle.radius, outer.radius);
    }
  }
  return { centre, rows, field };
}

// Continuous bedding in world coordinates across the pillar and its abutment.
// Different dip angles at two scales give the cross-beds truncated ends.
// Returns iron content, pale laminae, eroded bedding joints and dark varnish.
export const SANDSTONE_GLSL = /* glsl */ `
  vec4 sandstoneBeds(vec3 p, float broad, float fractured, float pixelM) {
    vec2 strike = mat2(0.81, -0.5864, 0.5864, 0.81) * p.xz;
    float dip = p.y + dot(strike, vec2(0.108, -0.041)) + (broad - 0.5) * 8.2;
    float sweep = vnoise2(vec2(strike.x * 0.037, strike.y * 0.054 + dip * 0.028));
    float bed = dip + (sweep - 0.5) * 5.4;
    float bedField = fbm2Fast(vec2(strike.y * 0.045 - strike.x * 0.021, bed * 0.076));
    float iron = smoothstep(0.21, 0.80, 0.78 * bedField + 0.22 * sweep);
    float crossDip = bed - dot(strike, vec2(0.19, 0.094)) + 3.1 * bedField;
    float slant = ridgedNoise2(vec2(strike.x * 0.089, crossDip * 0.21));
    float cap = smoothstep(0.44, 0.84, bedField * 0.58 + sweep * 0.42);
    float resolved = 1.0 - smoothstep(0.38, 2.8, pixelM);
    float laminae = cap * (0.32 + 0.68 * mix(0.58, slant, resolved));
    // The recessed, softer lens is discontinuous across the face.
    float joint = 1.0 - smoothstep(0.005, 0.039, abs(bedField - 0.415));
    joint *= smoothstep(0.34, 0.81, fractured) * resolved;
    // Fine runnels emerge where the stone has fractured. Vary the
    // direction and the cutoff enough to keep long shelves unstriped.
    float streak = ridgedNoise2(vec2(dot(strike, vec2(0.061, -0.098)) +
      0.81 * sweep + 0.36 * bedField + 0.58 * fractured, p.y * 0.039));
    float varnish = smoothstep(0.55, 0.93, streak * 0.70 + fractured * 0.30)
      * (1.0 - 0.68 * cap);
    return vec4(iron, laminae, joint, varnish);
  }
`;

// The existing periodic texture stores two independent Voronoi distances
// and smooth, seeded noise. Here both projections are fixed to the ground.
// Explicit gradients filter them through the mip chain at grazing angles.
export const SALT_PAN_GLSL = /* glsl */ `
  uniform vec2 uSaltCentre;
  uniform vec3 uSaltRows;

  float serviceWear(vec2 p, float pixelM, float drift, float grit) {
    if (uSaltRows.z <= 0.0 || pixelM > 6.0) return 0.0;
    float r = length(p - uSaltCentre);
    if (r > uSaltRows.z + 10.0) return 0.0;
    // Passing outside the 8 m wide mirror leaves room to service the tilt
    // mechanism. Tyres crush the crust. Fresh salt covers portions again.
    vec3 d = abs(uSaltRows + (5.5 + drift * 1.26 - r));
    float lane = min(d.x, min(d.y, d.z));
    float aa = min(pixelM * 0.39, 0.9);
    float tread = (1.0 - smoothstep(0.095, 0.245 + aa, abs(lane - 0.76))) / (1.0 + aa * 3.9);
    float bed = 1.0 - smoothstep(0.74, 2.08 + aa, lane);
    float exposed = smoothstep(0.28, 0.63, grit) * (1.0 - smoothstep(1.25, 6.0, pixelM));
    return (0.35 * bed + 0.65 * tread) * exposed;
  }

  void saltSurface(vec2 p, vec2 dx, vec2 dy, float pixelM, float broad, float medium,
    float fine, float grain, float mask, inout vec3 albedo, inout float roughness,
    inout float specStrength, out vec2 glaze, out float relief) {
    // Long, shallow evaporation basins follow the local wind. Each has
    // a compacted clay base, a bleached rim and sometimes a film of brine.
    const mat2 wind = mat2(0.882, -0.471, 0.471, 0.882);
    const vec2 scale = vec2(0.0036, 0.0062);
    float detail = 1.0 - smoothstep(1.5, 8.0, pixelM);
    float silt = mix(0.5, fine, detail);
    vec2 uv = wind * p * scale + vec2(broad * 0.22, medium * 0.051);
    vec4 pan = textureGrad(uCausticsTex, uv, wind * dx * scale, wind * dy * scale);
    float depth = 0.485 + (pan.a - 0.49) * 0.75 + (pan.r - 0.30) * 0.14
      + (medium - 0.47) * 0.29 + (silt - 0.5) * 0.14 + (grain - 0.5) * 0.045;
    float brine = smoothstep(0.528, 0.615, depth) * smoothstep(0.29, 0.95, mask);
    float crust = 1.0 - smoothstep(0.008, 0.047, abs(depth - 0.52));
    float evaporite = smoothstep(0.24, 0.63, medium * 0.44 + pan.g * 0.23 + silt * 0.33);
    vec3 salt = mix(vec3(0.405, 0.324, 0.245), vec3(0.815, 0.802, 0.733), evaporite);
    salt = mix(salt, vec3(0.244, 0.313, 0.348), brine);
    salt = mix(salt, vec3(0.92, 0.878, 0.786), crust * (0.35 + 0.36 * pan.b));

    // Individual pressure polygons are about 2.3 m across. Their white
    // lips flank a narrow dark break, and small branches crumble away.
    const vec3 saltRidgeMax = vec3(0.94, 0.93, 0.90);
    float close = 1.0 - smoothstep(0.22, 1.14, pixelM);
    float rim = 0.0;
    float seam = 0.0;
    float chips = 0.0;
    if (close > 0.001) {
      const mat2 grid = mat2(0.045, 0.029, -0.029, 0.045);
      vec2 warp = vec2(medium, pan.a) * 0.21 + vec2(silt, pan.b) * 0.043
        + vec2(grain, 1.0 - grain) * 0.012;
      vec4 plate = textureGrad(uCausticsTex, grid * p + warp, grid * dx, grid * dy);
      // A mip of distances misses very thin seams. Blend to the filtered
      // halo in B before that happens, so distant lips retain their area.
      float resolved = 1.0 - smoothstep(0.075, 0.46, pixelM);
      float width = 0.071 + 0.103 * plate.a + 0.078 * plate.g;
      float rimMask = mix(0.51 * max(plate.b - 0.23, 0.0), 1.0 - smoothstep(0.016, width, plate.r), resolved);
      seam = (1.0 - smoothstep(0.013, 0.048, plate.r)) * resolved;
      chips = (1.0 - smoothstep(0.025, 0.13, plate.g)) * smoothstep(0.36, 0.70, plate.a) * resolved;
      rim = rimMask * close * (0.76 + 0.24 * grain);
      salt *= 1.0 + close * (0.38 * (plate.a - 0.48) + 0.18 * (grain - 0.5));
      salt = mix(salt, saltRidgeMax, rim * 0.84);
      salt *= 1.0 - 0.39 * seam - 0.21 * chips;
    }
    float wear = serviceWear(p, pixelM, medium - 0.47, pan.a * 0.57 + silt * 0.43);
    salt = mix(salt, vec3(0.28, 0.194, 0.145), wear * 0.61);
    brine *= (1.0 - rim * 0.90) * (1.0 - wear * 0.76);
    glaze = vec2(brine, rim);
    relief = mask * (0.028 * rim - 0.011 * seam - 0.007 * chips
      + 0.023 * crust + 0.046 * pan.b - 0.018 * wear);
    // Keep even the bright grains below the diffuse ceiling. Reflected
    // sunlight and brine glints are added separately during lighting.
    albedo = mix(albedo, min(salt, saltRidgeMax), mask);
    roughness = mix(roughness, mix(0.64, 0.19, brine) + 0.09 * rim, mask);
    specStrength = mix(specStrength, mix(0.17, 0.73, brine), mask);
  }
`;
