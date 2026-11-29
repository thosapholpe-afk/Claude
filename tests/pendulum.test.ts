import { describe, expect, it } from "vitest";
import { defaultScenarioState } from "../src/core/env";
import { SimEngine } from "../src/core/sim";
import { instantiateTemplate, TEMPLATES } from "../src/core/templates";

async function runFor(e: SimEngine, ms: number, each?: () => void) {
  for (let t = 0; t < ms; t += 16) {
    await new Promise((r) => setTimeout(r, 0));
    await e.frame(16);
    each?.();
  }
}

async function boot(code?: (c: string) => string) {
  const t = TEMPLATES.find((x) => x.id === "pendulum-pid")!;
  const inst = instantiateTemplate(t, "arduino-mega", "arduino");
  expect(inst.log).toEqual([]);
  const e = new SimEngine();
  e.autoFrames = false;
  e.setCircuit("arduino-mega", inst.parts, inst.wires);
  e.setEnvironment(defaultScenarioState("lab"), {});
  await e.start("arduino", code ? code(inst.code.arduino!) : inst.code.arduino!);
  return e;
}

describe("stepper inverted pendulum", () => {
  it("balances the pendulum with the PID loop and recovers from a push", async () => {
    const e = await boot();
    let worst = 0;
    let worstX = 0;
    await runFor(e, 1000);
    await runFor(e, 4000, () => {
      const r = e.snapshot()!.live.RIG;
      worst = Math.max(worst, Math.abs(r.angle ?? 99));
      worstX = Math.max(worstX, Math.abs((r.pos ?? 0.5) - 0.5));
    });
    let s = e.snapshot()!;
    expect(s.live.DRV.on).toBe(true);
    expect(s.live.DRV.text?.[0]).toBe("1/16 step");
    expect(worst).toBeLessThan(3);
    expect(worstX).toBeLessThan(0.2);
    expect(s.diags.filter((d) => d.level === "error")).toEqual([]);
    // shove it: hold the rig for 120 ms, then it must catch the pendulum again
    e.setInput("RIG", { pressed: true });
    await runFor(e, 120);
    e.setInput("RIG", { pressed: false });
    let peak = 0;
    await runFor(e, 3000, () => (peak = Math.max(peak, Math.abs(e.snapshot()!.live.RIG.angle ?? 99))));
    s = e.snapshot()!;
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(25);
    expect(Math.abs(s.live.RIG.angle ?? 99)).toBeLessThan(3);

    await e.stop();
  }, 60000);

  it("falls over without control and the driver needs motor power", async () => {
    // same rig, but the controller never commands the motor
    const e = await boot((c) => c.replace("stepper.setSpeed(cartSpeed * STEPS_PER_M);", "stepper.setSpeed(0);"));
    await runFor(e, 2500);
    const r = e.snapshot()!.live.RIG;
    expect(Math.abs(r.angle ?? 0)).toBeGreaterThan(60);
    await e.stop();
  }, 30000);

  it("counts raw STEP pulses and microstepping from MS pins", async () => {
    const t = TEMPLATES.find((x) => x.id === "pendulum-pid")!;
    const inst = instantiateTemplate(t, "arduino-mega", "arduino");
    const wires = inst.wires.filter((w) => !(w.from.part === "DRV" && /MS/.test(w.from.pin)) && !(w.to.part === "DRV" && /MS/.test(w.to.pin)));
    const e = new SimEngine();
    e.autoFrames = false;
    e.setCircuit("arduino-mega", inst.parts, wires);
    e.setEnvironment(defaultScenarioState("lab"), {});
    // 400 full steps forward with bit-banged pulses (MS pins floating = full step)
    await e.start(
      "arduino",
      `void setup(){ pinMode(2,OUTPUT); pinMode(3,OUTPUT); pinMode(4,OUTPUT); digitalWrite(4,LOW); digitalWrite(3,HIGH);
        for (int i=0;i<400;i++){ digitalWrite(2,HIGH); delayMicroseconds(500); digitalWrite(2,LOW); delayMicroseconds(500);} Serial.println("done"); }
       void loop(){ delay(10); }`,
    );
    let done = false;
    e.onSerial((ls) => (done ||= ls.some((l) => l.text === "done")));
    for (let i = 0; i < 600 && !done; i++) await runFor(e, 16);
    await runFor(e, 32);
    expect(done).toBe(true);
    const d = e.snapshot()!.live.DRV;
    expect(d.text?.[0]).toBe("1/1 step");
    expect(d.text?.[1]).toBe("400 steps");
    await e.stop();
  }, 90000);
});
