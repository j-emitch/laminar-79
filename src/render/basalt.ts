import * as THREE from 'three';
import { basaltColumns } from '../sim/surface/basalt';
import { sampleRenderedInnerGridHeight } from '../sim/surface/surfacePhysicsData';
import type { TerrainField } from '../sim/terrain';
import { loadScan, OUTCROP_GLSL } from './surfaceScans';

interface Vertex {
  x: number;
  y: number;
  z: number;
  exposure: number;
  heat: number;
}

/**
 * Cooling fronts divide each column in two. The lip of the upper joint
 * receives light, the lower joint is undercut and a few still smoulder.
 * Dimensions come from the actual collision bodies, including the embed
 * depth and the flat portion of each landing surface.
 */
function buildBasaltGeometry(terrain: TerrainField) {
  const vertices: number[] = [];
  const bedding: number[] = [];
  const cinders: number[] = [];
  const ejection: number[] = [];
  let seed = 3437;
  const rand = () => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296;
  for (const block of basaltColumns(terrain)) {
    const { obb: b, deckY, centerHeight: y } = block;
    const height = deckY - y;
    const vein = y + height * (.22 + .46 * rand());
    const hot = height > 1.38 && rand() > .42;
    const tone = rand();
    const joint = Math.min(.1 + .085 * rand(), height * .065);
    const u = b.hx - .012, v = b.hz - .012;
    const bevel = () => .135 + rand() * .255;
    // Chamfer each side independently to avoid a uniform extruded profile.
    const rim = [
      [u, v - bevel()], [u - bevel(), v], [-u + bevel(), v], [-u, v - bevel()],
      [-u, -v + bevel()], [-u + bevel(), -v], [u - bevel(), -v], [u, -v + bevel()],
    ].map(([x, z]) => ({
      x, z, rake: (rand() - .5) * Math.min(1.44, height * .27),
      recess: .02 + .08 * rand(), strength: hot ? Math.max(0, rand() * 1.7 - .54) : 0,
    }));
    const put = (p: Vertex) => {
      vertices.push(p.x, p.y, p.z);
      bedding.push(tone, p.exposure, p.heat);
    };
    let last: Vertex[] = [];
    function ring(h: number, inset: number, slope: number, ao: number, heat = 0) {
      const next = rim.map(({ x, z, rake, recess, strength }) => {
        const cut = inset + (slope > 0 ? recess * (.53 + inset * 3.2) : 0);
        const dx = x - Math.sign(x) * cut, dz = z - Math.sign(z) * cut;
        return {
          x: b.cx + dx * b.rx + dz * b.fx, y: h + rake * slope,
          z: b.cz + dx * b.rz + dz * b.fz,
          exposure: ao * (.82 + .18 * rand()), heat: strength * heat,
        };
      });
      for (let i = 0; i < last.length; ++i) {
        const j = (i + 1) % last.length;
        put(last[i]); put(next[i]); put(last[j]);
        put(last[j]); put(next[i]); put(next[j]);
      }
      last = next;
    }
    ring(b.cy - b.hy, 0, 0, .15);
    ring(y - .04, .003, 0, .55);
    ring(vein - joint, .005, 1, .93);
    ring(vein - joint * .22, joint, 1, .33, .32);
    ring(vein, joint, 1, .22, 1);
    if (hot) {
      for (const p of last) {
        if (p.heat < .36) continue;
        for (let i = 0; i < 4; i++) {
          cinders.push(p.x + (p.x - b.cx) * .2, p.y, p.z + (p.z - b.cz) * .2);
          ejection.push(rand(), .25 + rand() * .48, .8 + rand() * 4.1, .34 + .66 * rand());
        }
      }
    }
    ring(vein + joint, .005, 1, .94);
    ring(deckY - Math.min(.16, height * .098), .003, .14, 1.08);
    ring(deckY, .087, 0, 1.2);
    const centre = { x: b.cx, y: deckY, z: b.cz, exposure: .94, heat: 0 };
    for (let i = 0; i < last.length; i++) {
      put(centre); put(last[(i + 1) % last.length]); put(last[i]);
    }

    // Split flakes accumulate in the lee of the pillars. Keep this
    // loose material below boot height and follow the drawn terrain.
    for (let k = 0; k < 4; k++) {
      const side = k % 2 === 0 ? -1 : 1;
      const lateral = side * (b.hx + .16 + rand() ** 2 * 1.6);
      const along = (rand() * 2 - 1) * b.hz;
      const x = b.cx + lateral * b.rx + along * b.fx;
      const z = b.cz + lateral * b.rz + along * b.fz;
      const ground = sampleRenderedInnerGridHeight(terrain, x, z, true);
      const width = .06 + rand() ** 2 * .32;
      const cap = { x, y: ground + .03 + width * .2, z, exposure: 1.32, heat: 0 };
      const belt: Vertex[] = [], foot: Vertex[] = [];
      for (let j = 0; j < 3; j++) {
        const angle = b.yaw + j * 2.0944 + rand() * .71;
        const a = Math.cos(angle) * width, c = Math.sin(angle) * width;
        belt.push({ x: x + a, y: ground + .008, z: z + c, exposure: .62, heat: 0 });
        foot.push({ x: x + 1.3 * a, y: ground - .1, z: z + 1.3 * c, exposure: .11, heat: 0 });
      }
      for (let j = 0; j < 3; j++) {
        const n = (j + 1) % 3;
        put(cap); put(belt[n]); put(belt[j]);
        put(foot[j]); put(belt[j]); put(foot[n]);
        put(foot[n]); put(belt[j]); put(belt[n]);
      }
    }
  }
  const rock = new THREE.BufferGeometry();
  rock.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  rock.setAttribute('aBedding', new THREE.Float32BufferAttribute(bedding, 3));
  rock.computeVertexNormals();
  rock.computeBoundingSphere();
  const sparks = new THREE.BufferGeometry();
  sparks.setAttribute('position', new THREE.Float32BufferAttribute(cinders, 3));
  sparks.setAttribute('aEjection', new THREE.Float32BufferAttribute(ejection, 4));
  sparks.computeBoundingSphere();
  if (sparks.boundingSphere) sparks.boundingSphere.radius += 8;
  return { rock, sparks };
}

