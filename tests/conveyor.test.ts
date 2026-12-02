import { describe, expect, it } from "vitest";
import { defaultScenarioState } from "../src/core/env";
import { SimEngine } from "../src/core/sim";
import { instantiateTemplate, TEMPLATES } from "../src/core/templates";

async function runFor(e: SimEngine, ms: number, each?: () => void) {
  for (let t = 0; t < ms; t += 20) {
    await new Promise((r) => setTimeout(r, 0));
    await e.frame(20);
    each?.();
  }
}

async function press(e: SimEngine, id: string, ms = 120) {
  e.setInput(id, { pressed: true });
  await runFor(e, ms);
  e.setInput(id, { pressed: false });
  await runFor(e, 60);
}

async function boot(props?: (p: Record<string, Record<string, number | string | boolean>>) => void) {
  const t = TEMPLATES.find((x) => x.id === "plc-conveyor")!;
  const inst = instantiateTemplate(t, "plc-fx16", "ladder");
  expect(inst.log).toEqual([]);
  const byId = Object.fromEntries(inst.parts.map((p) => [p.id, p.props as Record<string, number | string | boolean>]));
  props?.(byId);
  const e = new SimEngine();
  e.autoFrames = false;
  e.setCircuit("plc-fx16", inst.parts, inst.wires);
  e.setEnvironment(defaultScenarioState("lab"), {});
  await e.start("ladder", inst.code.ladder!);
  return e;
}

const boxes = (e: SimEngine) => {
  const it = e.snapshot()!.live.CONV.items ?? [];
  const out: { u: number; metal: boolean; state: number }[] = [];
  for (let i = 0; i < it.length; i += 4) out.push({ u: it[i], metal: it[i + 2] === 1, state: it[i + 3] });
  return out;
};

describe("sorting conveyor", () => {
  it("sorts metal boxes off at ST2, delivers plastic ones to the bin and stops when the bin is full", async () => {
    const e = await boot();
    await runFor(e, 300);
    let s = e.snapshot()!;
    expect(s.plc?.bits.X1).toBe(true); // STOP NC healthy
    expect(s.plc?.bits.X2).toBe(true); // E-STOP NC healthy
    expect(s.plc?.bits.X6).toBe(true); // pusher home
    expect(s.live.H2.on).toBe(true); // STOP lamp
    expect(s.live.CONV.on).toBe(false);
    for (const id of ["PE1", "PX1", "PE2", "PE3"]) expect(s.live[id].warn).toBeUndefined();

    await press(e, "S1");
    s = e.snapshot()!;
    expect(s.plc?.bits.M0).toBe(true);
    expect(s.live.H1.on).toBe(true);

    // sequence P M P P M M P M …: run long enough for several of each
    let sawSort = false;
    let sawMetalAtEnd = false;
    await runFor(e, 30000, () => {
      const sn = e.snapshot()!;
      if (sn.plc?.bits.M2) sawSort = true;
      if (boxes(e).some((b) => b.metal && b.u > 190)) sawMetalAtEnd = true;
    });
    s = e.snapshot()!;
    expect(sawSort).toBe(true);
    expect(sawMetalAtEnd).toBe(false); // every metal box left at the pusher
    const c0 = s.plc!.acc.C0;
    const c1 = s.plc!.acc.C1;
    const c2 = s.plc!.acc.C2;
    expect(c0).toBeGreaterThanOrEqual(7);
    expect(c1).toBeGreaterThanOrEqual(3);
    expect(c2).toBeGreaterThanOrEqual(3);
    expect(s.live.CONV.text?.[1]).toBe(`sorted ${c1}`);

    // the bin (holds 5) fills up: the belt stops and the UNLOAD lamp lights
    await runFor(e, 25000);
    s = e.snapshot()!;
    expect(s.live.BIN.levels?.[0]).toBe(5);
    expect(s.plc?.bits.M3).toBe(true);
    expect(s.live.H4.on).toBe(true);
    expect(s.live.CONV.on).toBe(false);

    // START alone does nothing while the bin is still full
    await press(e, "S1");
    await runFor(e, 2500);
    expect(e.snapshot()!.plc?.bits.M3).toBe(true);

    // empty it and press START: the waiting box drops in and the line runs again
    await press(e, "BIN");
    await press(e, "S1");
    await runFor(e, 1500);
    s = e.snapshot()!;
    expect(s.live.BIN.levels?.[0]).toBeGreaterThanOrEqual(1); // the waiting box (and maybe the next one) dropped in
    expect(s.live.H4.on).toBe(false);
    // the line is back in RUN (the belt itself may be paused for a sorting cycle)
    expect(s.plc?.bits.M3).toBe(false);
    expect(s.plc?.bits.M0).toBe(true);
    expect(s.live.CONV.on || s.plc?.bits.M2).toBe(true);

    // E-STOP stops everything
    e.setInput("ES", { latched: true });
    await runFor(e, 300);
    s = e.snapshot()!;
    expect(s.plc?.bits.M0).toBe(false);
    expect(s.live.CONV.on).toBe(false);
    expect(s.live.H2.on).toBe(true);
    expect(s.diags.filter((d) => d.level === "error")).toEqual([]);
    await e.stop();
  }, 120000);

  it("loads a box when the belt is clicked and a sensor can be triggered by hand", async () => {
    const e = await boot((p) => (p.CONV.feed = 0));
    await runFor(e, 200);
    expect(boxes(e).length).toBe(0);
    await press(e, "CONV");
    expect(boxes(e).length).toBe(1);
    await runFor(e, 1000);
    expect(boxes(e)[0].u).toBeLessThan(12); // nothing moves before START
    await press(e, "S1");
    await runFor(e, 1500);
    expect(e.snapshot()!.plc?.acc.C0).toBe(1); // PE1 counted it on the way past
    await press(e, "PE3", 200);
    expect(e.snapshot()!.plc?.acc.C2).toBe(1); // a hand in front of PE3 counts too
    await e.stop();
  }, 60000);
});
