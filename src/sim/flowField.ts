import { waveContact } from './depths';
import {
  createOrographicWaveResult,
  evalOrographicWave,
  type OrographicWaveResult,
} from './atmosphereDynamics';
import type { ClimateField } from './climate';
import type { GravityField } from './gravity';
import {
  clamp,
  vAdd,
  vCross,
  vDot,
  vLen,
  vLenSq,
  vScale,
  vSub,
  vec3,
  type Vec3,
} from './math';
import type { TerrainField, TerrainSample } from './terrain';
import type {
  FlowSample,
  ShearLayerDef,
  ThermalColumnDef,
  VortexSegment,
} from './types';

export interface WeatherDirective {
  kind: 'calm' | 'shear_surge' | 'thermal_bloom' | 'vortex_street';
  intensity: number; // 0..1
  targetX: number;
  targetY: number;
  targetZ: number;
  expiresAt: number;
}

const RHO_SEA_LEVEL = 1.225; // kg/m^3
const SCALE_HEIGHT = 8500; // m
const MAX_SEGMENTS_PER_CRAFT = 48;
const HASH_CELL_SIZE = 70; // meters

export class FlowField {
  public shearLayers: ShearLayerDef[] = [];
  public thermals: ThermalColumnDef[] = [];
  public segments: VortexSegment[] = [];
  public skylabEnabled = false;
  public skylabOrigin: Vec3 = vec3(-1200, 720, -900);
  public skylabDir: Vec3 = vec3(0.76, -0.18, 0.62); // normalized in constructor/setup
  public skylabProgress = 0;
  public weatherDirective: WeatherDirective = {
    kind: 'calm',
    intensity: 0,
    targetX: 0,
    targetY: 220,
    targetZ: 0,
    expiresAt: 0,
  };

  private nextSegmentId = 1;
  private spatialHash = new Map<number | string, VortexSegment[]>();
  private hashDirty = true;
  private readonly _waveScratch: OrographicWaveResult = createOrographicWaveResult();
  private readonly midpoint = vec3();
  private readonly advection = vec3();

  public reset(
    shearLayers: ShearLayerDef[],
    thermals: ThermalColumnDef[],
    skylabEnabled = false
  ): void {
    this.shearLayers = shearLayers.map((s) => ({
      ...s,
      upperWind: { ...s.upperWind },
      lowerWind: { ...s.lowerWind },
    }));
    this.thermals = thermals.map((t) => ({ ...t }));
    this.segments = [];
    this.skylabEnabled = skylabEnabled;
    this.skylabProgress = 0;
    this.weatherDirective = {
      kind: 'calm',
      intensity: 0,
      targetX: 0,
      targetY: 220,
      targetZ: 0,
      expiresAt: 0,
    };
    this.hashDirty = true;
  }

  public applyWeatherDirective(directive: WeatherDirective): void {
    this.weatherDirective = { ...directive };
    if (directive.kind === 'vortex_street') {
      // Spawn a stylized Kármán vortex street of alternating neon rings ahead of target
      for (let i = 0; i < 4; i++) {
        const side = i % 2 === 0 ? 1 : -1;
        const center = vec3(
          directive.targetX + side * 26,
          directive.targetY + (i - 1.5) * 14,
          directive.targetZ - i * 48
        );
        this.spawnSculptedRing(
          'weather_director',
          center,
          vec3(0, 0, 1),
          14 + directive.intensity * 8,
          side * (55 + directive.intensity * 45)
        );
      }
    }
  }

  /**
   * Standard exponential atmosphere density at altitude y (m).
   */
  public airDensity(altitudeY: number): number {
    const h = Math.max(0, altitudeY);
    return RHO_SEA_LEVEL * Math.exp(-h / SCALE_HEIGHT);
  }

