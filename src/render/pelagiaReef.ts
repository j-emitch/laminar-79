import * as THREE from 'three';
import type { Vec3 } from '../sim/math';
import type { TerrainField } from '../sim/terrain';
import type { depthOptics } from './depthOptics';
import type { groundProbe } from './terrainShelter';
import { createRangeUploader } from './rangeUpload';

const SPACING = 11;
// The farthest fringe plants reach 9.55 m past their host. Keep one
// extra row behind the 53 m fade so they cannot pop at a cell crossing.
const HALO = 6;
const SLOTS = (2 * HALO + 1) ** 2;
const TAU = Math.PI * 2;

// Small indexed silhouettes. All reefs share one light transport and tide clock.
// Only the offsets of the world-space cells need to change during a dive.
class Colony {
  private readonly points: number[] = [];
  private readonly paint: number[] = [];
  private readonly faces: number[] = [];
  private readonly tint = new THREE.Color();

  point(x: number, y: number, z: number, hex: number, flex = 0): number {
    this.tint.setHex(hex);
    this.paint.push(this.tint.r, this.tint.g, this.tint.b, flex);
    this.points.push(x, y, z);
    return this.points.length / 3 - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.faces.push(a, b, c);
  }

  // Consecutive rings connect into porous rock, scalloped shelves and tubes.
  ring(x: number, y: number, z: number, r: number, n: number, hex: number,
    ripple: number, previous = -1, aspect = 1): number {
    const start = this.points.length / 3;
    for (let j = 0; j < n; j++) {
      const a = TAU * j / n;
      const width = r * (1 + ripple * (Math.sin(3 * a + x) + .42 * Math.sin(5 * a + 4 * z)));
      this.point(x + width * Math.cos(a), y + r * ripple * (.78 * Math.cos(4 * a + z) + .8 * Math.sin(a + x)),
        z + aspect * width * Math.sin(a), hex);
      if (previous >= 0) {
        const k = (j + 1) % n;
        this.tri(previous + j, start + j, start + k);
        this.tri(start + k, previous + k, previous + j);
      }
    }
    return start;
  }

  cap(ring: number, n: number, tip: number): void {
    for (let j = 0; j < n; j++) this.tri(ring + j, ring + (j + 1) % n, tip);
  }

  knoll(): void {
    const foot = this.ring(0, -1.35, 0, 2.2, 9, 0x102932, .13, -1, .81);
    const base = this.ring(0, .06, 0, 2.1, 9, 0x233d43, .13, foot, .81);
    const waist = this.ring(.09, .54, -.1, 1.67, 9, 0x406663, .19, base, .83);
    const lip = this.ring(-.19, .88, 0, 1.32, 9, 0x5d776d, .17, waist, .8);
    this.cap(lip, 9, this.point(-.18, 1.33, .13, 0x85a791));
    // Lower ledges break up the line where the holdfast meets the sand.
    for (let i = 0; i < 4; i++) {
      const u = Math.cos(2.4*i), v = Math.sin(2.4*i);
      const r = .56 + .23*Math.sin(3.72*i);
      const toe = this.ring(1.79*u, -.74, 1.39*v, r, 6, 0x14272f, .19);
      const ledge = this.ring(1.84*u, r*.48, 1.5*v, r*.81, 6, 0x44716c, .2, toe);
      this.cap(ledge, 6, this.point(1.84*u, r*.84, 1.46*v, 0x7fa692));
    }
  }

  tables(): void {
    this.knoll();
    this.antlers(-1.79, -.09, -.12, 1.58, .8, false);
    this.fronds(.21, -.04, -1.39, .31, 1.24, 11);
    for (let j = 0; j < 5; j++) {
      const a = j * 2.4, x = .79 * Math.cos(a), z = .66 * Math.sin(a);
      const y = 1.04 + .255 * j, r = 1.21 - .11 * j;
      const n = 17;
      const base = this.ring(x*.46, .85, z*.42, .2*r, n, 0x5e253e, .08);
      const bowl = this.ring(x*.83, y-.18, z*.84, .79*r, n, 0xc25442, .16, base, .79);
      const rim = this.ring(x, y, z, r, n, 0xffc48a, .14, bowl, .8);
      const lip = this.ring(x, y+.052, z, .98*r, n, 0xffde9c, .14, rim, .8);
      const well = this.ring(x, y-.025, z, .71*r, n, 0xd3573d, .12, lip, .78);
      this.cap(well, n, this.point(x, y-.14, z, 0x91314b));
    }
  }

