import * as THREE from 'three';
import { waterMedium, WATER_TRANSMISSION_GLSL } from './depthTransmission';
import { getSharedCausticsTexture } from './causticsShader';
import { TIDE, VENT, VULCAN_MOAT_VENT } from '../sim/depths';
import type { TerrainField } from '../sim/terrain';

/** Shared water-column optics, in world metres. Reuse the region's actual terrain vertices. */
export function depthOptics(terrain: TerrainField, sun: THREE.Vector3) {
  const biome = terrain.config.biome;
  const medium = waterMedium(biome);
  const isVolcanic = !!medium.volcanic;
  const uniforms = {
    t: { value: 0 },
    surface: { value: terrain.waterHeightAt(0, 0) },
    sun: { value: sun },
    haze: { value: medium.haze },
    vent: { value: new THREE.Vector2(isVolcanic ? VULCAN_MOAT_VENT.x : VENT.x, isVolcanic ? VULCAN_MOAT_VENT.z : VENT.z) },
    ocean: { value: biome === 'saturnia_spires' || isVolcanic ? 1 : 0 },
    volcanic: { value: medium.volcanic },
    polar: { value: medium.polar },
    tide: { value: new THREE.Vector2(TIDE.radiansPerSecond, TIDE.radiansPerMetre) },
    drift: { value: new THREE.Vector3() }, // Shared with buildSuspension in depthScenery.ts.
    uCausticsTex: { value: getSharedCausticsTexture() },
  };
  const common = /* glsl */ `
    uniform float t, surface, volcanic, polar;
    uniform vec3 haze;
    varying vec3 wp;
    ${WATER_TRANSMISSION_GLSL}
    vec3 scatter(vec3 light, float distanceM) {
      return waterPath(light, distanceM, max(0., surface - cameraPosition.y), haze, volcanic, polar);
    }
    float wave(vec2 p) {
      return sin(p.x + t) + cos(1.31*p.y - t*.81) + sin(.7*p.x + .62*p.y + t*.47);
    }
  `;
  const causticsCommon = /* glsl */ `
    uniform sampler2D uCausticsTex;
    float caustic(vec2 p) {
      vec2 uv1 = p * 0.088 + vec2(t * 0.022, t * 0.011);
      vec2 ripple = vec2(sin(uv1.y * 6.2831853 + t * 0.55), cos(uv1.x * 6.2831853 - t * 0.45)) * 0.016;
      vec4 tap1 = texture2D(uCausticsTex, uv1 + ripple);
      vec2 uv2 = p * 0.142 - vec2(t * 0.018, -t * 0.016) + vec2(0.37, 0.61);
      vec2 warp = vec2(tap1.a - 0.5) * vec2(0.075, -0.055);
      vec4 tap2 = texture2D(uCausticsTex, uv2 + warp);
      float ridgeCoarse = exp(-min(tap1.r, tap2.r) * 7.4);
      float ridgeFine = exp(-min(tap1.g, tap2.g) * 8.6);
      float knot = exp(-(tap1.r + tap2.r) * 5.2);
      float halo = 0.5 * (tap1.b + tap2.b);
      float modN = 0.82 + 0.36 * (0.5 * (tap1.a + tap2.a));
      return clamp((ridgeCoarse * 0.56 + ridgeFine * 0.34 + knot * 0.36 + halo * 0.18) * modN, 0.0, 1.45);
    }
  `;
  const vertexShader = /* glsl */ `
    varying vec3 wp;
    void main(){
      wp = (modelMatrix * vec4(position,1.)).xyz;
      gl_Position = projectionMatrix * viewMatrix * vec4(wp,1.);
    }
  `;
  const floor = new THREE.ShaderMaterial({
    uniforms: { ...uniforms }, vertexShader,
    fragmentShader: common + causticsCommon + /* glsl */ `
      uniform float ocean;
      uniform vec2 vent;
      uniform vec3 sun;
      #ifdef BED_SCAN
        uniform sampler2D uSoilColor, uSoilNormal;
        uniform vec3 uSoilParams, uSoilBalance;
        uniform vec4 uSoilResponse;
      #endif
      #ifdef REEF_SHELF
        uniform sampler2D uReefShelf;
        uniform vec3 uShelfUV;
      #endif
      void main() {
        vec2 p = wp.xz;
        float d = length(wp-cameraPosition);
        vec3 normal = normalize(cross(dFdx(wp), dFdy(wp)));
        float wall = 1. - smoothstep(.06, .72, normal.y);
        vec2 rock = vec2(p.x + p.y*.63, wp.y + .45*sin(p.x*.8) + .6*cos(p.y*.4));
        vec2 bed = mix(p, rock, wall);

        // The static channels are tied to the floor. Only the projected
        // caustics drift, so the sediment does not swim with the light.
        vec4 shelf = texture2D(uCausticsTex, bed * .016);
        vec2 gravelUV = mat2(.31, -.18, .18, .31) * bed + shelf.ag * .34;
        vec4 grit = texture2D(uCausticsTex, gravelUV);
        float gravel = smoothstep(.44, .68, shelf.a + (grit.a - .5) * .32);
        float chip = smoothstep(.22, .68, grit.r + grit.g * .35);
        float phase = dot(p, vec2(2.3, 8.1)) + 7.8*shelf.a + 1.7*sin(dot(p,vec2(.9,.37)));
        float footprint = fwidth(phase);
        float ripple = sin(phase) * (1. - smoothstep(1.0, 3.2, footprint));
        float lip = sin(2.*phase + .65) * (1. - smoothstep(.5, 1.6, footprint));
        float sediment = (.75 + .42*shelf.a + .18*ripple + .07*lip) * (.86 + .27*grit.a);
        vec3 sandTint = mix(vec3(.26,.51,.43), vec3(.19,.10,.06), volcanic);
        sandTint = mix(sandTint, vec3(.18,.39,.52), polar);
        vec3 stoneTint = mix(vec3(.07,.20,.22), vec3(.054,.043,.059), volcanic);
        stoneTint = mix(stoneTint, vec3(.08,.17,.26), polar);
        vec3 chips = stoneTint*(.58+.94*grit.a) + sandTint*(chip*.72);
        vec3 light = mix(sandTint*sediment, chips, gravel);
        #ifdef BED_SCAN
          // Borrow the dry shore's scan so the same grains and rock chips
          // continue through the waterline. Suppress relief in deep haze.
          vec2 grainUV = bed * uSoilParams.x + .17*shelf.ab;
          vec3 texel = texture2D(uSoilColor, grainUV).rgb - uSoilBalance;
          vec2 micro = texture2D(uSoilNormal, grainUV).xy - uSoilResponse.zw;
          float detail = uSoilParams.z * (1.-wall) * (1.-smoothstep(19.,79.,d));
          normal = normalize(normal + detail*vec3(micro.x,0.,micro.y)*.87);
          light *= clamp(1. + detail*texel*1.82, .5, 1.6);
        #endif
        #ifdef REEF_SHELF
          vec2 patchUV = (wp.xz-uShelfUV.xy + .71*(shelf.ag-.5) + .24*(grit.ag-.5))*uShelfUV.z;
          vec2 floorMask = texture2D(uReefShelf,patchUV).rg;
          floorMask *= 1.-smoothstep(38.,50.,distance(cameraPosition.xz,wp.xz));
          // Broken shell beds under colonies, with a softer penumbra
          // extending down-sun into the surrounding ripples.
          float shell = smoothstep(.19,.88, floorMask.g + .68*(grit.a-.5) + .65*(shelf.r-.36));
          light = mix(light, chips*(.67+.39*chip), .57*shell);
          light *= 1.-.62*floorMask.r;
        #endif
        light *= .76 + .32*max(0.,dot(normal,sun));

        // Vertical strata run along the cliff face instead of stretching
        // the horizontal ridges up a stack.
        if (wall > 0.) {
          float strata = sin(rock.y*2.1 + sin(rock.x*1.3) + 1.6*sin(rock.y*.59+rock.x*.27)
            + .36*sin(rock.y*9.) + .46*sin(rock.x*4.8-rock.y*.8));
          float fleck = grit.a*2. - 1.;
          float ridge = smoothstep(.55, 1., strata + fleck*.28);
          vec3 basaltTone = mix(vec3(.23,.21,.38), vec3(.11,.08,.09), volcanic);
          basaltTone = mix(basaltTone, vec3(.18,.34,.48), polar);
          vec3 basalt = mix(haze*.36, basaltTone, .5+.31*strata+.19*fleck);
          basalt *= .7+.5*abs(dot(normal,normalize(vec3(.8,.4,.3))));
          vec3 ridgeGlow = mix(vec3(.18,.38,.49), vec3(.85,.30,.06), volcanic);
          ridgeGlow = mix(ridgeGlow, vec3(.32,.68,.84), polar);
          basalt += ridgeGlow*ridge*(.5+.5*fleck)*(.55+.45*sin(rock.x+rock.y));
          light = mix(light, basalt, wall);
        }

        // Keep the two extra caustic taps local to the active biome.
        float relief = wave(bed*.53 + .03*t) * .09;
        float caustMix = caustic(bed*.82 + relief);
        float thermalPool = 0., icePool = 0.;
        if (volcanic > .1) {
          thermalPool = caustic(bed*1.42 - vec2(t*.09, t*.14) + relief*1.3);
          caustMix = max(caustMix, thermalPool*1.15);
        } else if (polar > .1) {
          icePool = caustic(bed*1.18 + vec2(sin(t*.12)*.22, cos(t*.10)*.18));
          caustMix = caustMix*.65 + icePool*.88;
        }
        light *= (.67 + 1.36*caustMix) * exp(-max(0.,surface-wp.y)*.019);
        float r = length(p - vent);
        light += ocean * mix(vec3(2.7,1.15,.16), vec3(3.8,1.12,.20), volcanic) * exp(-r*(.17 - volcanic*.068)) * (.72+caustMix);
        // Volcanic underwater thermal caustics & rising warm amber vent haze wrapping nearby caldera floor
        if (volcanic > 0.1) {
          float ventHaze = exp(-r * 0.018) * (0.52 + 0.48 * sin(wp.y * 0.35 - t * 1.25 + r * 0.14));
          vec3 emberCaust = mix(vec3(1.15, 0.24, 0.04), vec3(1.65, 0.72, 0.14), smoothstep(0.62, 0.96, thermalPool));
          light += emberCaust * smoothstep(0.58, 0.96, thermalPool) * (0.38 + 0.46 * exp(-r * 0.032));
          light += vec3(0.95, 0.36, 0.08) * ventHaze * 0.32 * smoothstep(0.0, 26.0, d);
        }
        // Polar glacial electric-cyan seafloor caustic shimmer
        if (polar > 0.1) {
          light += vec3(0.14, 0.72, 0.92) * smoothstep(0.58, 0.95, icePool) * 0.36;
        }
        gl_FragColor = vec4(scatter(light, d),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  // Distant rays intersect the horizon sphere. Near rays see Snell's window
  // through the same displaced water triangles that the keel hits.
  const ceiling = new THREE.ShaderMaterial({
    uniforms, vertexShader, side: THREE.BackSide,
    fragmentShader: common + causticsCommon + /* glsl */ `
      uniform vec2 vent;
      uniform vec3 sun;
      void main() {
        vec3 ray = normalize(wp-cameraPosition);
        #ifdef LIVE_SWELL
        float path = length(wp-cameraPosition);
        vec2 p = wp.xz;
        vec3 face = normalize(cross(dFdx(wp), dFdy(wp)));
        vec3 n = normalize(face + vec3(wave(p*.64)*.034,0.,wave(p.yx*.81)*.04));
        #else
        float depth = max(.12, surface-cameraPosition.y);
        float path = min(180., depth/max(.001,ray.y));
        vec2 p = (cameraPosition + ray*path).xz;
        vec3 n = normalize(vec3(wave(p*.64)*.053,-1.,wave(p.yx*.81)*.062));
        #endif
        vec3 sky = refract(ray, n, 1.333);
        float sheen = caustic(p*.62);
        vec3 tirLight = haze * (mix(1.15, 0.72, polar) + max(ray.y, 0.0) * 0.45 + sheen * 0.78);
        if (polar > 0.1) {
          // Deep dark-sapphire total-internal-reflection under-ice crystalline rim & faint fracture sheen
          float iceFacet = caustic(p * 0.28 + vec2(0.0, 1.4));
          tirLight += vec3(0.04, 0.24, 0.52) * (0.20 + 0.45 * iceFacet) * (1.0 - smoothstep(-0.35, 0.12, ray.y)) * 0.42 * polar;
        }
        float tirValid = smoothstep(0.0001, 0.01, dot(sky, sky));
        float tirEdge = smoothstep(-0.04, 0.18, sky.y) * tirValid;
        float tirFresnel = 0.02 + 0.98 * pow(clamp(1.0 - max(sky.y, 0.0), 0.0, 1.0), 5.0);
        float snellTrans = tirEdge * (1.0 - tirFresnel * 0.85);
        vec3 skyLight = tirLight;
        if (snellTrans > 0.001) {
          vec3 windowTint = mix(vec3(.39, .97, 1.08), vec3(1.25, .48, .18), volcanic);
          windowTint = mix(windowTint, vec3(.22, .78, 1.05), polar);
          skyLight += windowTint * (.45 + max(sky.y, 0.0));
          vec3 sunTint = mix(vec3(3.3, 3.1, 2.3), vec3(3.4, 1.4, .5), volcanic);
          skyLight += sunTint * pow(max(0., dot(sky, sun)), 38.);
          // Crisp emerald-violet aurora ribbons streaming through glacial Snell's window
          if (polar > 0.1) {
            float aurA = 0.5 + 0.5 * sin(sky.x * 8.0 + t * 0.95 + sin(sky.z * 5.2 - t * 0.45));
            float aurB = 0.5 + 0.5 * cos(sky.z * 11.0 - t * 0.72 + sky.x * 3.5);
            float curtain = pow(aurA * 0.65 + aurB * 0.35, 1.8);
            skyLight += mix(vec3(0.08, 0.98, 0.68), vec3(0.48, 0.24, 1.0), aurB) * (0.28 + 0.72 * curtain) * smoothstep(0.0, 0.42, sky.y) * 0.62 * polar;
          }
        }
        vec3 light = mix(tirLight, skyLight, snellTrans);
        float shaft = pow(.5+.5*sin(ray.x*35. + wave(ray.xz*8.)*.42 + ray.y*5.),6.);
        vec3 shaftCol = mix(haze, vec3(1.15, 0.48, 0.14), volcanic * 0.65);
        shaftCol = mix(shaftCol, mix(vec3(0.14, 0.88, 1.0), vec3(0.42, 0.28, 0.98), 0.5 + 0.5 * sin(ray.x * 6.0 + t * 0.45)), polar * 0.85);
        float coneGate = smoothstep(0.05, 0.35, ray.y) * snellTrans;
        float polarShaft = polar * pow(0.5 + 0.5 * sin(ray.x * 16.0 - ray.z * 12.0 + t * 0.4), 5.0) * smoothstep(0.05, 0.35, ray.y) * snellTrans;
        vec3 shaftAbs = waterAbsorption(volcanic, polar);
        vec3 shaftFade = exp(-shaftAbs * path);
        vec3 col = scatter(light, path) + shaftCol * (shaft * 0.36 + polarShaft * 0.48) * coneGate * shaftFade;
        // Rising warm amber thermal vent haze veil looking across the obsidian caldera water column
        if (volcanic > 0.1) {
          vec2 toVent = vent - cameraPosition.xz;
          float vDist = length(toVent);
          vec2 vDir = toVent / max(vDist, 0.001);
          float ventAlign = pow(max(0.0, dot(normalize(ray.xz + vec2(0.0001)), vDir)), 6.0);
          float riseHaze = ventAlign * exp(-vDist * 0.0085) * (0.45 + 0.55 * smoothstep(-0.3, 0.45, ray.y));
          col += vec3(1.05, 0.38, 0.08) * riseHaze * 0.42;
        }
        gl_FragColor = vec4(col,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const vegetation = new THREE.ShaderMaterial({
    uniforms, side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float t;
      uniform vec2 tide;
      attribute vec4 flow;
      varying vec3 wp, tint;
      varying vec2 leaf;
      void main() {
        // Roll the existing four-sided taper into a gently twisted
        // ribbon. Preserve the embedded root and the flexible tip.
        float tip = uv.y;
        float turn = tip*2.65 + instanceMatrix[3].x*.47;
        float c = cos(turn), s = sin(turn);
        float flare = smoothstep(.02,.32,tip) * (1.-smoothstep(.78,1.,tip));
        vec2 blade = position.xz * vec2(.72 + 2.85*flare, .74 - .26*flare);
        vec3 local = position;
        local.xz = mat2(c, s, -s, c) * blade;
        wp = (instanceMatrix*vec4(local,1.)).xyz;
        leaf = vec2(sin(uv.x*6.2831853), tip);
        float phase = dot(tide, vec2(t, instanceMatrix[3].z));
        vec2 surge = flow.xy + flow.zw * sin(phase);
        vec2 wave = vec2(sin(wp.z*.52+t+tip*2.4), cos(wp.x*.34+t*0.88+tip*1.9));
        float ripple = sin(tip * 4.2 - t * 1.35 + instanceMatrix[3].x * 0.37) * 0.045 * tip;
        vec2 bend = surge * .115 + wave * .068 + vec2(ripple, ripple * 0.6);
        bend *= inversesqrt(1. + dot(bend,bend));
        float lengthM = length(instanceMatrix[1].xyz);
        wp.xz += tip*tip * lengthM * bend;
        wp.y -= tip*tip*tip * lengthM * dot(bend,bend) * .64;
        tint = instanceColor;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp,1.);
      }
    `,
    fragmentShader: common + /* glsl */ `
      uniform float ocean;
      varying vec3 tint;
      varying vec2 leaf;
      void main() {
        float tip = leaf.y;
        float side = abs(leaf.x);
        float detail = 1. - smoothstep(.25, 1.2, fwidth(leaf.x));
        float rib = detail*(1.-smoothstep(.03,.18,side));
        float rim = detail*smoothstep(.72,.99,side);
        float angle = 52.*tip + side*2.7 + t;
        float filaments = .75 + .25*sin(angle)*(1.-smoothstep(1.,3.,fwidth(angle)));
        vec3 light = tint*(.32 + tip*1.14 + .34*filaments + 1.3*smoothstep(.83,1.,tip));
        vec3 bioGlow = mix(vec3(.6,1.,.65), vec3(.15,.92,.85), ocean);
        bioGlow = mix(bioGlow, vec3(1.2,.42,.12), volcanic);
        bioGlow = mix(bioGlow, vec3(.28,.95,.88), polar);
        light += bioGlow*((rib*.18 + rim*.21)*tip + .63*smoothstep(.61,.91,tip)*filaments);
        gl_FragColor = vec4(scatter(light,length(wp-cameraPosition)),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const ribbons = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec3 wp;
      varying vec2 st;
      void main() {
        wp = position;
        st = uv;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp,1.);
      }
    `,
    fragmentShader: common + /* glsl */ `
      uniform vec2 vent;
      varying vec2 st;
      void main() {
        float d = length(wp-cameraPosition);
        float surge = pow(.5+.5*cos((wp.z+11.*t)*.17), 4.);
        float glow = .24 + .76*pow(abs(cos(st.y*6.283)), 4.);
        vec3 colA = mix(vec3(.01,1.55,1.95), vec3(1.8,.55,.12), volcanic);
        vec3 colB = mix(vec3(3.,1.6,.24), vec3(3.4,.85,.14), volcanic);
        colA = mix(colA, vec3(.14,1.65,1.35), polar);
        vec3 col = mix(colA,colB,1.-smoothstep(4.,50.,abs(wp.z-vent.y)));
        gl_FragColor = vec4(col,glow*(.34+surge)*smoothstep(1.,9.,d)*(1.-smoothstep(55.,150.,d)));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  return { uniforms, floor, ceiling, vegetation, ribbons, reefOptics: common + causticsCommon };
}

const CURRENT_HALF_WIDTH = 45, CURRENT_START = -40, CURRENT_END = 340;

/** Copy only the rows crossing the current, before the ocean's index is
 * compacted for the moving camera. All six wave attributes stay shared. */
function currentRibbon(ocean: THREE.BufferGeometry) {
  const p = ocean.getAttribute('position'), source = ocean.index;
  if (!p || !source) return;
  const side = Math.sqrt(p.count), end = side - 1;
  if (!Number.isInteger(side) || source.count !== end * end * 6) return;
  // The four wave amplitudes sum to less than 7 m. Keep both triangles
  // of each intersecting cell, including crests just outside the lane.
  const apron = 9;
  let left = 0, right = end, first = 0, last = end;
  while (left < right && p.getX(left + 1) < VENT.x - CURRENT_HALF_WIDTH - apron) left++;
  while (right > left && p.getX(right - 1) > VENT.x + CURRENT_HALF_WIDTH + apron) right--;
  while (first < last && p.getZ((first + 1) * side) < VENT.z + CURRENT_START - apron) first++;
  while (last > first && p.getZ((last - 1) * side) > VENT.z + CURRENT_END + apron) last--;
  const width = (right - left) * 6;
  const Index = p.count <= 65535 ? Uint16Array : Uint32Array;
  const indices = new Index(width * (last - first));
  for (let z = first; z < last; z++) {
    const start = (z * end + left) * 6;
    indices.set(source.array.subarray(start, start + width), (z - first) * width);
  }
  const ribbon = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(ocean.attributes)) ribbon.setAttribute(name, a);
  ribbon.setIndex(new THREE.BufferAttribute(indices, 1));
  // Retain the original sort depth among other transparent effects.
  ribbon.boundingSphere = ocean.boundingSphere;
  return ribbon;
}

/** Borrow the water's own displacement shader so the entry glints follow every swell. */
export function markSurfaceCurrent(water: THREE.Mesh) {
  if (!(water.material instanceof THREE.ShaderMaterial)) return;
  const material = new THREE.ShaderMaterial({
    vertexShader: water.material.vertexShader,
    uniforms: { ...water.material.uniforms, vent: { value: new THREE.Vector2(VENT.x, VENT.z) } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec2 vent;
      varying vec3 vWorldPos;
      varying float vSignedDepth;
      void main() {
        vec2 p = vWorldPos.xz - vent;
        if (abs(p.x)>${CURRENT_HALF_WIDTH}. || p.y < ${CURRENT_START}. || p.y > ${CURRENT_END}. || vSignedDepth < 12.) discard;
        float tide = p.y + 11.*uTime;
        float stream = abs(p.x+2.5*sin(tide*.081)+1.2*cos(tide*.17));
        float streak = exp(-abs(stream-14.)*.27) + .2*exp(-stream*.07);
        float pulse = .22+.78*pow(.5+.5*cos(tide*.17),3.);
        float lane = streak*pulse*smoothstep(0.,42.,p.y)*(1.-smoothstep(293.,340.,p.y));
        float r = length(p);
        float boil = (1.-smoothstep(4.,34.,r))*(.45+.34*sin(.81*r-3.*uTime));
        gl_FragColor = vec4(vec3(.05,1.4,1.6)*lane + vec3(1.8,.86,.18)*boil,.8);
      }
    `,
  });
  const ribbon = currentRibbon(water.geometry);
  const current = new THREE.Mesh(ribbon ?? water.geometry, material);
  current.renderOrder = water.renderOrder + 1;
  water.add(current);
  return () => {
    current.removeFromParent();
    if (ribbon) {
      // The ocean owns the vertex buffers. Release only our index and VAO.
      for (const name of Object.keys(ribbon.attributes)) ribbon.deleteAttribute(name);
      ribbon.dispose();
    }
    material.dispose();
  };
}
