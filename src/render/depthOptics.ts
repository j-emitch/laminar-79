import * as THREE from 'three';
import { getSharedCausticsTexture } from './causticsShader';
import { TIDE, VENT, VULCAN_MOAT_VENT } from '../sim/depths';
import type { TerrainField } from '../sim/terrain';

/** Shared water-column optics, in world metres. Reuse the region's actual terrain vertices. */
export function depthOptics(terrain: TerrainField, sun: THREE.Vector3) {
  const biome = terrain.config.biome as string;
  const isVolcanic = biome === 'obsidian_caldera';
  const isPolar = biome === 'aurora_fjord';
  const isOrion = biome === 'orion_ridge';
  const hazeHex = isVolcanic
    ? 0x4b1c0a
    : isPolar
      ? 0x063858
      : isOrion
        ? 0x0b2a58
        : biome === 'calypso_canyon'
          ? 0x107467
          : biome === 'orrery_lab'
            ? 0x244a87
            : 0x035378;
  const uniforms = {
    t: { value: 0 },
    surface: { value: terrain.waterHeightAt(0, 0) },
    sun: { value: sun },
    haze: { value: new THREE.Color(hazeHex) },
    vent: { value: new THREE.Vector2(isVolcanic ? VULCAN_MOAT_VENT.x : VENT.x, isVolcanic ? VULCAN_MOAT_VENT.z : VENT.z) },
    ocean: { value: biome === 'saturnia_spires' || isVolcanic ? 1 : 0 },
    volcanic: { value: isVolcanic ? 1 : 0 },
    polar: { value: isPolar ? 1 : 0 },
    tide: { value: new THREE.Vector2(TIDE.radiansPerSecond, TIDE.radiansPerMetre) },
    drift: { value: new THREE.Vector3() }, // Shared with buildSuspension in depthScenery.ts.
    uCausticsTex: { value: getSharedCausticsTexture() },
  };
  const common = /* glsl */ `
    uniform float t, surface, volcanic, polar;
    uniform vec3 haze;
    varying vec3 wp;
    vec3 scatter(vec3 light, float distanceM) {
      float depth = max(0., surface - cameraPosition.y);
      vec3 absCoeff = mix(vec3(.046, .018, .014), vec3(.018, .036, .052), volcanic);
      absCoeff = mix(absCoeff, vec3(.052, .016, .010), polar);
      vec3 transmission = exp(-absCoeff * distanceM);
      return mix(haze * exp(-depth * .038), light, transmission);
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
    uniforms, vertexShader,
    fragmentShader: common + causticsCommon + /* glsl */ `
      uniform float ocean;
      uniform vec2 vent;
      void main() {
        vec2 p = wp.xz;
        float d = length(wp-cameraPosition);
        float relief = wave(p*.53 + 0.03*t) * .09;
        float sand = .5 + .5*sin(p.y*5. + sin(p.x*.68)*1.5 + sin(p.y*.43));
        float mottling = .5+.5*sin(p.x*.37+sin(p.y*1.2))*cos(p.y*.34+sin(p.x*.66));
        vec3 baseTint = mix(vec3(.16,.38,.39), vec3(.14,.09,.07), volcanic);
        baseTint = mix(baseTint, vec3(.12,.34,.46), polar);
        vec3 light = mix(haze*.43, baseTint, mottling*.72 + sand*.23);
        // Horizontal sand ripples stretch to stripes on a near-vertical
        // reef. Trace bedding planes in world height and light the ridges.
        vec3 normal = normalize(cross(dFdx(wp), dFdy(wp)));
        float wall = 1. - smoothstep(.06, .72, normal.y);
        vec2 rock = vec2(p.x + p.y*.63, wp.y + .45*sin(p.x*.8) + .6*cos(p.y*.4));
        float strata = sin(rock.y*2.1 + sin(rock.x*1.3) + 1.6*sin(rock.y*.59+rock.x*.27)
          + .36*sin(rock.y*9.) + .46*sin(rock.x*4.8-rock.y*.8));
        float fleck = sin(rock.x*6.+rock.y*2.) * cos(rock.y*5.-rock.x*.74);
        float ridge = smoothstep(.55, 1., strata + fleck*.28);
        vec3 basaltTone = mix(vec3(.23,.21,.38), vec3(.11,.08,.09), volcanic);
        basaltTone = mix(basaltTone, vec3(.18,.34,.48), polar);
        vec3 basalt = mix(haze*.36, basaltTone, .5+.31*strata+.19*fleck);
        basalt *= .7+.5*abs(dot(normal,normalize(vec3(.8,.4,.3))));
        vec3 ridgeGlow = mix(vec3(.18,.38,.49), vec3(.85,.30,.06), volcanic);
        ridgeGlow = mix(ridgeGlow, vec3(.32,.68,.84), polar);
        basalt += ridgeGlow*ridge*(.5+.5*fleck)*(.55+.45*sin(rock.x+rock.y));
        light = mix(light, basalt, wall);
        float pool = caustic(mix(p,rock,wall)*.82 + relief);
        float thermalPool = caustic(mix(p,rock,wall)*1.42 - vec2(t*.09, t*.14) + relief*1.3);
        float icePool = caustic(mix(p,rock,wall)*1.18 + vec2(sin(t*.12)*.22, cos(t*.10)*.18));
        float caustMix = mix(pool, max(pool, thermalPool * 1.15), volcanic);
        caustMix = mix(caustMix, pool * 0.65 + icePool * 0.88, polar);
        light *= (.72 + 1.26*caustMix) * exp(-max(0.,surface-wp.y)*.019);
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
        vec3 shaftAbs = mix(vec3(0.046, 0.018, 0.014), vec3(0.018, 0.036, 0.052), volcanic);
        shaftAbs = mix(shaftAbs, vec3(0.052, 0.016, 0.010), polar);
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
      varying float tip;
      void main() {
        wp = (instanceMatrix*vec4(position,1.)).xyz;
        tip = uv.y;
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
      varying float tip;
      void main() {
        float filaments = .75+.25*sin(52.*tip + t);
        vec3 light = tint*(.16+tip*tip*filaments + 2.4*smoothstep(.9,1.,tip));
        vec3 bioGlow = mix(vec3(.6,1.,.65), vec3(1.2,.42,.12), volcanic);
        bioGlow = mix(bioGlow, vec3(.28,.95,.88), polar);
        light += mix(1.-ocean, 0.55, max(volcanic, polar))*bioGlow*smoothstep(.69,.88,tip)*filaments;
        gl_FragColor = vec4(scatter(light,length(wp-cameraPosition)),1.);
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
      }
    `,
  });
  return { uniforms, floor, ceiling, vegetation, ribbons };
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
        if (abs(p.x)>45. || p.y < -40. || p.y > 340. || vSignedDepth < 12.) discard;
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
  const current = new THREE.Mesh(water.geometry, material);
  current.renderOrder = water.renderOrder + 1;
  water.add(current);
  return () => {
    current.removeFromParent();
    material.dispose();
  };
}