  /**
   * Emit a trailing Lamb-Oseen wingtip vortex segment.
   * Positive gamma on right wingtip produces outboard (+X) upwash and inboard (-X) downwash.
   */
  public emitVortexSegment(
    ownerId: string,
    p0: Vec3,
    p1: Vec3,
    gamma: number,
    coreRadius = 1.8,
    maxAge = 14
  ): void {
    if (Math.abs(gamma) < 2.0) return;
    if (vLenSq(vSub(p1, p0)) < 1.0) return;

    this.segments.push({
      id: this.nextSegmentId++,
      ownerId,
      p0: { ...p0 },
      p1: { ...p1 },
      gamma,
      coreRadius,
      age: 0,
      maxAge,
      isRing: false,
    });

    // Enforce per-aircraft segment cap for O(1) predictable performance
    let count = 0;
    for (let i = this.segments.length - 1; i >= 0; i--) {
      if (this.segments[i].ownerId === ownerId) {
        count++;
        if (count > MAX_SEGMENTS_PER_CRAFT) {
          this.segments.splice(i, 1);
          break;
        }
      }
    }
    this.hashDirty = true;
  }

  /**
   * Spawn a sculpted neon vortex ring (T3 Stardust signature verb or Crow-pinched ring / Weather Director).
   */
  public spawnSculptedRing(
    ownerId: string,
    center: Vec3,
    normal: Vec3,
    ringRadius: number,
    gamma: number
  ): void {
    // Represent a vortex ring using 4 polygonal Biot-Savart chords around the ring circumference
    const nLen = vLen(normal) || 1;
    const n = vScale(normal, 1 / nLen);
    const ref = Math.abs(n.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0);
    const u = vCross(ref, n);
    const uLen = vLen(u) || 1;
    const uHat = vScale(u, 1 / uLen);
    const vHat = vCross(n, uHat);

    const sides = 4;
    const pts: Vec3[] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      const c = Math.cos(a) * ringRadius;
      const s = Math.sin(a) * ringRadius;
      pts.push(
        vec3(
          center.x + uHat.x * c + vHat.x * s,
          center.y + uHat.y * c + vHat.y * s,
          center.z + uHat.z * c + vHat.z * s
        )
      );
    }

