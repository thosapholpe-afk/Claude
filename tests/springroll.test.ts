import { describe, expect, it } from "vitest";
import { KIND_OF } from "../src/core/conveyor";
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

const items = (e: SimEngine, id: string) => {
  const it = e.snapshot()!.live[id]?.items ?? [];
  const out: { u: number; kind: string; state: number; n: number }[] = [];
  for (let i = 0; i < it.length; i += 5) out.push({ u: it[i], kind: KIND_OF[it[i + 2]], state: it[i + 3], n: it[i + 4] });
  return out;
};

describe("spring-roll factory", () => {
  it("makes sheets, rejects torn ones, fills, rolls and packs six to a carton", async () => {
    const t = TEMPLATES.find((x) => x.id === "plc-springroll")!;
    const inst = instantiateTemplate(t, "plc-fx32", "ladder");
    expect(inst.log).toEqual([]);
    const e = new SimEngine();
    e.autoFrames = false;
    e.setCircuit("plc-fx32", inst.parts, inst.wires);
    e.setEnvironment(defaultScenarioState("lab"), {});
    await e.start("ladder", inst.code.ladder!);
    await runFor(e, 300);
    let s = e.snapshot()!;
    for (const id of ["VS1", "PE1", "PE2", "PE3", "PE4", "PE5", "D1", "OV1", "RL1", "R1", "R2"]) expect(s.live[id].warn, id).toBeUndefined();
    expect(s.plc?.bits.X13).toBe(true); // R2 ready
    expect(s.plc?.bits.X10).toBe(true); // R1 ready

    await press(e, "S1");
    // the oven heats first: ALARM on, line A still
    await runFor(e, 1500);
    s = e.snapshot()!;
    expect(s.plc?.bits.M0).toBe(true);
    expect(s.live.H3.on).toBe(true);
    expect(s.live.LINEA.on).toBe(false);

    const kinds = new Set<string>();
    let maxInCarton = 0;
    await runFor(e, 95000, () => {
      for (const it of items(e, "LINEA")) kinds.add(it.kind);
      for (const it of items(e, "LINER")) kinds.add(`reject:${it.kind}`);
      for (const it of items(e, "LINEB")) maxInCarton = Math.max(maxInCarton, it.n);
    });
    s = e.snapshot()!;
    const info = { kinds: [...kinds], c0: s.plc?.acc.C0, c1: s.plc?.acc.C1, c2: s.plc?.acc.C2, waste: s.live.WASTE.levels, ship: s.live.SHIP.levels, r1: s.live.R1.reading, r2: s.live.R2.reading, rolled: s.live.RL1.reading };
    if (process.env.FACTORY_DEBUG) console.log(JSON.stringify(info), JSON.stringify(items(e, "LINEB")), JSON.stringify(items(e, "LINEA")));
    expect(kinds.has("batter"), JSON.stringify(info)).toBe(true);
    expect(kinds.has("sheet"), JSON.stringify(info)).toBe(true);
    expect(kinds.has("filled"), JSON.stringify(info)).toBe(true);
    expect(kinds.has("roll"), JSON.stringify(info)).toBe(true);
    expect(kinds.has("reject:bad"), JSON.stringify(info)).toBe(true);
    expect([...kinds].includes("bad") && ![...kinds].includes("reject:bad"), "torn sheets get rejected").toBe(false);
    expect(s.live.WASTE.levels?.[0], JSON.stringify(info)).toBeGreaterThanOrEqual(1);
    expect(maxInCarton, JSON.stringify(info)).toBe(6);
    expect(s.plc?.acc.C2, JSON.stringify(info)).toBeGreaterThanOrEqual(1);
    expect(s.live.SHIP.levels?.[0], JSON.stringify(info)).toBeGreaterThanOrEqual(1);
    // no torn sheet ever reached the filling robot or the cartons
    expect(s.live.R1.warn).toBeUndefined();
    expect(s.diags.filter((d) => d.level === "error")).toEqual([]);
    await e.stop();
  }, 180000);
});
