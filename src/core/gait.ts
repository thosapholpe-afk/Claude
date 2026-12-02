/**
 * Walking-leg model for gait-analysis projects.
 *
 * Sagittal-plane segment angles of one leg over a gait cycle (0 = heel strike), shaped after
 * normal adult gait: thigh and shank inclination from vertical, foot from horizontal, all in
 * degrees and positive when the distal end moves forward / the toes go up. With these signs
 * knee flexion = thigh − shank and ankle (plantarflexion +) = shank − foot.
 *
 * `imuSample` turns a pose into what an MPU6050 strapped to a segment measures: gravity and
 * the pod's own acceleration (including heel-strike shocks) in g, and angular rate in °/s,
 * in the sensor's axes for a given mounting.
 */

export type Segment = "static" | "thigh" | "shank" | "foot";
export type Mount = "lateral" | "front" | "top";

export interface GaitParams {
  /** Steps per minute (two steps per stride). */
  cadence: number;
  /** Peak knee flexion in swing, degrees (normal ≈ 60, stiff knee after surgery ≈ 30–40). */
  kneePeak: number;
  /** Seconds of quiet standing before walking starts (for calibration). */
  stand: number;
  /** "walk" or "stand" (stand still the whole time). */
  pattern: string;
  /** Muscle pattern: "normal", or "postop" (quadriceps inhibited, hamstrings co-contract, calf compensates). */
  muscles: string;
}

export const GAIT_DEFAULT: GaitParams = { cadence: 104, kneePeak: 60, stand: 4, pattern: "walk", muscles: "normal" };

export function gaitParams(props?: Record<string, unknown>): GaitParams {
  const n = (k: keyof GaitParams, d: number) => {
    const v = Number(props?.[k]);
    return Number.isFinite(v) ? v : d;
  };
  return {
    cadence: Math.max(30, Math.min(160, n("cadence", GAIT_DEFAULT.cadence))),
    kneePeak: Math.max(5, Math.min(80, n("kneePeak", GAIT_DEFAULT.kneePeak))),
    stand: Math.max(0, n("stand", GAIT_DEFAULT.stand)),
    pattern: String(props?.pattern ?? GAIT_DEFAULT.pattern),
    muscles: String(props?.muscles ?? GAIT_DEFAULT.muscles),
  };
}

/** Periodic Gaussian bump on the unit cycle. */
function bump(p: number, mu: number, s: number) {
  const d = ((((p - mu + 0.5) % 1) + 1) % 1) - 0.5;
  return Math.exp(-(d * d) / (2 * s * s));
}

/** Joint and segment angles (°) of one leg at cycle phase p ∈ [0, 1). */
function cycle(p: number, kneePeak: number) {
  const thigh = 5 + 19 * Math.cos(2 * Math.PI * (p - 0.93)) + 3 * Math.cos(4 * Math.PI * (p - 0.2));
  const stiff = Math.max(0, Math.min(1, kneePeak / 60));
  const knee = 3 + 15 * stiff * bump(p, 0.15, 0.055) + kneePeak * bump(p, 0.72, 0.105);
  const ankle = 6 * bump(p, 0.07, 0.035) - 13 * bump(p, 0.4, 0.13) + 21 * bump(p, 0.635, 0.05) - 2 * bump(p, 0.85, 0.08);
  const shank = thigh - knee;
  return { thigh, shank, foot: shank - ankle, knee, ankle };
}

export interface GaitPose {
  walking: boolean;
  /** Cycle phase 0..1 (0 = heel strike), NaN while standing. */
  phase: number;
  thigh: number;
  shank: number;
  foot: number;
  knee: number;
  ankle: number;
}

/** Pose of a leg at time t (s). The left leg runs half a cycle behind the right. */
export function gaitPose(t: number, g: GaitParams, leg: "right" | "left" = "right"): GaitPose {
  const T = 120 / g.cadence;
  const tw = t - g.stand;
  if (g.pattern === "stand" || tw <= 0) return { walking: false, phase: NaN, thigh: 0, shank: 0, foot: 0, knee: 0, ankle: 0 };
  // ease in over the first second so the first step is not a jump
  const ramp = Math.min(1, tw / 1.0);
  const amp = ramp * ramp * (3 - 2 * ramp);
  const phase = (((tw / T + (leg === "left" ? 0.5 : 0)) % 1) + 1) % 1;
  const c = cycle(phase, g.kneePeak);
  // grow from upright standing into the full cycle
  const thigh = amp * c.thigh;
  const shank = amp * c.shank;
  const foot = amp * c.foot;
  return { walking: amp > 0.02, phase, thigh, shank, foot, knee: thigh - shank, ankle: shank - foot };
}