  sponges(): void {
    this.knoll();
    this.antlers(1.24, .41, -.16, 1.45, 1.07, true);
    this.fronds(-.91, .41, .32, .8, 2.13, 11);
    for (let j = 0; j < 5; j++) {
      const a = 2.4 * j;
      const x = Math.sin(a) * .79, z = Math.cos(a) * .64;
      const h = 1.92 + .56 * Math.cos(4.3 * j);
      const r = .23 + .07 * Math.sin(j * 2);
      const bottom = this.ring(x * .66, .66, z * .81, r * 1.23, 9, 0x70245d, .05);
      const belly = this.ring(x*.93, .61+h*.53, z*.93, r * 1.28, 9, 0xb7466a, .15, bottom);
      const lip = this.ring(x, h, z, r, 9, 0xe7747b, .15, belly);
      const mouth = this.ring(x, h+.024, z, r * .76, 9, 0xffdcad, .15, lip);
      this.cap(mouth, 9, this.point(x*.96, h - .49, z*.96, 0x28143f));
    }
  }

  // Each fork grows out of a parent section. Sharing the ring prevents
  // cracks where the thin tips catch the sun, even as the swell moves.
  antlers(x: number, y: number, z: number, azimuth: number, s: number, amber: boolean): void {
    const along = Math.cos(azimuth), across = Math.sin(azimuth);
    const branch = amber ? 0xe77829 : 0x904284, tip = amber ? 0xffefa1 : 0xffb8cf;
    const stem = (u: number, h: number, v: number, r: number, c: number, parent = -1) =>
      this.ring(x + s * (along*u + across*v), y + s*h, z + s * (across*u - along*v),
        s*r, 4, c, .07, parent);
    const root = stem(0, 0, 0, .17, 0x542a3d);
    const hub = stem(.07, .26, -.04, .134, branch, root);
    for (let i = -3; i <= 3; ++i) {
      const u = .39 * i, h = 2.12 - .112*i*i + .15*Math.sin(i*2.37);
      const v = .29 * Math.cos(i*1.91);
      const split = stem(.48*u, .36+.17*h, v*.58, .092, branch, hub);
      const fork = stem(u*.73, .3+.38*h, v+.057*i, .078, branch, split);
      for (let j = -1; j <= 1; j++) {
        const a = u+.19*j, b = h - .156*j*j+.12*Math.sin(2*i+j), c = v+.2*j;
        const twig = stem(u*.88 + .094*j, .27+.52*b, c+.066*Math.sin(i+j), .055, branch, fork);
        const elbow = stem(a, b, c, .045, branch, twig);
        const p = stem(a+.093*j, b+.25, c+.11, .032, tip, elbow);
        this.tri(p, p+1, p+2);
        this.tri(p, p+2, p+3);
        const q = stem(a+.17, b+.14+.08*j, c-.21, .031, tip, elbow);
        this.tri(q, q+1, q+2);
        this.tri(q, q+2, q+3);
      }
    }
  }