    for (let i = 0; i < sides; i++) {
      const p0 = pts[i];
      const p1 = pts[(i + 1) % sides];
      this.segments.push({
        id: this.nextSegmentId++,
        ownerId,
        p0,
        p1,
        gamma,
        coreRadius: 2.6,
        age: 0,
        maxAge: 12,
        isRing: true,
        ringCenter: { ...center },
        ringNormal: n,
        ringRadius,
      });
    }
    this.hashDirty = true;
  }

  /**
   * Advance Sarpkaya viscous core diffusion, circulation decay, ambient advection, and Crow pinching.
   */
  public step(dt: number, simTime: number): void {
    const nuEff = 0.65; // Effective turbulent eddy viscosity (m^2/s)
    const decayTau = 11.5; // Sarpkaya decay timescale (s)
    const decay = Math.exp(-dt / decayTau);

    for (let i = this.segments.length - 1; i >= 0; i--) {
      const seg = this.segments[i];
      seg.age += dt;
      if (seg.age >= seg.maxAge || Math.abs(seg.gamma) < 1.2) {
        this.segments.splice(i, 1);
        continue;
      }

      // Viscous core growth: r_c(t) = sqrt(r_c0^2 + 4 * nu * dt)
      seg.coreRadius = Math.sqrt(seg.coreRadius * seg.coreRadius + 4 * nuEff * dt);
      // Circulation decay
      seg.gamma *= decay;

      // Gently advect vortex endpoints with ambient wind (excluding self-wake)
      const mid = this.midpoint;
      mid.x = 0.5 * (seg.p0.x + seg.p1.x);
      mid.y = 0.5 * (seg.p0.y + seg.p1.y);
      mid.z = 0.5 * (seg.p0.z + seg.p1.z);
      const adv = this.sampleAmbientWindInto(mid, simTime, this.advection);
      adv.x *= dt * 0.35;
      adv.y *= dt * 0.35;
      adv.z *= dt * 0.35;
      // Wake settles slowly downward via mutual induction
      adv.y -= 0.45 * dt;
      seg.p0.x += adv.x;
      seg.p0.y += adv.y;
      seg.p0.z += adv.z;
      seg.p1.x += adv.x;
      seg.p1.y += adv.y;
      seg.p1.z += adv.z;

      // Crow instability: mature segments gently undulate & flag for neon ring visualization
      if (!seg.isRing && seg.age > 5.5) {
        seg.isRing = true;
        seg.ringCenter = { ...mid };
        seg.ringNormal = vec3(0, 0, 1);
        seg.ringRadius = clamp(seg.coreRadius * 2.1, 4, 14);
      }
    }

    if (this.skylabEnabled) {
      this.skylabProgress = Math.min(1, this.skylabProgress + dt * 0.012);
    }

    this.hashDirty = true;
  }

  private cellKey(cx: number, cy: number, cz: number): number | string {
    // Pack the common 70 m grid into 30 bits. Preserve exact coordinates
    // beyond ±35 km without wrapping a distant wake onto the local grid.
    if (cx >= -512 && cx < 512 && cy >= -512 && cy < 512 && cz >= -512 && cz < 512) {
      return (cx * 1024 + cy) * 1024 + cz;
    }
    return `${cx},${cy},${cz}`;
  }

  private rebuildSpatialHash(): void {
    this.spatialHash.clear();
    for (const seg of this.segments) {
      const mx = 0.5 * (seg.p0.x + seg.p1.x);
      const my = 0.5 * (seg.p0.y + seg.p1.y);
      const mz = 0.5 * (seg.p0.z + seg.p1.z);
      const cx = Math.floor(mx / HASH_CELL_SIZE);
      const cy = Math.floor(my / HASH_CELL_SIZE);
      const cz = Math.floor(mz / HASH_CELL_SIZE);
      const key = this.cellKey(cx, cy, cz);
      let bucket = this.spatialHash.get(key);
      if (!bucket) {
        bucket = [];
        this.spatialHash.set(key, bucket);
      }
      bucket.push(seg);
    }
    this.hashDirty = false;
  }

  /**
   * Sample ambient atmospheric flow (shear floors + thermal plumes + Skylab wake + Weather Director)
   * without wake vortex induction.
   */
  public sampleAmbientWind(pos: Vec3, simTime: number): Vec3 {
    return this.sampleAmbientWindInto(pos, simTime, vec3(0, 0, 0));
  }

  /**
   * Zero-allocation variant of `sampleAmbientWind` writing directly into `out`.
   */
  public sampleAmbientWindInto(pos: Vec3, simTime: number, out: Vec3): Vec3 {
    let vx = 0;
    let vy = 0;
    let vz = 0;

    const surgeMult =
      this.weatherDirective.kind === 'shear_surge' && simTime < this.weatherDirective.expiresAt
        ? 1 + 0.55 * this.weatherDirective.intensity
        : 1;

    // 1. Disco Dance-Floor Shear Layers (smooth tanh transition for real dynamic soaring!)
    for (const layer of this.shearLayers) {
      const dx = pos.x - layer.centerX;
      const dz = pos.z - layer.centerZ;
      const r2 = dx * dx + dz * dz;
      const maxR = layer.radius * 1.45;
      if (r2 > maxR * maxR) continue;

      // A finite train of standing billows in a mountain shear layer.
      // Streamfunction psi = U/k (sin(kz) - 1) exp(-(x²/L² + y²/H²)/2).
      // (d psi/dz, -d psi/dy) gives upflow, sink and return flow with
      // zero divergence and zero velocity at both ends of the train.
      const wave = layer.billows;
      if (wave) {
        const distance = pos.z - wave.crestZ;
        if (distance <= 0.25 * wave.wavelength && distance >= -2.75 * wave.wavelength) {
          const k = 2 * Math.PI / wave.wavelength;
          const h = (pos.y - layer.altitude) / wave.depth;
          const u = wave.peak * Math.exp(-0.5 * (h * h + (dx / wave.span) ** 2));
          vy += u * Math.cos(k * distance);
          vz += u * (Math.sin(k * distance) - 1) * h / (k * wave.depth);
        }
      }

      const radialFade = clamp(1 - Math.sqrt(r2) / maxR, 0, 1);
      const smoothFade = radialFade * radialFade * (3 - 2 * radialFade);
      const s = Math.tanh((pos.y - layer.altitude) / Math.max(1, layer.thickness));
      const t = 0.5 * (s + 1); // 0 below layer, 1 above layer

      vx += (layer.lowerWind.x + (layer.upperWind.x - layer.lowerWind.x) * t) * smoothFade * surgeMult;
      vy += (layer.lowerWind.y + (layer.upperWind.y - layer.lowerWind.y) * t) * smoothFade * surgeMult;
      vz += (layer.lowerWind.z + (layer.upperWind.z - layer.lowerWind.z) * t) * smoothFade * surgeMult;
    }

    // 2. Rising Mirror-Ball Thermal Columns (Gaussian updraft + subtle continuity swirl)
    const bloomMult =
      this.weatherDirective.kind === 'thermal_bloom' && simTime < this.weatherDirective.expiresAt
        ? 1 + 0.65 * this.weatherDirective.intensity
        : 1;

    for (const th of this.thermals) {
      if (pos.y < th.baseY - 40 || pos.y > th.topY + 40) continue;
      const dx = pos.x - th.x;
      const dz = pos.z - th.z;
      const r2 = dx * dx + dz * dz;
      const invR2 = 1 / (th.radius * th.radius);
      const radial = Math.exp(-r2 * invR2);
      if (radial < 0.01) continue;

      const hNorm = clamp((pos.y - th.baseY) / Math.max(1, th.topY - th.baseY), 0, 1);
      const verticalEnv = Math.sin(hNorm * Math.PI); // peaks mid-column, 0 at base/cap
      vy += th.peakUpdraft * radial * verticalEnv * bloomMult;
      // Gentle cyclonic shimmer
      vx += (-dz / (th.radius + 1)) * 2.2 * radial * verticalEnv;
      vz += (dx / (th.radius + 1)) * 2.2 * radial * verticalEnv;
    }

    // 3. Skylab 1979 Hypersonic Wake Corridor (intense sweeping diagonal shear & lift tube, strictly zero-GC scalar math!)
    if (this.skylabEnabled) {
      const dx = pos.x - this.skylabOrigin.x;
      const dy = pos.y - this.skylabOrigin.y;
      const dz = pos.z - this.skylabOrigin.z;
      const dirLen = Math.hypot(this.skylabDir.x, this.skylabDir.y, this.skylabDir.z) || 1;
      const invDir = 1 / dirLen;
      const dirX = this.skylabDir.x * invDir;
      const dirY = this.skylabDir.y * invDir;
      const dirZ = this.skylabDir.z * invDir;
      const along = dx * dirX + dy * dirY + dz * dirZ;
      if (along > -200 && along < 3600) {
        const perpX = dx - dirX * along;
        const perpY = dy - dirY * along;
        const perpZ = dz - dirZ * along;
        const dist = Math.hypot(perpX, perpY, perpZ);
        if (dist < 140) {
          const coreFalloff = Math.exp(-(dist * dist) / (55 * 55));
          // Tangential swirl = dir x perp, normalized by dist
          const tangX = dirY * perpZ - dirZ * perpY;
          const tangY = dirZ * perpX - dirX * perpZ;
          const tangZ = dirX * perpY - dirY * perpX;
          let tnX = 0;
          let tnY = 1;
          let tnZ = 0;
          if (dist > 0.5) {
            const invDist = 1 / dist;
            tnX = tangX * invDist;
            tnY = tangY * invDist;
            tnZ = tangZ * invDist;
          }
          vx += (dirX * 24 + tnX * 18) * coreFalloff;
          vy += (dirY * 24 + tnY * 18 + 6) * coreFalloff;
          vz += (dirZ * 24 + tnZ * 18) * coreFalloff;
        }
      }
    }

    out.x = vx;
    out.y = vy;
    out.z = vz;
    return out;
  }

  /**
   * Sample total 3D flow field including Biot-Savart Lamb-Oseen wake vortex induction.
   * @param excludeOwnerId Optional craft ID to skip its own freshly-shed segments (< 0.45s old) so it doesn't self-roll on emission.
   */
  public sample(
    pos: Vec3,
    simTime: number,
    excludeOwnerId?: string,
    terrain?: TerrainField,
    gravity?: GravityField,
    climate?: ClimateField
  ): FlowSample {
    let vel = this.sampleAmbientWind(pos, simTime);
    let density = gravity?.airDensity(pos.y) ?? this.airDensity(pos.y);

    let turbulence = 0;
    let shearProximity = 0;
    let shearDeltaU = 0;
    let thermalUpdraft = 0;
    let foreignWake: Vec3 | undefined;
    let wakeUpwash = 0;
    let wakeCoreHazard = 0;
    let wakeOwnerId: string | null = null;
    let maxWakeEffect = 0;
    let ridgeLift = 0;
    let leeSink = 0;
    let rotorTurbulence = 0;
    let venturiBoost = 0;
    let terrainAgl: number | undefined;
    let ts: TerrainSample | undefined;

    if (terrain) {
      ts = terrain.sample(pos);
      waveContact(terrain, pos, ts, simTime);
      terrainAgl = ts.agl;
      if (terrain.config.maxRelief > 0) {
        // Canyon Venturi Acceleration (Continuity A1*V1 = A2*V2)
        if (ts.venturiFactor > 0.05) {
          const mult = 1 + ts.venturiFactor * 0.55;
          const hSpeed = Math.hypot(vel.x, vel.z);
          const minBreeze = 10 * ts.venturiFactor;
          if (hSpeed > 0.25) {
            const targetSpeed = Math.max(hSpeed * mult, minBreeze);
            const scale = targetSpeed / hSpeed;
            vel.x *= scale;
            vel.z *= scale;
          } else {
            vel.z += minBreeze;
          }
          venturiBoost = ts.venturiFactor;
        }

        // Orographic Ridge Lift, Leeward Mountain-Wave Sink & Trapped Hydraulic Rotor Turbulence
        const wave = evalOrographicWave(
          this._waveScratch,
          vel.x,
          vel.z,
          ts.slopeGradX,
          ts.slopeGradZ,
          ts.agl,
          ts.ridgeIntensity,
          pos.x,
          pos.z,
          simTime
        );
        ridgeLift = wave.ridgeLift;
        leeSink = wave.leeSink;
        rotorTurbulence = wave.rotorTurbulence;
        vel.x += wave.velX;
        vel.y += wave.velY;
        vel.z += wave.velZ;
        turbulence = Math.max(turbulence, wave.rotorTurbulence);
      }
    }

    if (climate) {
      const agl = ts ? ts.agl : Math.max(0, pos.y);
      const overWater = ts ? ts.overWater : false;
      const cSample = climate.sample(pos, agl, overWater, simTime);
      const planetDensityRatio = gravity ? gravity.system.seaLevelDensity / RHO_SEA_LEVEL : 1;
      density = cSample.airDensityKgM3 * planetDensityRatio;

      // Waterfall Outflow & Mist Downdraft (driven by unified climate.config.waterfalls)
      vel = vAdd(vel, cSample.waterfallOutflow);
      turbulence = Math.max(
        turbulence,
        cSample.waterfallProximity * 0.45,
        cSample.inCloudFactor * 0.28
      );

      // Convective Cumulus Buoyancy Updraft Cores & Perimeter Entrainment inside Clouds
      if (cSample.inCloudFactor > 0.15) {
        const cloudFrac = clamp((cSample.inCloudFactor - 0.15) / 0.85, 0, 1);
        const cloudSpan = Math.max(20, climate.config.cloudTopY - climate.config.cloudBaseY);
        const relH = clamp((pos.y - climate.config.cloudBaseY) / cloudSpan, 0, 1);
        // Buoyancy peaks in the warm lower-to-mid convective core and tapers near the capping top
        const vertProfile = Math.sin(clamp(relH * 0.84 + 0.14, 0.05, 0.98) * Math.PI);
        // Coherent 3D convective cell phase: rising warm cores + mild subsiding perimeter downdrafts
        const cellPhase =
          Math.sin((pos.x + simTime * 4.0) * 0.014) *
          Math.cos((pos.z + simTime * 2.5) * 0.014);
        const coreBias = (cSample.inCloudFactor - 0.3) * 1.48;
        const thermalStrength =
          climate.config.id === 'tropical_jungle'
            ? 8.0
            : climate.config.id === 'arid_desert'
              ? 7.2
              : 5.8;
        const cloudBuoyancy = clamp(
          (coreBias + 0.32 * cellPhase) *
            thermalStrength *
            (0.45 + 0.55 * vertProfile) *
            (0.42 + 0.58 * cloudFrac),
          -4.2,
          8.8
        );
        vel.y += cloudBuoyancy;
        if (cloudBuoyancy > 0) {
          thermalUpdraft = Math.max(thermalUpdraft, cloudBuoyancy);
        }

        // Mild coherent in-cloud lateral shear gusts & convective turbulence
        const gustX = Math.sin((pos.z + simTime * 9.0) * 0.024 + pos.y * 0.018) * 2.2 * cloudFrac;
        const gustZ = Math.cos((pos.x - simTime * 7.5) * 0.024 + pos.y * 0.018) * 2.2 * cloudFrac;
        vel.x += gustX;
        vel.z += gustZ;
        turbulence = Math.max(turbulence, clamp(0.14 + cloudFrac * 0.34, 0, 0.52));
      }
    }

    // Evaluate nearest shear-layer boundary telemetry
    for (const layer of this.shearLayers) {
      const dx = pos.x - layer.centerX;
      const dz = pos.z - layer.centerZ;
      if (dx * dx + dz * dz > layer.radius * layer.radius * 1.44) continue;
      const dy = Math.abs(pos.y - layer.altitude);
      const prox = Math.exp(-(dy * dy) / (layer.thickness * layer.thickness * 3.2));
      if (prox > shearProximity) {
        shearProximity = prox;
        shearDeltaU = vLen(vSub(layer.upperWind, layer.lowerWind));
      }
      // Subtle shear-layer boundary turbulence
      turbulence = Math.max(turbulence, prox * 0.22);
    }

    // Evaluate thermal updraft telemetry (and arid desert / volcanic caldera convective swirl amplification)
    const isAridDesert = climate?.config.id === 'arid_desert';
    const isVolcanicCaldera = climate?.config.id === 'volcanic_caldera';
    const isSuperheated = isAridDesert || isVolcanicCaldera;
    for (const th of this.thermals) {
      if (pos.y < th.baseY || pos.y > th.topY) continue;
      const dx = pos.x - th.x;
      const dz = pos.z - th.z;
      const r2 = dx * dx + dz * dz;
      const radial = Math.exp(-r2 / (th.radius * th.radius));
      if (radial > 0.05) {
        const hNorm = clamp((pos.y - th.baseY) / Math.max(1, th.topY - th.baseY), 0, 1);
        const verticalEnv = Math.sin(hNorm * Math.PI);
        let colUpdraft = th.peakUpdraft * radial * verticalEnv;
        if (isSuperheated) {
          // Strengthen thermal convective swirl & updraft over superheated desert sand or geothermal caldera
          const swirlGain = isVolcanicCaldera ? 1.35 : 1.15;
          const updraftBoost = isVolcanicCaldera ? 0.2 : 0.16;
          vel.x += (-dz / (th.radius + 1)) * swirlGain * radial * verticalEnv;
          vel.z += (dx / (th.radius + 1)) * swirlGain * radial * verticalEnv;
          vel.y += updraftBoost * colUpdraft;
          colUpdraft *= 1 + updraftBoost;
        }
        thermalUpdraft = Math.max(thermalUpdraft, colUpdraft);
      }
    }

    // Spatial-hashed Biot-Savart Lamb-Oseen wake evaluation
    if (this.segments.length > 0) {
      if (this.hashDirty) this.rebuildSpatialHash();

      const cx = Math.floor(pos.x / HASH_CELL_SIZE);
      const cy = Math.floor(pos.y / HASH_CELL_SIZE);
      const cz = Math.floor(pos.z / HASH_CELL_SIZE);

      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          for (let oz = -1; oz <= 1; oz++) {
            const bucket = this.spatialHash.get(this.cellKey(cx + ox, cy + oy, cz + oz));
            if (!bucket) continue;

            for (const seg of bucket) {
              // Ignore own freshly shed wake to avoid numerical self-singularity
              if (excludeOwnerId && seg.ownerId === excludeOwnerId && seg.age < 0.65) {
                continue;
              }

              const r1 = vSub(pos, seg.p0);
              const r2 = vSub(pos, seg.p1);
              const r1Len = vLen(r1);
              const r2Len = vLen(r2);
              if (r1Len < 0.05 || r2Len < 0.05 || r1Len > 120) continue;

              const L = vSub(seg.p1, seg.p0);
              const L2 = vLenSq(L);
              if (L2 < 1e-4) continue;

              const cross = vCross(r1, r2);
              const crossSq = vLenSq(cross);
              const h2 = crossSq / L2; // perpendicular distance squared to filament axis
              const rc2 = seg.coreRadius * seg.coreRadius;

              // Check axial projection so distant endpoints don't create bogus core hazard
              const tProj = clamp(vDot(r1, L) / L2, 0, 1);
              const closestX = seg.p0.x + L.x * tProj;
              const closestY = seg.p0.y + L.y * tProj;
              const closestZ = seg.p0.z + L.z * tProj;
              const distClosest2 =
                (pos.x - closestX) ** 2 + (pos.y - closestY) ** 2 + (pos.z - closestZ) ** 2;

              if (distClosest2 > 85 * 85) continue;

              // Lamb-Oseen smooth viscous core cutoff: 1 - exp(-h^2 / r_c^2)
              const lambOseen = 1 - Math.exp(-h2 / Math.max(0.25, rc2));
              const cosTerm =
                (L.x * (r1.x / r1Len - r2.x / r2Len) +
                  L.y * (r1.y / r1Len - r2.y / r2Len) +
                  L.z * (r1.z / r1Len - r2.z / r2Len));

              const coeff = (seg.gamma / (4 * Math.PI)) * (lambOseen / (crossSq + 1e-5)) * cosTerm;
              // Clamp maximum induced speed to physically realistic peak swirl (~42 m/s)
              const indX = clamp(cross.x * coeff, -42, 42);
              const indY = clamp(cross.y * coeff, -42, 42);
              const indZ = clamp(cross.z * coeff, -42, 42);

              vel.x += indX;
              vel.y += indY;
              vel.z += indZ;

              // In a two-ship flight this is the other pilot's contribution.
              // Include opposing filaments, even inside the hazardous core.
              if (excludeOwnerId && seg.ownerId !== excludeOwnerId && !seg.isRing) {
                foreignWake ??= vec3();
                foreignWake.x += indX;
                foreignWake.y += indY;
                foreignWake.z += indZ;
              }

              const indMag = Math.hypot(indX, indY, indZ);
              const distClosest = Math.sqrt(distClosest2);
              const coreRatio = distClosest / Math.max(1.0, seg.coreRadius);

              // Inside core (< 1.8 * r_c): violent turbulent roll hazard!
              if (coreRatio < 2.2) {
                const hazard = clamp((1 - coreRatio / 2.2) * (Math.abs(seg.gamma) / 70), 0, 1);
                if (hazard > wakeCoreHazard) {
                  wakeCoreHazard = hazard;
                }
                turbulence = Math.max(turbulence, hazard * 0.95);
              } else if (indY > 0.8 && coreRatio < 6.5) {
                // Outboard of core with positive upward induction: goose-formation upwash harvest!
                wakeUpwash += indY;
              }

              if (indMag > maxWakeEffect) {
                maxWakeEffect = indMag;
                wakeOwnerId = seg.ownerId;
              }
            }
          }
        }
      }
    }

    return {
      velocity: vel,
      density,
      turbulence: clamp(turbulence, 0, 1),
      shearProximity: clamp(shearProximity, 0, 1),
      shearDeltaU,
      thermalUpdraft,
      foreignWake,
      wakeUpwash: clamp(wakeUpwash, 0, 28),
      wakeCoreHazard: clamp(wakeCoreHazard, 0, 1),
      wakeOwnerId,
      ridgeLift,
      leeSink,
      rotorTurbulence,
      venturiBoost,
      terrainAgl,
    };
  }
}
