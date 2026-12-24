import type { FlowField } from './flowField';
import { STANDARD_GRAVITY, type GravityField } from './gravity';
import {
  bodyAxes,
  clamp,
  vAdd,
  vCross,
  vLen,
  vScale,
  vSub,
  vec3,
  type Vec3,
} from './math';
import { spaceBlendForWorld, thinAtmosphere, type WorldAtmosphereProfile } from './passage';
import type { TerrainField } from './terrain';
import type { AircraftState, HarmonicDiscProjectile } from './types';

let nextDiscId = 1;

export function spawnHarmonicDisc(
  shooter: AircraftState,
  isBeatOverdrive: boolean
): HarmonicDiscProjectile {
  const axes = bodyAxes(shooter.quat);
  const overdrive = isBeatOverdrive || shooter.aero.laminarFlowScore > 0.82;
  const muzzleSpeed = overdrive ? 245 : 195;

  // Launch slightly ahead of nose so shooter never clips its own disc
  const pos = vAdd(shooter.pos, vScale(axes.forward, 6.5));
  const vel = vAdd(shooter.vel, vScale(axes.forward, muzzleSpeed));

  // Spin axis aligned with craft's dorsal normal (+Y_body), tilted slightly by roll rate -> authentic Magnus curve!
  // Banking right (+roll) curves the disc to the right; level flight carries a subtle baseline gyro spin so straight shots fly true.
  const spinTilt = clamp(-shooter.controls.roll * 0.45, -0.5, 0.5);
  const spinAxis = vAdd(axes.up, vScale(axes.right, spinTilt));
  const bankSin = -axes.right.y;
  const curveIntensity = clamp(Math.abs(shooter.controls.roll) * 0.85 + Math.abs(bankSin) * 0.65, 0.22, 1.0);
  const curveDir =
    Math.abs(shooter.controls.roll) > 0.05
      ? Math.sign(shooter.controls.roll)
      : Math.abs(bankSin) > 0.05
        ? Math.sign(bankSin)
        : 1;
  const capBoost = shooter.upgrades.harmonicCapacitor ? 1.25 : 1.0;
  const spinRate = (overdrive ? 36 : 25) * curveIntensity * -curveDir * capBoost;

  return {
    id: nextDiscId++,
    ownerId: shooter.id,
    pos,
    prevPos: { ...pos },
    vel,
    spinAxis,
    spinRate,
    radius: overdrive ? 3.2 : 2.5,
    age: 0,
    maxAge: overdrive ? 3.8 : 3.2,
    overdrive,
    harmonyImpact: (overdrive ? 19 : 12) * capBoost,
    torqueImpulse: (overdrive ? 1.15 : 0.72) * capBoost,
    trail: [{ ...pos }],
  };
}

export interface DiscStepResult {
  hits: Array<{
    disc: HarmonicDiscProjectile;
    target: AircraftState;
    wasTargetStalled: boolean;
  }>;
  terrainImpactPos?: Vec3;
}

/**
 * Step all Harmonic Toroid / Vinyl Plasma Discs INSIDE the 3D scientific fluid field:
 * - Real relative airspeed drag & wind-shear advection (bends across disco shear floors!)
 * - Real Magnus lateral force: a_M = C_M * rho * (omega_spin x v_rel)
 * - Biot-Savart wake vortex deflection
 * - Orbiting planetoid inverse-square gravitational slingshot curving & terrain impact detection
 * - Swept sphere-segment hit detection injecting real aerodynamic torque + separation shock!
 */