  // Narrow twisted fronds with a darker lower face. Stems have distinct
  // lengths and current phases but every blade stays fixed at its root.
  fronds(x: number, y: number, z: number, radius: number, height: number, count: number): void {
    for (let j = 0; j < count; j++) {
      const a = 2.39996*j, u = Math.cos(a), v = Math.sin(a);
      const spread = radius * (.57 + .39*Math.cos(j*1.81));
      const h = height * (.66 + .34*Math.cos(2.09*j + .72));
      const w = Math.min(.102, height*.072) * (.78+.36*Math.sin(3.53*j));
      let left = this.point(x+spread*u, y, z+spread*v, 0x17393e), right = left;
      for (let k = 1; k <= 4; k++) {
        const f = k*.25, d = spread + h*f*(.18+.23*spread);
        const twist = .87*f+.29*j;
        const curl = .124*h*Math.sin(6*f+j)*f;
        const bx = x+d*u + curl*v, bz = z+d*v - curl*u;
        const r = w*(k === 4 ? .072 : k === 3 ? .65 : 1);
        const dx = r*Math.cos(a+twist), dz = r*Math.sin(a+twist);
        const l = this.point(bx-dx, y+h*f, bz-dz, k === 4 ? 0xf4de69 : 0x4c9d57, f);
        const t = this.point(bx+dx, y+h*f, bz+dz, k === 4 ? 0x9cda5e : 0x136459, f);
        this.tri(left, l, t);
        if (k > 1) this.tri(left, t, right);
        left = l;
        right = t;
      }
    }
  }

  grass(): void {
    this.fronds(0, .87, 0, .83, 3.38, 15);
    this.fronds(-.79, .32, .36, .91, 2.34, 9);
    this.fronds(.95, .38, -.19, .75, 1.43, 12);
  }

  // A kite ray swims along +X. Join dorsal bars and a paler belly at
  // their leading and trailing edges, down to a narrow cartilaginous tip.
  ray(): void {
    const skin = 0x124064, belly = 0xc4eedc, bar = 0x57c7c8;
    const bands = [
      // span, leading edge, trailing edge, thickness
      [0, .89, -1.06, .23], [.31, .86, -.91, .21], [.49, .72, -.88, .15],
      [.65, .64, -.73, .11], [1.35, .35, -.38, .062], [1.92, .26, .02, .019],
      [2.13, .29, .26, .004],
    ];
    for (const side of [-1, 1]) {
      let previous = -1;
      for (const [span, front, rear, h] of bands) {
        const z = span*side, m = front - rear;
        const line = this.point(front, 0, z, 0x78aec4, -3);
        this.point(front-.13*m, h*.74, z, span < .5 ? skin : bar, -3);
        this.point(front-.32*m, h, z, span === .49 ? bar : skin, -3);
        this.point(front-.73*m, h*.66, z, skin, -3);
        this.point(rear, 0, z, 0x265176, -3);
        this.point(front-.65*m, -h*.23, z, belly, -3);
        this.point(front-.23*m, -h*.46, z, belly, -3);
        if (previous >= 0) {
          for (let j = 0; j < 7; j++) {
            const k = (j+1) % 7;
            this.tri(previous+j, previous+k, line+j);
            this.tri(previous+k, line+k, line+j);
          }
        }
        previous = line;
      }
      // Paired cephalic fins roll out either side of the mouth.
      const a = this.point(.54, .11, .33*side, skin, -3);
      const b = this.point(.77, -.06, .42*side, belly, -3);
      const c = this.point(1.23, .02, .37*side, bar, -3);
      const d = this.point(1.14, .12, .29*side, 0x204564, -3);
      this.tri(a, b, c);
      this.tri(a, c, d);
    }
    let l = -1;
    for (let j = 0; j < 8; j++) {
      const x = -.74-.25*j, y = .012+.017*j, w = .063/(1+.59*j);
      const p = this.point(x, y-w, -w, skin, -3);
      this.point(x, y+w, 0, 0x569ca9, -3);
      this.point(x, y-w, w, skin, -3);
      if (l >= 0) {
        for (let k = 0; k < 3; k++) {
          const next = (k+1)%3;
          this.tri(l+k, l+next, p+k);
          this.tri(l+next, p+next, p+k);
        }
      }
      l = p;
    }
  }


