import { describe, expect, it } from "vitest";
import { defaultScenarioState } from "../src/core/env";
import { gaitParams, gaitPose, imuSample } from "../src/core/gait";
import { SimEngine } from "../src/core/sim";
import { instantiateTemplate, TEMPLATES } from "../src/core/templates";

async function runFor(e: SimEngine, ms: number) {
  for (let t = 0; t < ms; t += 16) {
    await new Promise((r) => setTimeout(r, 0));
    await e.frame(16);
  }
}

describe("gait model", () => {
  it("walks a normal-looking cycle after standing still", () => {
    const g = gaitParams({ cadence: 104, kneePeak: 60, stand: 4 });
    expect(gaitPose(2, g).walking).toBe(false);
    const knees: number[] = [];
    const ankles: number[] = [];
    for (let t = 6; t < 8.4; t += 0.005) {
      const p = gaitPose(t, g);
      knees.push(p.knee);
      ankles.push(p.ankle);
      expect(p.knee).toBeCloseTo(p.thigh - p.shank, 6);
      expect(p.ankle).toBeCloseTo(p.shank - p.foot, 6);
    }
    expect(Math.max(...knees)).toBeGreaterThan(55);
    expect(Math.min(...knees)).toBeLessThan(6);
    expect(Math.max(...ankles)).toBeGreaterThan(12);
    expect(Math.min(...ankles)).toBeLessThan(-8);
  });

  it("an IMU at rest reads 1 g along the limb and no rotation", () => {
    const s = imuSample(1, gaitParams({}), { segment: "thigh", mount: "lateral", leg: "right", tilt: 0, seed: 1 });
    expect(s.ay).toBeCloseTo(1, 1);
    expect(Math.abs(s.ax)).toBeLessThan(0.05);
    expect(Math.abs(s.gz)).toBeLessThan(5);
    const top = imuSample(1, gaitParams({}), { segment: "foot", mount: "top", leg: "right", tilt: 0, seed: 2 });
    expect(top.az).toBeCloseTo(1, 1);
  });
});

describe("LegPod hub template", () => {
  it("finds all three MPU6050s on two I²C buses and tracks knee and ankle angles", async () => {
    const t = TEMPLATES.find((x) => x.id === "legpod-hub")!;
    const inst = instantiateTemplate(t, "esp32-s3-devkitc", "arduino");
    expect(inst.log).toEqual([]);
    const e = new SimEngine();
    e.autoFrames = false;
    e.setCircuit("esp32-s3-devkitc", inst.parts, inst.wires);
    e.setEnvironment(defaultScenarioState("lab"), {});
    const lines: { t: number; text: string }[] = [];
    e.onSerial((ls) => ls.forEach((l) => l.kind === "out" && lines.push({ t: l.t, text: l.text })));
    await e.start("arduino", inst.code.arduino!);
    await runFor(e, 9000);
    const snap = e.snapshot()!;
    expect(snap.diags.filter((d) => d.level === "error")).toEqual([]);
    await e.stop();

    const text = lines.map((l) => l.text).join("\n");
    expect(text).toContain("THIGH found at 0x68");
    expect(text).toContain("SHANK found at 0x68");
    expect(text).toContain("FOOT found at 0x69");
    expect(text).toContain("t_ms,thigh,shank,foot,knee,ankle");
    // calibration removes each pod's mounting tilt (4°, -3°, 6° in the template)
    expect(text).toMatch(/THIGH standing angle 4\.\d+ deg/);

    const rows = lines
      .filter((l) => /^\d+,-?\d/.test(l.text))
      .map((l) => l.text.split(",").map(Number))
      .filter((r) => r.length === 6);
    expect(rows.length).toBeGreaterThan(300);
    // ~100 Hz
    const span = rows[rows.length - 1][0] - rows[0][0];
    expect(rows.length / (span / 1000)).toBeGreaterThan(80);

    // while walking, the filtered angles follow the true leg pose
    const g = gaitParams(inst.parts.find((p) => p.id === "LEG")!.props);
    let se = 0;
    let n = 0;
    let kMax = -99;
    let kMin = 99;
    for (const r of rows) {
      const tt = r[0] / 1000;
      if (tt < 6) continue;
      const truth = gaitPose(tt, g);
      se += (r[4] - truth.knee) ** 2;
      n++;
      kMax = Math.max(kMax, r[4]);
      kMin = Math.min(kMin, r[4]);
    }
    expect(n).toBeGreaterThan(150);
    const rms = Math.sqrt(se / n);
    if (process.env.GAIT_DEBUG) {
      const seg = [0, 0, 0];
      let m = 0;
      for (const r of rows) {
        const tt = r[0] / 1000;
        if (tt < 6) continue;
        const p = gaitPose(tt, g);
        seg[0] += (r[1] - p.thigh) ** 2;
        seg[1] += (r[2] - p.shank) ** 2;
        seg[2] += (r[3] - p.foot) ** 2;
        m++;
        if (m % 6 === 0 && m < 130) console.log(tt.toFixed(2), r.slice(1).join(" "), "| truth", [p.thigh, p.shank, p.foot, p.knee, p.ankle].map((x) => x.toFixed(1)).join(" "));
      }
      console.log("rms thigh/shank/foot", seg.map((x) => Math.sqrt(x / m).toFixed(2)).join(" "), "knee", rms.toFixed(2));
    }
    expect(rms).toBeLessThan(5);
    expect(kMax).toBeGreaterThan(45);
    expect(kMin).toBeLessThan(15);
  }, 120000);
});

describe("sim clock", () => {
  it("never steps backwards when a frame reports a negative wall time", async () => {
    const e = new SimEngine();
    e.autoFrames = false;
    e.setCircuit("esp32-s3-devkitc", [], []);
    e.setEnvironment(defaultScenarioState("lab"), {});
    const out: string[] = [];
    e.onSerial((ls) => ls.forEach((l) => out.push(l.text)));
    await e.start("arduino", `unsigned long t0; void setup(){ Serial.begin(115200); t0 = millis(); } void loop(){ if (millis() - t0 >= 100) { Serial.println("tick"); t0 = millis(); } delay(1); }`);
    await e.frame(-60);
    expect(e.snapshot()!.t).toBeGreaterThanOrEqual(0);
    await runFor(e, 400);
    expect(out.filter((x) => x === "tick").length).toBeGreaterThanOrEqual(1);
    await e.stop();
  }, 30000);
});