// The cliff scan is also used by the terrain. World-space projection keeps
// individual flecks the same size on the caps, cut edges and long faces.
function basaltMaterial(stone: ReturnType<typeof loadScan>, clock: THREE.IUniform) {
  const material = new THREE.MeshStandardMaterial({ roughness: .69, metalness: .03 });
  material.name = 'Jointed basalt';
  material.customProgramCacheKey = () => 'jointed-basalt-1';
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, {
      uStoneColor: stone.diffuse, uStoneNormal: stone.normal, uStoneParams: stone.params,
      uStoneBalance: stone.balance, uStoneResponse: stone.response, uRockTime: clock,
    });
    const varyings = /* glsl */ `
      varying vec3 vRockPos;
      varying vec3 vBedding;
    `;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 aBedding;
        ${varyings}
      `)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRockPos = position;
        vBedding = aBedding;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        ${varyings}
        uniform float uRockTime;
        float basaltPulse(vec2 phase) {
          return .81 + .19 * sin(uRockTime * 2.7 + phase.x - phase.y);
        }
        ${OUTCROP_GLSL}
      `)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        vec3 face = inverseTransformDirection(normal, viewMatrix);
        vec3 stoneN = face;
        vec3 rockColor = mix(vec3(.053,.082,.12), vec3(.153,.163,.181), vBedding.x);
        vec2 strata = vRockPos.xz * vec2(.71, .43);
        float bed = vRockPos.y + .36 * sin(strata.x + .81 * strata.y) + vBedding.x * 9.8;
        vec2 uvGrain = face.y > .7 ? vRockPos.xz : vec2(strata.x - strata.y, vRockPos.y);
        float flakes = texture2D(uStoneColor, uvGrain * vec2(.59, .76)).g - uStoneBalance.g;
        flakes *= uStoneParams.z;
        float sulphur = smoothstep(.53, .96, sin(.94 * bed) + flakes) * smoothstep(.6, .99, vBedding.y);
        rockColor = mix(rockColor, vec3(.45,.32,.107), sulphur * smoothstep(.046,.21, flakes));
        rockColor *= clamp(1.0 + flakes * 2.65, .45, 1.86);
        weatherOutcrop(vRockPos, face, length(cameraPosition - vRockPos), vBedding.x,
                       rockColor, stoneN);
        float seam = abs(dot(rockColor, vec3(.27, .60, .13)));
        float pulse = basaltPulse(strata);
        float magma = pulse * vBedding.z * smoothstep(.04, .41, vBedding.z + .82 * flakes)
          * clamp(.52 + 5.6 * seam + flakes, .17, 1.73);
        float crust = smoothstep(.13, .63, magma);
        roughnessFactor = mix(.43, .91, smoothstep(.044, .22, seam));
        diffuseColor.rgb = rockColor * vBedding.y;
        normal = normalize(mat3(viewMatrix) * stoneN);
      `)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vec3(.05, .10, .19);
        totalEmissiveRadiance += vec3(1.04 + crust * .91, .031 + .29 * crust, .009) * magma;
      `);
  };
  return material;
}