  school(): void {
    for (let j = 0; j < 11; j++) {
      const x = 1.8 * Math.sin(2.28 * j) - j * .19;
      const y = .66 * Math.sin(4.01 * j);
      const z = 2.45 * Math.cos(1.65 * j);
      const s = .65 + .37 * Math.cos(j * 3);
      // Negative flex is the lateral line of a fish. The sides flash silver
      // as they bank and the narrow fork of the tail beats out of phase.
      const nose = this.point(x + .51*s, y, z, 0x568ab0, -1);
      const top = this.point(x + .08*s, y + .21*s, z, 0x124465, -1);
      const bottom = this.point(x + .11*s, y - .16*s, z, 0xe7f3c7, -1);
      const tail = this.point(x - .36*s, y, z, 0x4390b5, -1.18);
      for (const side of [-1, 1]) {
        const flank = this.point(x + .15*s, y, z + .09*s*side, 0x96dcdf, -1);
        this.tri(flank, nose, top);
        this.tri(flank, top, tail);
        this.tri(flank, tail, bottom);
        this.tri(flank, bottom, nose);
        this.tri(tail, this.point(x - .62*s, y + side*.2*s, z, 0xffcb5e, -2),
          this.point(x - .54*s, y, z, 0xefa655, -1.8));
      }
    }
  }

  layer(material: THREE.ShaderMaterial, name: string, radius: number, capacity = SLOTS, travel = 0) {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.points, 3));
    geo.setAttribute('pigment', new THREE.Float32BufferAttribute(this.paint, 4));
    geo.setIndex(this.faces);
    const pivot = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    pivot.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('pivot', pivot);
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = name;
    mesh.frustumCulled = false;
    geo.instanceCount = 0;
    // Preserve the unsorted cell catalogue when compacting for main and
    // mirror views. Never upload an unchanged view, even during a turn.
    const bank = new THREE.Float32BufferAttribute(capacity * 4, 4);
    const upload = createRangeUploader(pivot);
    const bounds = new THREE.Sphere();
    let total = 0;
    return {
      mesh,
      reset() { total = 0; },
      add(x: number, y: number, z: number, scale: number) {
        bank.setXYZW(total++, x, y, z, scale);
      },
      select(view: THREE.Frustum, eye: THREE.Vector3) {
        let count = 0, first = total, end = 0;
        for (let i = 0; i < total; i++) {
          const x = bank.getX(i), y = bank.getY(i), z = bank.getZ(i), s = bank.getW(i);
          if ((eye.x-x)**2 + (eye.z-z)**2 > 53**2) continue;
          // Include the lateral dart and orbit of a school, the tips of
          // the moving grass and the foot of the submerged rock.
          bounds.center.set(x, y, z);
          bounds.radius = travel + radius*s;
          if (!view.intersectsSphere(bounds)) continue;
          if (pivot.getX(count) !== x || pivot.getZ(count) !== z ||
              pivot.getY(count) !== y || pivot.getW(count) !== s) {
            pivot.setXYZW(count, x, y, z, s);
            first = Math.min(first, count);
            end = count + 1;
          }
          count++;
        }
        if (first < end) upload(first, end);
        geo.instanceCount = count;
        mesh.visible = count > 0;
      },
    };
  }
}