export function segmentAngle(pose: GaitPose, seg: Segment) {
  return seg === "thigh" ? pose.thigh : seg === "shank" ? pose.shank : seg === "foot" ? pose.foot : 0;
}

// leg geometry (m): thigh and shank length, where each pod sits
const L_THIGH = 0.43;
const L_SHANK = 0.42;
const R_POD: Record<Segment, number> = { static: 0, thigh: 0.24, shank: 0.18, foot: 0.07 };
const SHOCK: Record<Segment, number> = { static: 0, thigh: 0.45, shank: 1.1, foot: 2.2 };
const D2R = Math.PI / 180;

/** Pod position in the sagittal plane (x forward, y up; hip at the origin). */
function podPos(pose: GaitPose, seg: Segment): [number, number] {
  const t = pose.thigh * D2R;
  const s = pose.shank * D2R;
  const f = pose.foot * D2R;
  if (seg === "thigh") return [R_POD.thigh * Math.sin(t), -R_POD.thigh * Math.cos(t)];
  const kx = L_THIGH * Math.sin(t);
  const ky = -L_THIGH * Math.cos(t);
  if (seg === "shank") return [kx + R_POD.shank * Math.sin(s), ky - R_POD.shank * Math.cos(s)];
  if (seg === "foot") {
    const ax = kx + L_SHANK * Math.sin(s);
    const ay = ky - L_SHANK * Math.cos(s);
    return [ax + R_POD.foot * Math.cos(f), ay + R_POD.foot * Math.sin(f) + 0.03];
  }
  return [0, 0];
}

/** Small deterministic hash → [-1, 1] for per-sensor bias and noise. */
function hash(n: number) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

export interface ImuOptions {
  segment: Segment;
  mount: Mount;
  leg: "right" | "left";
  /** Mounting misalignment (°) in the sagittal plane — what standing calibration removes. */
  tilt: number;
  /** Seed for this sensor's gyro bias and noise. */
  seed: number;
}

export interface ImuSample {
  /** Specific force in g, sensor axes. */
  ax: number;
  ay: number;
  az: number;
  /** Angular rate in °/s, sensor axes. */
  gx: number;
  gy: number;
  gz: number;
  /** Die temperature °C. */
  temp: number;
}

/**
 * What the IMU reads at time t (s). World frame: x forward, y up, z to the right of the body.
 * Sensor Y runs along the limb toward the hip, Z out of the skin, X = Y × Z.
 */