function emberMaterial(clock: THREE.IUniform, wind: THREE.IUniform) {
  return new THREE.ShaderMaterial({
    name: 'Lava spatter',
    uniforms: { uTime: clock, uWind: wind },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec2 uWind;
      attribute vec4 aEjection;
      varying float vIntensity;
      void main() {
        float t = fract(aEjection.x + uTime * aEjection.y);
        float yaw = 17.0 * aEjection.x + 6.8 * t;
        vec3 pos = position;
        pos.y += aEjection.z * t * (1.65 - .65 * t);
        pos.xz += t * (uWind * t + vec2(sin(yaw),cos(yaw)) * (.27 + .32 * t));
        vec4 view = modelViewMatrix * vec4(pos, 1.);
        float depth = max(.5, -view.z);
        gl_Position = projectionMatrix * view;
        gl_PointSize = clamp((60. * aEjection.w) / depth, 1.6, 8.);
        vIntensity = aEjection.w * smoothstep(.0,.14,t) * (1. - smoothstep(.32,1.,t))
          * smoothstep(.68, 2., depth) * (1. - smoothstep(12., 53., depth));
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vIntensity;
      void main() {
        vec2 uv = (gl_PointCoord - .5) * vec2(2.43, 2.);
        float spark = max(0., 1. - dot(uv,uv));
        gl_FragColor = vec4(1.7,.42,.064, spark * spark * vIntensity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

export function buildBasalt(terrain: TerrainField) {
  if (terrain.config.biome !== 'obsidian_caldera') return;
  const stone = loadScan('cliff');
  const clock = { value: 0 };
  const wind = { value: new THREE.Vector2() };
  const { rock, sparks } = buildBasaltGeometry(terrain);
  const columns = new THREE.Mesh(rock, basaltMaterial(stone, clock));
  const cinders = new THREE.Points(sparks, emberMaterial(clock, wind));
  columns.name = 'Cooling lava beds';
  columns.receiveShadow = true;
  columns.castShadow = true;
  cinders.name = 'Drifting embers';
  columns.add(cinders);
  return {
    columns,
    update(x: number, y: number, z: number, time: number, wx: number, wz: number) {
      const { center, radius } = rock.boundingSphere!;
      const d2 = (x - center.x) ** 2 + (y - center.y) ** 2 + (z - center.z) ** 2;
      columns.visible = d2 < (radius + 680) ** 2;
      cinders.visible = d2 < (radius + 60) ** 2;
      clock.value = time;
      wind.value.set(wx * .32, wz * .32).clampLength(0, 5);
    },
    dispose() {
      stone.dispose();
      rock.dispose();
      sparks.dispose();
      columns.material.dispose();
      cinders.material.dispose();
    },
  };
}