function patchRandom(x: number, z: number, seed: number): number {
  let h = (Math.imul(x, 73856093) ^ Math.imul(z, 19349663) ^ seed) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function reefMaterial(optics: ReturnType<typeof depthOptics>) {
  return new THREE.ShaderMaterial({
    uniforms: optics.uniforms, side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float t;
      uniform vec2 tide;
      attribute vec4 pivot, pigment;
      varying vec3 wp, dye, skin;
      varying float silvery;
      void main() {
        skin = position;
        vec3 p = position * pivot.w;
        float phase = dot(pivot.xz, vec2(.39, .67));
        float a = phase;
        float range = distance(cameraPosition.xz, pivot.xz);
        // The cell is exchanged only after its contents have receded.
        float presence = 1. - smoothstep(39., 53., range);
        vec3 origin = pivot.xyz;
        silvery = step(pigment.a, -.5);
        if (silvery > .5) {
          bool kite = pigment.a < -2.5;
          float beat = 11.3*t + 3.*p.z + 2.*p.y;
          a += (kite ? .24 : .39)*t;
          origin.xz += vec2(sin(a), -cos(a)) * (kite ? 5.8 : 3.85 + .45*sin(t*.64 + phase));
          origin.y += .56 * sin(a*2. + p.z*.3);
          vec3 flee = origin - cameraPosition;
          float dart = 1. - smoothstep(1.5, 6., length(flee));
          origin.xz += (kite ? 2.66 : 1.7)*dart*flee.xz*inversesqrt(.25+dot(flee.xz,flee.xz));
          if (kite) {
            // Bending travels out from the shoulder and toward the trailing edge.
            float span = abs(position.z)*.47;
            float stroke = t*3.24 + phase - 1.92*span + position.x*1.1;
            p.y += pivot.w*span*span*(.96*sin(stroke) - .27 + .21*dart) - .11*p.z;
            p.z += .33*smoothstep(.84, 2.28, -position.x)*sin(t*2.1+position.x);
            p.y += .22*sin(a*2.) + dart*mix(-1.6, 1.27, smoothstep(.14, 1.5, flee.y));
            silvery = .28;
          } else {
            p.z += (.15 + .1*dart)*sin(beat)*(-pigment.a-1.);
            p.y += .09*cos(beat*.5) - dart;
            p.xz *= 1. + .24*dart;
          }
        } else {
          float surge = sin(dot(tide, vec2(t, origin.z)));
          p.xz += pigment.a*pigment.a * pivot.w *
            vec2(.5*surge + .27*sin(phase+t+position.y), .28*cos(t*.7-position.x));
          p.z *= .92 + .24*sin(phase);
          p.y *= .89 + .11*cos(phase*1.47 + position.x);
          p.x += pivot.w*.11*sin(phase + 2.*position.y + 3.3*position.z);
        }
        p.xz = mat2(cos(a), sin(a), -sin(a), cos(a))*p.xz;
        wp = origin + presence * p;
        dye = pigment.rgb * mix(vec3(1.07,.6,.6), vec3(.65,1.,1.2), .5+.5*cos(phase*2.));
        gl_Position = projectionMatrix * viewMatrix * vec4(wp,1.);
      }
    `,
    fragmentShader: optics.reefOptics + /* glsl */ `
      uniform vec3 sun;
      varying vec3 dye, skin;
      varying float silvery;
      void main() {
        vec3 N = normalize(cross(dFdx(wp), dFdy(wp)));
        vec3 V = cameraPosition - wp;
        float d = max(.001, length(V));
        V /= d;
        float lamp = max(0., dot(N, sun));
        float swim = caustic(wp.xz + .32*wp.y);
        vec2 strata = vec2(wp.x+.43*wp.z,wp.y+.32*wp.z);
        // Small dorsal spots stay on the moving skin, while wave light
        // travels across it in world space.
        bool kite = silvery > .1 && silvery < .5;
        if (kite) strata = skin.xz;
        vec4 mineral = texture2D(uCausticsTex, .26*strata);
        vec4 grains = texture2D(uCausticsTex, strata*1.73+mineral.ga*.053);
        float pore = smoothstep(.09,.52,grains.g+.38*grains.r);
        float layer = sin(strata.y*59.+6.*mineral.a+3.*grains.a);
        float detail = (1.-smoothstep(.035,.13,fwidth(strata.y))) * (1.-silvery);
        vec3 light = dye*(.51+.47*lamp+.24*N.y+swim*.66);
        light *= mix(.63+.53*mineral.a+.21*mineral.g, 1., silvery);
        light *= 1.+detail*(.53*(pore-.56)+.085*layer+.14*(grains.a-.5));
        if (kite) {
          vec2 tile = mat2(7.,4.,-4.,7.)*skin.xz;
          vec2 cell = floor(tile);
          vec2 seed = fract(cell*vec2(.1031,.1317));
          float jitter = fract(52.17*seed.x*(seed.y+.35));
          vec2 uv = fract(tile)-vec2(.27+.46*jitter, .29+.42*fract(9.81*jitter));
          float spot = (1.-smoothstep(.07,.21,length(uv))) * smoothstep(.4,.7,jitter);
          float fade = 1.-smoothstep(.8,1.42,abs(skin.x));
          light += vec3(.26,.61,.53)*spot*fade*smoothstep(.005,.046,skin.y)
            * (1.-smoothstep(5.,18.,d));
        }
        float glint = pow(max(0.,dot(reflect(-sun, N), V)), 19.);
        light += vec3(.48,.89,1.)*(.055+.65*silvery)*glint;
        light *= exp(-max(0.,surface-wp.y)*vec3(.028,.017,.013));
        gl_FragColor = vec4(min(scatter(light,d),vec3(.94)),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Pelagia's coral colonies live in world coordinates. Restamp the small
 * instance buffers on cell crossings, never build geometry during a dive. */
export function pelagiaReef(
  root: THREE.Group, terrain: TerrainField, seabed: ReturnType<typeof groundProbe>,
  optics: ReturnType<typeof depthOptics>
) {
  const material = reefMaterial(optics);
  const tables = new Colony();
  const tubes = new Colony();
  const schools = new Colony();
  const kites = new Colony();
  const grass = new Colony();
  tables.tables();
  tubes.sponges();
  grass.knoll();
  grass.grass();
  schools.school();
  kites.ray();
  const coral = tables.layer(material, 'Table coral', 3.95);
  const sponge = tubes.layer(material, 'Barrel sponges', 3.95);
  const fish = schools.layer(material, 'Silver shoals', 7, SLOTS, 7);
  const fringe = grass.layer(material, 'Eelgrass', 6, SLOTS * 3);
  const rays = kites.layer(material, 'Kite rays', 3, SLOTS, 9);
  const layers = [coral, sponge, fish, fringe, rays];
  const shelf = reefShelf(optics);
  const view = new THREE.Frustum(), matrix = new THREE.Matrix4(), eye = new THREE.Vector3();
  for (const layer of layers) root.add(layer.mesh);
  let cx = Infinity, cz = Infinity;
  const seed = terrain.config.seed;
  return {
    dispose() {
      material.dispose();
      shelf.texture.dispose();
    },
    select(camera: THREE.Camera) {
      view.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      eye.setFromMatrixPosition(camera.matrixWorld);
      for (const layer of layers) layer.select(view, eye);
    },
    update(pos: Vec3) {
      const u = Math.floor(pos.x / SPACING), v = Math.floor(pos.z / SPACING);
      if (u === cx && v === cz) return;
      cx = u;
      cz = v;
      shelf.clear(cx, cz);
      for (const layer of layers) layer.reset();
      for (let i = u - HALO; i <= u + HALO; i++) {
        for (let j = v - HALO; j <= v + HALO; j++) {
          const habitat = patchRandom(i, j, seed);
          const shoal = Math.sin(i * .81 + j * .33) * Math.cos(j * .64 - i * .29);
          if (habitat < .42 + .36*shoal) continue;
          const x = (i + .14 + .72 * patchRandom(i, j, seed + 1)) * SPACING;
          const z = (j + .14 + .72 * patchRandom(i, j, seed + 2)) * SPACING;
          const ground = seabed?.(x, z);
          const y = ground?.y ?? terrain.heightAt(x, z);
          const surface = terrain.waterHeightAt(x, z);
          const depth = surface - y;
          if (depth < 3 || depth > 72) continue;
          const size = patchRandom(i, j, seed + 3);
          const slope = ground ? Math.hypot(ground.dx, ground.dz) : 0;
          if (depth > 7 && habitat > .79) {
            const swimY = surface - Math.min(.62*depth, 4 + 14.8*size);
            fish.add(x, swimY, z, .83 + .57*size);
          }
          // Leave enough water for the full turning circle above the reef.
          // Only check its rim when changing cells on a potential deep site.
          if (depth > 16 && patchRandom(i, j, seed + 6) > .86) {
            const swimY = surface - Math.min(depth * .42, 4.7 + 7*size);
            let clear = true;
            for (let k = 0; k < 8 && clear; k++) {
              const a = k * (TAU/8);
              const rx = x + 8 * Math.cos(a), rz = z + 8 * Math.sin(a);
              clear = swimY > (seabed?.(rx,rz)?.y ?? terrain.heightAt(rx,rz)) + 8;
            }
            if (clear) rays.add(x, swimY, z, .91 + size*.38);
          }
          if (slope > .65) continue;
          const scale = Math.min(.71 + 1.46*size, (depth - 1.6) / 3);
          const colony = habitat < .71 ? coral : sponge;
          colony.add(x, y, z, scale);
          shelf.mark(x, z, scale);
          // Loose satellites collect on one side of a head. Each sits on
          // its own patch of rock even where the seabed is sloping.
          const count = size < .17 ? 1 : size < .62 ? 2 : 3;
          for (let n = 0; n < count; n++) {
            const a = TAU * patchRandom(i, j, seed + 4) + n * 1.13;
            const fx = x + scale * (3.3 + n*.55) * Math.sin(a);
            const fz = z + scale * (3.16 + n*.51) * Math.cos(a);
            const p = seabed?.(fx, fz);
            const fy = p?.y ?? terrain.heightAt(fx, fz);
            if ((p && Math.hypot(p.dx, p.dz) > .63) || Math.abs(fy - y) > 2) continue;
            const r = Math.min(scale * (.74 - n * .18), (surface - fy - 1.5) / 4.5);
            if (r > .18) {
              fringe.add(fx, fy, fz, r);
              shelf.mark(fx, fz, r);
            }
          }
        }
      }
      shelf.texture.needsUpdate = true;
    },
  };
}

// Half-metre texels in a world-aligned window. Ground contact and loose
// shells are two independent channels, sampled once by the existing floor.
function reefShelf(optics: ReturnType<typeof depthOptics>) {
  const metres = SPACING * (HALO * 2 + 1);
  const span = metres * 2;
  const uv = new THREE.Vector3(0, 0, 1 / metres);
  const pixels = new Uint8Array(span * span * 2);
  const texture = new THREE.DataTexture(pixels, span, span, THREE.RGFormat);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  optics.floor.defines.REEF_SHELF = 1;
  optics.floor.uniforms.uReefShelf = { value: texture };
  optics.floor.uniforms.uShelfUV = { value: uv };
  const sun = optics.uniforms.sun.value;
  return {
    texture,
    clear(i: number, j: number) {
      uv.x = (i - HALO) * SPACING;
      uv.y = (j - HALO) * SPACING;
      pixels.fill(0);
    },
    mark(x: number, z: number, scale: number) {
      const u = (x - uv.x) * 2 - .5, v = (z - uv.y) * 2 - .5;
      const r = scale * 11;
      const right = Math.min(span - 1, Math.ceil(u + r));
      const end = Math.min(span - 1, Math.ceil(v + r));
      const inv = 1 / (2 * scale);
      for (let j = Math.max(0, Math.floor(v - r)); j <= end; j++) {
        const dz = (j - v) * inv + .86 * sun.z;
        for (let i = Math.max(0, Math.floor(u - r)); i <= right; i++) {
          const dx = (i - u) * inv + .86 * sun.x;
          const d2 = dx * dx + dz * dz;
          const edge = d2 + 2.4 * (patchRandom(i + 2*uv.x, j + 2*uv.y, 41) - .5);
          const k = (j * span + i) * 2;
          pixels[k] = Math.max(pixels[k], Math.min(255, (1.07 - edge * .114) * 255));
          pixels[k+1] = Math.max(pixels[k+1], Math.min(255, (1.28 - edge * .061 - .04*dx*dz) * 255));
        }
      }
    },
  };
}