export function imuSample(t: number, g: GaitParams, o: ImuOptions): ImuSample {
  const seg = o.segment;
  const h = 0.002;
  const ang = (tt: number) => (seg === "static" ? 0 : segmentAngle(gaitPose(tt, g, o.leg), seg)) + o.tilt;
  const th = ang(t);
  const om = (ang(t + h) - ang(t - h)) / (2 * h); // °/s
  // pod acceleration by central differences of its position (m/s²)
  let lin: [number, number] = [0, 0];
  if (seg !== "static") {
    const p = (tt: number) => podPos(gaitPose(tt, g, o.leg), seg);
    const a0 = p(t - h);
    const a1 = p(t);
    const a2 = p(t + h);
    lin = [(a2[0] - 2 * a1[0] + a0[0]) / (h * h), (a2[1] - 2 * a1[1] + a0[1]) / (h * h)];
    // heel-strike shock travelling up the leg
    const pose = gaitPose(t, g, o.leg);
    if (pose.walking) {
      const T = 120 / g.cadence;
      const since = pose.phase * T;
      if (since < 0.15) lin[1] += SHOCK[seg] * 9.81 * Math.exp(-since / 0.02) * Math.cos(2 * Math.PI * 28 * since);
    }
  }
  const f: [number, number, number] = [lin[0], lin[1] + 9.81, 0];
  // sensor axes at zero angle, then rotate by the segment angle about world z
  const side = o.leg === "left" ? -1 : 1;
  let Y: [number, number, number];
  let Z: [number, number, number];
  if (o.mount === "front") {
    Y = [0, 1, 0];
    Z = [1, 0, 0];
  } else if (o.mount === "top") {
    Y = [-1, 0, 0];
    Z = [0, 1, 0];
  } else {
    Y = [0, 1, 0];
    Z = [0, 0, side];
  }
  const c = Math.cos(th * D2R);
  const s = Math.sin(th * D2R);
  const rot = (v: [number, number, number]): [number, number, number] => [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
  const Yr = rot(Y);
  const Zr = rot(Z);
  const Xr: [number, number, number] = [Yr[1] * Zr[2] - Yr[2] * Zr[1], Yr[2] * Zr[0] - Yr[0] * Zr[2], Yr[0] * Zr[1] - Yr[1] * Zr[0]];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const w: [number, number, number] = [0, 0, om];
  // per-sensor offsets: gyro bias a few °/s, accel offset ~0.02 g, plus white noise
  const k = o.seed * 7.31;
  const noise = (sd: number, salt: number) => sd * (hash(Math.floor(t * 1000) * 0.618 + k + salt) + hash(Math.floor(t * 1000) * 1.414 + k + salt * 3)) * 0.85;
  return {
    ax: dot(f, Xr) / 9.81 + 0.015 * hash(k + 1) + noise(0.008, 11),
    ay: dot(f, Yr) / 9.81 + 0.015 * hash(k + 2) + noise(0.008, 12),
    az: dot(f, Zr) / 9.81 + 0.015 * hash(k + 3) + noise(0.008, 13),
    gx: dot(w, Xr) + 2.5 * hash(k + 4) + noise(0.12, 14),
    gy: dot(w, Yr) + 2.5 * hash(k + 5) + noise(0.12, 15),
    gz: dot(w, Zr) + 2.5 * hash(k + 6) + noise(0.12, 16),
    temp: 31 + 0.5 * hash(k + 7) + noise(0.05, 17),
  };
}

// ------------------------------------------------------------------ muscles (surface EMG)

export type Muscle = "none" | "quad" | "ham" | "ta" | "gas";

export const MUSCLE_NAME: Record<Muscle, string> = {
  none: "relaxed",
  quad: "quadriceps",
  ham: "hamstrings",
  ta: "tibialis anterior",
  gas: "calf (gastrocnemius)",
};

/** Activation over the cycle as a fraction of maximum voluntary contraction (normal adult walking). */
function cycleActivation(p: number, m: Muscle, postop: boolean) {
  switch (m) {
    case "quad": {
      // loading response (knee extensors catch the body), small burst at pre-swing / terminal swing
      const a = 0.36 * bump(p, 0.07, 0.055) + 0.08 * bump(p, 0.58, 0.04) + 0.12 * bump(p, 0.96, 0.035);
      return postop ? a * 0.45 : a;
    }
    case "ham": {
      // terminal swing (decelerate the shank) into early stance
      const a = 0.32 * bump(p, 0.93, 0.055) + 0.1 * bump(p, 0.06, 0.05);
      return postop ? a + 0.2 * bump(p, 0.25, 0.13) : a; // co-contraction holds the knee stiff in stance
    }
    case "ta":
      // controls the foot at heel strike, lifts the toes through swing
      return 0.34 * bump(p, 0.03, 0.045) + 0.24 * bump(p, 0.68, 0.07) + 0.1 * bump(p, 0.88, 0.06);
    case "gas": {
      // mid to terminal stance, push-off
      const a = 0.48 * bump(p, 0.42, 0.085);
      return postop ? a * 1.25 + 0.06 * bump(p, 0.2, 0.08) : a;
    }
    default:
      return 0;
  }
}

/** Muscle activation (0..1 of MVC) at time t; quiet standing keeps a little postural tone. */
export function muscleActivation(t: number, g: GaitParams, m: Muscle, leg: "right" | "left" = "right") {
  if (m === "none") return 0.01;
  const rest = m === "gas" ? 0.04 : m === "ta" ? 0.025 : 0.02;
  const T = 120 / g.cadence;
  const tw = t - g.stand;
  if (g.pattern === "stand" || tw <= 0) return rest;
  const ramp = Math.min(1, tw / 1.0);
  const amp = ramp * ramp * (3 - 2 * ramp);
  const phase = (((tw / T + (leg === "left" ? 0.5 : 0)) % 1) + 1) % 1;
  return rest + amp * cycleActivation(phase, m, g.muscles === "postop");
}

/** Band-limited (~20-450 Hz) surface EMG noise in [-1, 1], deterministic in t. */
export function emgCarrier(t: number, seed: number) {
  let s = 0;
  const f = [61, 97, 143, 181, 227, 263, 311, 379];
  for (let i = 0; i < f.length; i++) s += Math.sin(2 * Math.PI * f[i] * t + seed * (i + 1) * 1.7 + Math.sin(t * (3 + i) + seed) * 2.1);
  return s / Math.sqrt(f.length * 0.5) / 2.2;
}
