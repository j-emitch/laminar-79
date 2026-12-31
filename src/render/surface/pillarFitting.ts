/** The mineral column stays rough below its bolted survey cap. All six faces
 * share the same stamp, including the two sloping facets on either side.
 * Distances in the profile are fractions of the circumdiameter. */
export const PILLAR_PROFILE = /* glsl */ `
vec2 pkPillarProfile(vec3 p) {
  vec2 a = abs(vec2(p.x, p.z));
  float diagonal = a.x + .5 * a.y;
  float along = diagonal > a.y ? a.y - .245 : a.x;
  return vec2(.49 - max(diagonal, a.y), along);
}

float pkPillarLight(vec3 p, float heightM) {
  vec2 profile = pkPillarProfile(p);
  float below = (.5 - p.y) * heightM;
  float lens = 1.0 - smoothstep(.016, .021, abs(profile.x - .067));
  float lip = 1.0 - smoothstep(.026, .042, abs(below - .105));
  float slit = 1.0 - smoothstep(.008, .013, abs(fract(profile.y * 14.0) - .5) / 14.0);
  float grille = slit * (1.0 - smoothstep(.075,.093,abs(below - .32)));
  return max(lens * (1.0 - smoothstep(.19,.2,abs(profile.y))), max(lip, grille * .76));
}
`;

export const PILLAR_FINISH = /* glsl */ `
    vec2 profile = pkPillarProfile(localPos);
    float rim = profile.x;
    float facet = profile.y;
    float under = (.5 - localPos.y) * heightM;
    float wear = clamp(pores * 1.75 + lime * 1.25, -.52, .48);
    float smoothMetal = .46 + .32 * intact + .22 * grain;
    vec3 alloy = vec3(.34,.369,.368) * (1.0 + wear);
    vec3 ochre = mix(vec3(.95,.58,.14), cueTint, .28);
    if (worldNormal.y > .76) {
      // Split castings, recessed fasteners, replaceable anti-slip inserts.
      float frame = 1.0 - smoothstep(.117,.121,rim);
      float groove = 1.0 - smoothstep(.005,.010,abs(rim - .115));
      float stud = length(vec2(abs(facet) - .157, rim - .028));
      float keyway = 1.0 - smoothstep(.005,.009, abs(abs(facet) - .219));
      float washer = 1.0 - smoothstep(.015,.022,stud);
      float bolt = 1.0 - smoothstep(.009,.012,stud);
      float line = abs(fract((localM.y - abs(localM.x) * .55) * 7.1) - .5);
      vec3 insert = mix(graphite, alloy, .24 + .22 * intact + .29 * wear);
      insert *= 1.0 - .52 * scaleFade * (1.0 - smoothstep(.13,.32,line));
      body = mix(insert, alloy, frame);
      body *= 1.0 - max(groove, frame * max(washer,keyway)) * .86 * scaleFade;
      body += bolt * vec3(.52,.54,.55) * scaleFade;
      float tape = 1.0 - smoothstep(.013,.018,abs(rim - .149));
      float notch = smoothstep(.34,.44,fract(facet * 12.0 + rim * 17.0));
      body = mix(body, mix(ochre,graphite,notch), tape * smoothMetal * scaleFade);
      float chevron = abs(localM.y - .61 * abs(localM.x) + .35);
      float forward = (1.0 - smoothstep(.075,.093 + px.y, chevron))
        * (1.0 - smoothstep(.47,.50 + px.x, abs(localM.x)));
      body = mix(body, vec3(.9,.88,.79), forward * smoothMetal * dimMix);
    } else {
      // Refractory cladding over the top 42 cm, bare fractured stone below.
      float edge = 1.0 - smoothstep(.038,.057, abs(under - .205));
      float joint = 1.0 - smoothstep(.014,.022, abs(under - .46));
      float pin = length(vec2(.95 * (abs(facet) - .185), under - .194));
      float band = 1.0 - smoothstep(.43,.46, under);
      vec3 jacket = mix(graphite * (1.0 + wear), alloy, .12 + .5 * edge);
      jacket *= 1.0 - .80 * (1.0 - smoothstep(.018,.027,pin));
      jacket += (1.0 - smoothstep(.009,.014,pin)) * vec3(.58,.60,.56);
      body = mix(body * (.8 + wear * .5), jacket, band);
      body = mix(body, ochre, (1.0 - smoothstep(.035,.05,under)) * smoothMetal);
      body *= 1.0 - .74 * joint;
    }
`;
