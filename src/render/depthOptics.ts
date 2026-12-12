import * as THREE from 'three';
import { TIDE, VENT } from '../sim/depths';
import type { TerrainField } from '../sim/terrain';

/** Shared water-column optics, in world metres. Reuse the region's actual terrain vertices. */
export function depthOptics(terrain: TerrainField, sun: THREE.Vector3) {
  const biome = terrain.config.biome;
  const uniforms = {
    t: { value: 0 },
    surface: { value: terrain.waterHeightAt(0, 0) },
    sun: { value: sun },
    haze: { value: new THREE.Color(biome === 'calypso_canyon' ? 0x107467 :
      biome === 'orrery_lab' ? 0x244a87 : 0x035378) },
    vent: { value: new THREE.Vector2(VENT.x, VENT.z) },
    ocean: { value: biome === 'saturnia_spires' ? 1 : 0 },
    tide: { value: new THREE.Vector2(TIDE.radiansPerSecond, TIDE.radiansPerMetre) },
    drift: { value: new THREE.Vector3() },
  };
  const common = /* glsl */ `
    uniform float t, surface, ocean;
    uniform vec2 vent;
    uniform vec3 sun, haze;
    varying vec3 wp;
    vec3 scatter(vec3 light, float distanceM) {
      float depth = max(0., surface - cameraPosition.y);
      vec3 transmission = exp(-vec3(.046, .018, .014) * distanceM);
      return mix(haze * exp(-depth * .038), light, transmission);
    }
    float wave(vec2 p) {
      return sin(p.x + t) + cos(1.31*p.y - t*.81) + sin(.7*p.x + .62*p.y + t*.47);
    }
    float caustic(vec2 p) {
      p += vec2(wave(p*.44),wave(p.yx*.51))*.68;
      float a = abs(wave(p));
      float b = abs(wave(p*1.37 + 7.));
      return pow(max(0., 1.-min(a,b)*1.42), 4.);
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
    fragmentShader: common + /* glsl */ `
      void main() {
        vec2 p = wp.xz;
        float d = length(wp-cameraPosition);
        float relief = wave(p*.53 + 0.03*t) * .09;
        float sand = .5 + .5*sin(p.y*5. + sin(p.x*.68)*1.5 + sin(p.y*.43));
        float mottling = .5+.5*sin(p.x*.37+sin(p.y*1.2))*cos(p.y*.34+sin(p.x*.66));
        vec3 light = mix(haze*.43,vec3(.16,.38,.39),mottling*.72 + sand*.23);
        // Horizontal sand ripples stretch to stripes on a near-vertical
        // reef. Trace bedding planes in world height and light the ridges.
        vec3 normal = normalize(cross(dFdx(wp), dFdy(wp)));
        float wall = 1. - smoothstep(.06, .72, normal.y);
        vec2 rock = vec2(p.x + p.y*.63, wp.y + .45*sin(p.x*.8) + .6*cos(p.y*.4));
        float strata = sin(rock.y*2.1 + sin(rock.x*1.3) + 1.6*sin(rock.y*.59+rock.x*.27)
          + .36*sin(rock.y*9.) + .46*sin(rock.x*4.8-rock.y*.8));
        float fleck = sin(rock.x*6.+rock.y*2.) * cos(rock.y*5.-rock.x*.74);
        float ridge = smoothstep(.55, 1., strata + fleck*.28);
        vec3 basalt = mix(haze*.36, vec3(.23,.21,.38), .5+.31*strata+.19*fleck);
        basalt *= .7+.5*abs(dot(normal,normalize(vec3(.8,.4,.3))));
        basalt += vec3(.18,.38,.49)*ridge*(.5+.5*fleck)*(.55+.45*sin(rock.x+rock.y));
        light = mix(light, basalt, wall);
        float pool = caustic(mix(p,rock,wall)*.82 + relief);
        light *= (.72 + 1.26*pool) * exp(-max(0.,surface-wp.y)*.019);
        float r = length(p - vent);
        light += ocean * vec3(2.7,1.15,.16) * exp(-r*.17) * (.7+pool);
        gl_FragColor = vec4(scatter(light, d),1.);
      }
    `,
  });
  // Distant rays intersect the horizon sphere. Near rays see Snell's window
  // through the same displaced water triangles that the keel hits.
  const ceiling = new THREE.ShaderMaterial({
    uniforms, vertexShader, side: THREE.BackSide,
    fragmentShader: common + /* glsl */ `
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
        vec3 light = haze * (1.6 + ray.y + sheen*1.4);
        if (sky.y > 0.) {
          light += vec3(.39, .97, 1.08) * (.45+sky.y);
          light += vec3(3.3, 3.1, 2.3) * pow(max(0.,dot(sky,sun)), 38.);
        }
        float shaft = pow(.5+.5*sin(ray.x*35. + wave(ray.xz*8.)*.42 + ray.y*5.),6.);
        vec3 col = scatter(light,path) + haze*shaft*.38*smoothstep(-.18,.65,ray.y);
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
        vec2 wave = vec2(sin(wp.z*.52+t+tip*1.8), cos(wp.x*.34+t));
        vec2 bend = surge * .115 + wave * .075;
        bend *= inversesqrt(1. + dot(bend,bend));
        float lengthM = length(instanceMatrix[1].xyz);
        wp.xz += tip*tip * lengthM * bend;
        wp.y -= tip*tip*tip * lengthM * dot(bend,bend) * .64;
        tint = instanceColor;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp,1.);
      }
    `,
    fragmentShader: common + /* glsl */ `
      varying vec3 tint;
      varying float tip;
      void main() {
        float filaments = .75+.25*sin(52.*tip + t);
        vec3 light = tint*(.16+tip*tip*filaments + 2.4*smoothstep(.9,1.,tip));
        light += (1.-ocean)*vec3(.6,1.,.65)*smoothstep(.69,.88,tip)*filaments;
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
      varying vec2 st;
      void main() {
        float d = length(wp-cameraPosition);
        float surge = pow(.5+.5*cos((wp.z+11.*t)*.17), 4.);
        float glow = .24 + .76*pow(abs(cos(st.y*6.283)), 4.);
        vec3 col = mix(vec3(.01,1.55,1.95),vec3(3.,1.6,.24),1.-smoothstep(4.,50.,abs(wp.z-vent.y)));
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
