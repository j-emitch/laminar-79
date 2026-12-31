/** A low return strip along the lip and paired, recessed charge indicators
 * on the pressure plate. The light grows as the plate takes weight. */
export const SPRING_LENS = /* glsl */ `
float pkSpringLight(vec3 p, vec3 n, float heightM) {
  if (n.y < .72) {
    float under = (.5 - p.y) * heightM;
    return 1.0 - smoothstep(.029,.047,abs(under - .095));
  }
  if (p.y < .49) return 0.;
  vec2 rim = vPkPanel.zw - abs(vPkPanel.xy);
  float bands = 1.0 - smoothstep(.039,.054,abs(rim.x - .262));
  float load = smoothstep(.006,.112,vPkTravelM);
  float cell = fract((vPkPanel.y + vPkPanel.w) * 2.85);
  float gaps = smoothstep(.04,.095,cell) * (1.0 - smoothstep(.89,.965,cell));
  return bands * gaps * smoothstep(.24,.3,rim.y) * (.40 + .60 * load);
}
`;

// Recessed tread, joint gaskets, ferrules and locator arrows. Metal and
// rubber share the same scuff texture as the rest of the course.
export const SPRING_SURFACE = /* glsl */ `
      float worn = clamp(.95 + pores * 2.65 + lime * 1.9, .39, 1.53);
      float inner = min(edgeM.x - .371, edgeM.y - .171);
      vec2 radius = max(vec2(0.), vec2(.56,.36) - edgeM);
      float cushion = 1.0 - smoothstep(.18, .20 + px.x, length(radius));
      vec3 rubber = mix(graphite, cueTint * .38, .26) * worn;
      vec3 casting = mix(vec3(.32,.37,.38),cueTint,.16) * worn;
      float tread = abs(fract((localM.y - abs(localM.x) * .53) * 9.65) - .5);
      float tooth = 1.0 - smoothstep(.13,.37,tread);
      float centreSplit = 1.0 - smoothstep(.007,.024 + px.x,abs(localM.x));
      float joint = (1.0 - smoothstep(.009,.033,abs(inner + .035))) * scaleFade;
      rubber *= 1.0 - max(centreSplit * .69, tooth * .31) * scaleFade;
      float fluke = localM.y - abs(localM.x) * .59;
      float arrow = min(abs(fluke + .13), abs(fluke + .56));
      float width = min(.95, vPkPanel.z - .68);
      float ink = (1.0 - smoothstep(.102,.123 + px.y,arrow))
        * (1.0 - smoothstep(width-.04,width + px.x,abs(localM.x)));
      rubber = mix(rubber, mix(enamel, vec3(.85,.87,.77), .46), ink * dimMix * (.65 + .35 * intact));
      float rail = 1.0 - smoothstep(.065,.091,abs(edgeM.x - .262));
      float bevel = min(edgeM.x, edgeM.y);
      float screw = length(vec2(fract(localM.x * 1.46) - .5, edgeM.y * 1.46 - .123));
      float washer = (1.0 - smoothstep(.04,.058,screw)) * scaleFade;
      float head = (1.0 - smoothstep(.022,.033,screw)) * scaleFade;
      float teeth = smoothstep(.39,.55,fract((localM.y + abs(localM.x)) * 4.1)) * scaleFade;
      casting = mix(casting, mix(enamel,graphite,teeth), (1.0 - smoothstep(.114,.14,edgeM.x))*dimMix);
      casting *= 1.0 - .82 * max(max(joint,rail),max(washer,1.0 - smoothstep(.0,.038,bevel)));
      casting += head * vec3(.53,.55,.56);
      body = localPos.y > .485 ? mix(casting, rubber, cushion) : graphite * worn;
`;