export function stepHarmonicDiscs(
  discs: HarmonicDiscProjectile[],
  aircraft: AircraftState[],
  field: FlowField,
  dt: number,
  simTime: number,
  gravity?: GravityField,
  terrain?: TerrainField,
  atmoProfile?: WorldAtmosphereProfile,
  expedition?: boolean
): DiscStepResult {
  const hits: DiscStepResult['hits'] = [];
  let terrainImpactPos: Vec3 | undefined;
  const dragCoeff = 0.0022;
  const magnusCoeff = 0.0028; // Tunes crisp, readable spinning-disc aerodynamic curve!

  for (let i = discs.length - 1; i >= 0; i--) {
    const disc = discs[i];
    disc.age += dt;
    if (disc.age >= disc.maxAge) {
      discs.splice(i, 1);
      continue;
    }

    disc.prevPos = { ...disc.pos };

    // Sample live 3D atmosphere + Biot-Savart vortices at disc position!
    const flow = field.sample(disc.pos, simTime, undefined, terrain, gravity);
    if (expedition && atmoProfile) {
      const dSpace = spaceBlendForWorld(disc.pos.y, atmoProfile);
      if (dSpace > 0) thinAtmosphere(flow, dSpace);
    }
    const vRel = vSub(disc.vel, flow.velocity);
    const speedRel = vLen(vRel);

    // 1. Aerodynamic drag + shear-wind entrainment (pulls disc into ambient jetstream/wake!)
    const dragAcc = vScale(vRel, -dragCoeff * speedRel * flow.density);
    const rhoNorm = clamp(flow.density / 1.225, 0, 2);
    const entrainmentAcc =
      rhoNorm === 0
        ? vec3(0, 0, 0)
        : vScale(vSub(flow.velocity, disc.vel), 0.14 * (1 + flow.shearProximity * 2.4) * rhoNorm);

    // 2. Aerodynamic Magnus Force: spin vector x relative velocity
    const omegaVec = vScale(disc.spinAxis, disc.spinRate);
    const magnusAcc = vScale(vCross(omegaVec, vRel), magnusCoeff * flow.density);

    // 3. Scaled composite planetary gravity + full un-attenuated orbiting-planetoid inverse-square acceleration
    let gravAcc = vec3(0, -2.2 + flow.thermalUpdraft * 0.45, 0);
    if (gravity) {
      const gSample = gravity.sample(disc.pos);
      const R = Math.max(1000, gravity.system.planetRadiusMeters);
      const h = Math.max(0, disc.pos.y);
      const altRatio = R / (R + h);
      const gPlanet = Math.max(0, gravity.system.surfaceGravity) * altRatio * altRatio;
      const planetLocalG = gPlanet / STANDARD_GRAVITY;

      const bodyAccelX = gSample.accel.x;
      const bodyAccelY = gSample.accel.y + gPlanet;
      const bodyAccelZ = gSample.accel.z;

      gravAcc = vec3(
        bodyAccelX * 2.4,
        -2.2 * planetLocalG + bodyAccelY * 2.4 + flow.thermalUpdraft * 0.45,
        bodyAccelZ * 2.4
      );
    }

    const acc = vAdd(vAdd(dragAcc, entrainmentAcc), vAdd(magnusAcc, gravAcc));
    disc.vel = vAdd(disc.vel, vScale(acc, dt));
    disc.pos = vAdd(disc.pos, vScale(disc.vel, dt));

    // Terrain impact check
    if (terrain && disc.pos.y <= terrain.heightAt(disc.pos.x, disc.pos.z) + 1.5) {
      terrainImpactPos = { ...disc.pos };
      discs.splice(i, 1);
      continue;
    }

    // Record compact visual ribbon trail (~20 points max)
    if (disc.trail.length === 0 || vLen(vSub(disc.pos, disc.trail[disc.trail.length - 1])) > 3.5) {
      disc.trail.push({ ...disc.pos });
      if (disc.trail.length > 22) disc.trail.shift();
    }

    // Swept segment-sphere hit check against all rival aircraft
    let hitFound = false;
    for (const target of aircraft) {
      if (target.id === disc.ownerId || target.decohered) continue;

      const hitRadius = target.wingspan * 0.66 + disc.radius;
      const seg = vSub(disc.pos, disc.prevPos);
      const segLenSq = seg.x * seg.x + seg.y * seg.y + seg.z * seg.z;
      let t = 0;
      if (segLenSq > 1e-6) {
        const toTarget = vSub(target.pos, disc.prevPos);
        t = clamp(
          (toTarget.x * seg.x + toTarget.y * seg.y + toTarget.z * seg.z) / segLenSq,
          0,
          1
        );
      }
      const closest = vAdd(disc.prevPos, vScale(seg, t));
      const dist = vLen(vSub(target.pos, closest));

      if (dist <= hitRadius) {
        const wasTargetStalled = target.aero.isStalled;
        // Inject physical aerodynamic disruption: roll/pitch shock + boundary-layer disturbance + Harmony drain!
        target.harmony = Math.max(0, target.harmony - disc.harmonyImpact);
        target._gkSeparationX = Math.max(0.18, target._gkSeparationX - (disc.overdrive ? 0.32 : 0.2));
        target.omega.z += (disc.spinRate >= 0 ? 1 : -1) * disc.torqueImpulse;
        target.omega.x += 0.35 * disc.torqueImpulse;

        if (target.harmony <= 0) {
          target.decohered = true;
        }

        hits.push({ disc, target, wasTargetStalled });
        hitFound = true;
        break;
      }
    }

    if (hitFound) {
      discs.splice(i, 1);
    }
  }

  return { hits, terrainImpactPos };
}
