/**
 * Factory equipment: belt conveyors (three lengths), PNP sensors, bins, a batter dispenser, an oven tunnel,
 * a rolling station and a pick-and-place robot arm. They act on the items carried by the conveyors
 * (see conveyor.ts) according to where they are placed on the canvas.
 */
import {
  BELT_X0,
  BOX,
  BOX_W,
  beltOf,
  beltUnder,
  boxAt,
  boxesOf,
  CONVEYOR_TYPES,
  drawnBox,
  hasRoom,
  itemAt,
  type ItemKind,
  KIND_CODE,
  KIND_OF,
  nearestBelt,
  newItem,
  nextKind,
  SCALE,
} from "./conveyor";
import type { PartDef, PartLive, PostCtx } from "./parts";
import type { Cap, PartPin, PinRole } from "./types";

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const pin = (id: string, label: string, x: number, y: number, role: PinRole, need?: Cap): PartPin => ({ id, label, x, y, role, need });
/** A 24 V control input is "on" from 15 V, like a PLC output or a relay contact. */
const on24 = (c: { v(n: number): number; n(p: string): number }, a: string, b: string) => c.v(c.n(a)) - c.v(c.n(b)) >= 15;
/** Rising edge of a boolean kept in mem. */
function rose(mem: Record<string, number>, key: string, now: boolean) {
  const r = now && !mem[key];
  mem[key] = now ? 1 : 0;
  return r;
}

// ------------------------------------------------------------------ conveyors

function conveyor(type: string, name: string, metres: number, L: number): PartDef {
  return {
    type,
    name,
    category: "control",
    description: `Flat-belt conveyor (${metres} m) with a 24 V gear motor and driver built in: 24 V on the run input M+ / M− (≈10 mA, straight from a PLC output) runs it at the set speed; reversed polarity runs it backwards. Click it to load an item at its start, or set auto-feed. Items reaching the end drop into a bin placed there, onto the next conveyor lined up after it, or wait at an end stop. Sensors and machines act where they are placed beside or over the belt; an air cylinder mounted across it (90° above, 270° below) pushes items off, onto a conveyor running alongside if there is one.`,
    w: L + 36,
    h: 50.8,
    h3: 40,
    pins: [pin("M+", "M+", 5.08, 48.26, "passive"), pin("M-", "M−", 10.16, 48.26, "passive")],
    props: [
      { key: "speed", label: "Belt speed", type: "range", default: 200, min: 40, max: 500, step: 10, unit: "mm/s", live: true },
      { key: "dir", label: "Runs", type: "select", default: "right", options: [{ value: "right", label: "Left → right" }, { value: "left", label: "Right → left" }] },
      { key: "end", label: "At the end", type: "select", default: "drop", options: [{ value: "drop", label: "Items drop off (bin / next conveyor)" }, { value: "stop", label: "End stop: items wait" }] },
      { key: "feed", label: "Auto-load an item every", type: "number", default: 0, min: 0, max: 60, step: 0.5, unit: "s (0 = click to load)" },
      {
        key: "mix",
        label: "Items loaded",
        type: "select",
        default: "mixed",
        options: [
          { value: "mixed", label: "Mixed metal and plastic boxes" },
          { value: "metal", label: "Metal boxes" },
          { value: "plastic", label: "Plastic boxes" },
          { value: "carton", label: "Empty cartons" },
          { value: "batter", label: "Batter portions" },
          { value: "none", label: "Nothing (fed by other machines)" },
        ],
      },
      { key: "gap", label: "Gap between loaded items", type: "number", default: 10, min: 0, max: 200, step: 5, unit: "mm" },
      { key: "cap", label: "Carton holds", type: "number", default: 6, min: 1, max: 24, step: 1, unit: "pieces" },
    ],
    pressable: true,
    keywords: ["conveyor", "belt", "line", "station", "สายพาน", "สายพานลำเลียง", "ไลน์ผลิต", "กล่อง"],
    stamp: (c) => c.R(c.n("M+"), c.n("M-"), 2_400),
    post: (c) => conveyorPost(c),
  };
}

function conveyorPost(c: PostCtx): PartLive {
  const boxes = boxesOf(c.mem);
  const b = beltOf(c.place);
  const L = b.L;
  const V = c.v(c.n("M+")) - c.v(c.n("M-"));
  const vmax = Number(c.input.speed ?? c.props.speed ?? 200) / SCALE;
  // the built-in driver runs at the set speed from ~15 V; below that the motor only creeps
  const drive = Math.abs(V) >= 15 ? Math.sign(V) : Math.abs(V) > 8 ? V / 24 : 0;
  const dirSign = c.props.dir === "left" ? -1 : 1;
  const v = drive * vmax * dirSign;
  const s = v > 0 ? 1 : v < 0 ? -1 : 0;
  const dt = Math.max(0, c.dt);
  c.mem.belt = ((c.mem.belt ?? 0) + v * dt) % 1200;
  const gap = Number(c.props.gap ?? 10) / SCALE;
  const cap = Number(c.props.cap ?? 6);

  // loading: a click drops an item at the start, or the auto-feeder does
  if (rose(c.mem, "prevP", !!c.input.pressed)) c.mem.pending = Math.min(3, (c.mem.pending ?? 0) + 1);
  const feed = Number(c.props.feed ?? 0);
  if (feed > 0) {
    if (c.mem.lastFeed === undefined) c.mem.lastFeed = c.t - feed + 0.5;
    if (c.t - c.mem.lastFeed >= feed) {
      c.mem.lastFeed = c.t;
      c.mem.pending = Math.min(3, (c.mem.pending ?? 0) + 1);
    }
  }
  const uIn = dirSign > 0 ? BOX / 2 + 0.5 : L - BOX / 2 - 0.5;
  if ((c.mem.pending ?? 0) > 0 && hasRoom(boxes, uIn, gap)) {
    const k = nextKind(String(c.props.mix ?? "mixed"), c.mem.loaded ?? 0);
    if (k) boxes.push(newItem(k, uIn, c.t, cap));
    c.mem.loaded = (c.mem.loaded ?? 0) + 1;
    c.mem.pending = (c.mem.pending ?? 1) - 1;
  }

  const others = c.all(CONVEYOR_TYPES).filter((o) => o.mem !== c.mem && o.rot === 0);
  // pushers: air cylinders mounted across the belt with the rod pointing at it
  const pushers = c
    .all(["cylinder"])
    .map((cy) => {
      if (c.place.rot !== 0 || (cy.rot !== 90 && cy.rot !== 270)) return null;
      const d = drawnBox(cy);
      const u = d.cx - b.x0;
      if (u < 0 || u > L || Math.abs(d.cy - b.mid) > 80) return null;
      if ((cy.rot === 90) !== d.cy < b.mid) return null;
      return { u, ext: (cy.mem.pos ?? 0) / Number(cy.props.stroke ?? 100), dir: cy.rot === 90 ? 1 : -1 };
    })
    .filter((p): p is { u: number; ext: number; dir: number } => !!p);

  // what is past the downstream end: the next conveyor, a bin, or nothing
  const endX = s >= 0 ? b.x1 : b.x0;
  const next = s
    ? others.find((o) => {
        const ob = beltOf(o);
        const px = endX + s * (BOX / 2);
        return b.mid >= ob.y0 - 4 && b.mid <= ob.y1 + 4 && px >= ob.x0 - 2 && px <= ob.x1 + 2;
      })
    : undefined;
  const bin = c.all(["bin"]).find((bb) => {
    const d = drawnBox(bb);
    const near = s >= 0 ? d.x0 > endX - 12 && d.x0 < endX + 40 : d.x1 < endX + 12 && d.x1 > endX - 40;
    return near && b.mid > d.y0 - 12 && b.mid < d.y1 + 12;
  });
  const binFull = !!bin && (bin.mem.count ?? 0) >= Number(bin.props.capacity ?? 6);
  const hold = c.props.end === "stop" || (!next && binFull);

  // move the items: they queue behind each other and wait at an end stop
  const onBelt = boxes.filter((it) => it.state === 0).sort((p, q) => (s >= 0 ? q.u - p.u : p.u - q.u));
  onBelt.forEach((it, i) => {
    if (s >= 0) {
      let lim = i === 0 ? Infinity : onBelt[i - 1].u - BOX - 0.5;
      if (i === 0 && hold) lim = L - BOX / 2 - 0.5;
      it.u = Math.min(it.u + v * dt, Math.max(it.u, lim));
    } else {
      let lim = i === 0 ? -Infinity : onBelt[i - 1].u + BOX + 0.5;
      if (i === 0 && hold) lim = BOX / 2 + 0.5;
      it.u = Math.max(it.u + v * dt, Math.min(it.u, lim));
    }
    for (const p of pushers) {
      if (p.ext > 0.5 && Math.abs(it.u - p.u) < BOX / 2 + 1.5) {
        it.state = 1;
        it.dir = p.dir;
        it.t0 = c.t;
      }
    }
    if (it.state === 0 && s && (s > 0 ? it.u > L - BOX / 2 + 1 : it.u < BOX / 2 - 1)) {
      if (next) {
        const ob = beltOf(next);
        const nb = boxesOf(next.mem);
        const nu = b.x0 + it.u + s * 2 - ob.x0;
        if (hasRoom(nb, nu, 0.3)) {
          boxes.splice(boxes.indexOf(it), 1);
          it.u = nu;
          nb.push(it);
          c.mem.passed = (c.mem.passed ?? 0) + 1;
        } else it.u = s > 0 ? L - BOX / 2 + 1 : BOX / 2 - 1;
      } else {
        it.state = 2;
        it.t0 = c.t;
      }
    }
  });

  // pushed items slide off sideways (onto a conveyor alongside, or into the chute); dropped ones fall into the bin
  for (let i = boxes.length - 1; i >= 0; i--) {
    const it = boxes[i];
    if (it.state === 1) {
      it.side += 80 * dt;
      if (it.side > BOX_W + 2) {
        const ax = b.x0 + it.u;
        const side = others.find((o) => {
          const ob = beltOf(o);
          const g = it.dir > 0 ? ob.y0 - b.y1 : b.y0 - ob.y1;
          return g >= -2 && g <= 45 && ax >= ob.x0 && ax <= ob.x1;
        });
        if (side) {
          const ob = beltOf(side);
          const nb = boxesOf(side.mem);
          if (hasRoom(nb, ax - ob.x0, 0.3)) {
            boxes.splice(i, 1);
            it.state = 0;
            it.side = 0;
            it.u = ax - ob.x0;
            nb.push(it);
            c.mem.rejects = (c.mem.rejects ?? 0) + 1;
            continue;
          }
        }
        if (it.side > BOX_W + 14) {
          boxes.splice(i, 1);
          c.mem.rejects = (c.mem.rejects ?? 0) + 1;
        }
      }
    } else if (it.state === 2) {
      it.u += (s >= 0 ? 1 : -1) * Math.max(Math.abs(v), 25) * dt;
      if (c.t - it.t0 > 0.35) {
        boxes.splice(i, 1);
        c.mem.delivered = (c.mem.delivered ?? 0) + 1;
        if (bin) bin.mem.count = (bin.mem.count ?? 0) + 1;
      }
    }
  }
  return {
    on: v !== 0,
    speed: Math.round(v * SCALE),
    pos: c.mem.belt,
    items: boxes.flatMap((it) => [it.u, it.side * it.dir, KIND_CODE[it.kind], it.state, it.n]),
    marks: pushers.map((p) => p.u),
    levels: [cap],
    reading: Math.abs(Math.round(v * SCALE)),
    readingUnit: "mm/s",
    text: [`in ${c.mem.loaded ?? 0}`, `off ${c.mem.rejects ?? 0}`, `out ${(c.mem.delivered ?? 0) + (c.mem.passed ?? 0)}`],
    warn: binFull ? "The bin at the end is full — click it to empty it" : Math.abs(V) > 0.5 && Math.abs(V) < 15 ? "Run input below 15 V — the belt only creeps" : undefined,
  };
}

// ------------------------------------------------------------------ sensors

const SEES: Record<string, (k: ItemKind) => boolean> = {
  photo: () => true,
  capacitive: () => true,
  inductive: (k) => k === "metal",
  vision: (k) => k === "bad",
};

const proxSensor: PartDef = {
  type: "prox-sensor",
  name: "Proximity / photo sensor (PNP, 24 V)",
  category: "control",
  description:
    "3-wire PNP sensor: BN to +24 V, BU to 0 V, BK switches +24 V to a PLC input while it detects. Photoelectric and capacitive see every item, inductive only metal, the vision camera only defective items (with a wider field of view). Place it beside a conveyor (above or below the belt, within ~35 mm); it looks straight across at that spot. Click and hold it to trigger it by hand.",
  w: 12.7,
  h: 33.02,
  h3: 30,
  pins: [pin("BN", "BN +24V", 3.81, 1.27, "vcc"), pin("BU", "BU 0V", 6.35, 1.27, "gnd"), pin("BK", "BK out", 8.89, 1.27, "digital-out")],
  props: [
    {
      key: "kind",
      label: "Type",
      type: "select",
      default: "photo",
      options: [
        { value: "photo", label: "Photoelectric, diffuse (any item)" },
        { value: "inductive", label: "Inductive M12 (metal only)" },
        { value: "capacitive", label: "Capacitive M18 (any item)" },
        { value: "vision", label: "Vision camera (defects only)" },
      ],
    },
    { key: "legend", label: "Legend", type: "text", default: "" },
  ],
  pressable: true,
  keywords: ["proximity", "proximity sensor", "inductive", "capacitive", "photoelectric", "photo sensor", "vision", "camera", "pnp", "เซนเซอร์", "พร็อกซิมิตี้", "เซนเซอร์แสง", "กล้อง"],
  stamp: (c) => {
    c.R(c.n("BN"), c.n("BU"), 2_400);
    const vs = c.supply("BN", "BU");
    const kind = String(c.props.kind ?? "photo");
    let det = !!c.input.pressed;
    const near = nearestBelt(c.place, c.all(CONVEYOR_TYPES));
    if (!det && near) det = boxAt(boxesOf(near.conv.mem), near.u, SEES[kind] ?? SEES.photo, kind === "vision" ? BOX / 2 + 10 : BOX / 2);
    c.mem.det = det ? 1 : 0;
    c.mem.near = near ? 1 : 0;
    if (vs > 10 && det) c.V(c.n("BK"), c.n("BU"), vs - 1.2, 30);
  },
  post: (c) => {
    const vs = c.supply("BN", "BU");
    const powered = vs > 10;
    const det = powered && !!c.mem.det;
    const kind = String(c.props.kind ?? "photo");
    return {
      powered,
      on: det,
      indicator: det,
      reading: det ? 1 : 0,
      text: [kind === "inductive" ? "IND" : kind === "capacitive" ? "CAP" : kind === "vision" ? "CAM" : "PE", String(c.props.legend ?? "")],
      warn:
        !powered && vs > 0.5
          ? "Sensor needs 10–30 V between BN and BU"
          : c.all(CONVEYOR_TYPES).length && !c.mem.near
            ? "Not beside a belt — move it next to a conveyor (above or below the belt)"
            : undefined,
    };
  },
};

const bin: PartDef = {
  type: "bin",
  name: "Bin / tote (end of line)",
  category: "control",
  description: "Catches items falling off the end of a conveyor when placed just past it. When it is full the next item waits on the belt. Click it to empty it.",
  w: 30.48,
  h: 30.48,
  h3: 26,
  pins: [],
  props: [
    { key: "capacity", label: "Holds", type: "number", default: 6, min: 1, max: 99, step: 1, unit: "items" },
    { key: "legend", label: "Legend", type: "text", default: "" },
  ],
  pressable: true,
  keywords: ["bin", "tote", "box", "unload", "shipping", "waste", "ถัง", "ตะกร้า", "กล่องรับ"],
  post: (c) => {
    if (rose(c.mem, "prevP", !!c.input.pressed)) c.mem.count = 0;
    const cap = Number(c.props.capacity ?? 6);
    const n = c.mem.count ?? 0;
    return { on: n > 0, indicator: n >= cap, reading: n, readingUnit: "items", levels: [n, cap], text: [`${n}/${cap}`, String(c.props.legend ?? "")], warn: n >= cap ? "Bin full — click it to empty" : undefined };
  },
};

// ------------------------------------------------------------------ process machines

const dispenser: PartDef = {
  type: "batter-dispenser",
  name: "Batter dispenser (depositor)",
  category: "control",
  description:
    "Hopper with a pinch valve over a conveyor: 24 V on A1 / A2 for ~0.3 s deposits one portion of batter on the belt underneath. The level switch (L+ 24 V, L− 0 V) turns LOW on (+24 V) when the hopper runs low. Click it to refill.",
  w: 25.4,
  h: 30.48,
  h3: 70,
  pins: [
    pin("A1", "A1", 3.81, 1.27, "passive"),
    pin("A2", "A2", 6.35, 1.27, "passive"),
    pin("Lp", "L+", 13.97, 1.27, "vcc"),
    pin("Lm", "L−", 16.51, 1.27, "gnd"),
    pin("LOW", "LOW", 19.05, 1.27, "digital-out"),
  ],
  props: [
    { key: "capacity", label: "Hopper holds", type: "number", default: 40, min: 2, max: 400, step: 1, unit: "portions" },
    { key: "shot", label: "Valve time per portion", type: "number", default: 0.25, min: 0.05, max: 2, step: 0.05, unit: "s" },
  ],
  pressable: true,
  keywords: ["dispenser", "depositor", "batter", "nozzle", "doser", "หยอดแป้ง", "เครื่องหยอด", "แป้ง", "ถังแป้ง"],
  stamp: (c) => {
    c.R(c.n("A1"), c.n("A2"), 2_400);
    c.R(c.n("Lp"), c.n("Lm"), 2_400);
    const cap = Number(c.props.capacity ?? 40);
    const level = c.mem.level ?? cap;
    const vs = c.supply("Lp", "Lm");
    if (vs > 10 && level <= Math.max(1, cap * 0.15)) c.V(c.n("LOW"), c.n("Lm"), vs - 1.2, 30);
  },
  post: (c) => {
    const cap = Number(c.props.capacity ?? 40);
    if (c.mem.level === undefined) c.mem.level = cap;
    if (rose(c.mem, "prevP", !!c.input.pressed)) c.mem.level = cap;
    const open = on24(c, "A1", "A2");
    const d = drawnBox(c.place);
    const under = beltUnder(c.all(CONVEYOR_TYPES), d.cx, d.cy, 10);
    if (open) {
      c.mem.openT = (c.mem.openT ?? 0) + Math.max(0, c.dt);
      if (!c.mem.shot && c.mem.openT >= Number(c.props.shot ?? 0.25) * 0.8) {
        c.mem.shot = 1;
        if (c.mem.level > 0) {
          c.mem.level -= 1;
          const boxes = under ? boxesOf(under.conv.mem) : null;
          if (boxes && hasRoom(boxes, under!.u, 0)) {
            boxes.push(newItem("batter", under!.u, c.t));
            c.mem.made = (c.mem.made ?? 0) + 1;
          } else c.mem.spilt = (c.mem.spilt ?? 0) + 1;
        }
      }
    } else {
      c.mem.openT = 0;
      c.mem.shot = 0;
    }
    const low = c.mem.level <= Math.max(1, cap * 0.15);
    return {
      on: open,
      indicator: low,
      levels: [c.mem.level, cap],
      reading: c.mem.level,
      readingUnit: "portions",
      text: [`${c.mem.level}/${cap}`, `made ${c.mem.made ?? 0}`],
      warn: !under ? "Not over a belt — place the nozzle over a conveyor" : c.mem.level <= 0 ? "Hopper empty — click it to refill" : (c.mem.spilt ?? 0) > 0 ? "Batter landed on another item (spilt)" : undefined,
    };
  },
};

const DEFECT_EVERY: Record<string, number> = { none: 0, "1in8": 8, "1in6": 6, "1in4": 4 };

const oven: PartDef = {
  type: "oven",
  name: "Oven tunnel (hot plate)",
  category: "control",
  description:
    "Heated tunnel over a conveyor: 24 V on H1 / H2 switches the heaters (built-in thermostat holds the set temperature). The thermostat contact (T+ 24 V, T− 0 V) turns RDY on when the plate is hot. Batter passing under it bakes into a sheet; batter that leaves before it is baked, and the odd sheet that tears, come out defective.",
  w: 101.6,
  h: 33.02,
  h3: 46,
  pins: [
    pin("H1", "H1", 3.81, 1.27, "passive"),
    pin("H2", "H2", 6.35, 1.27, "passive"),
    pin("Tp", "T+", 92.71, 1.27, "vcc"),
    pin("Tm", "T−", 95.25, 1.27, "gnd"),
    pin("RDY", "RDY", 97.79, 1.27, "digital-out"),
  ],
  props: [
    { key: "set", label: "Plate temperature", type: "number", default: 180, min: 80, max: 260, step: 5, unit: "°C" },
    { key: "bake", label: "Bake time", type: "number", default: 1, min: 0.2, max: 10, step: 0.1, unit: "s" },
    {
      key: "defects",
      label: "Torn sheets",
      type: "select",
      default: "1in6",
      options: [
        { value: "none", label: "None" },
        { value: "1in8", label: "1 in 8" },
        { value: "1in6", label: "1 in 6" },
        { value: "1in4", label: "1 in 4" },
      ],
    },
  ],
  keywords: ["oven", "heater", "hot plate", "baking", "tunnel", "เตาอบ", "อบ", "แผ่นร้อน", "ความร้อน"],
  stamp: (c) => {
    c.R(c.n("H1"), c.n("H2"), 2_400);
    c.R(c.n("Tp"), c.n("Tm"), 2_400);
    const vs = c.supply("Tp", "Tm");
    if (vs > 10 && (c.mem.T ?? 25) >= Number(c.props.set ?? 180) - 8) c.V(c.n("RDY"), c.n("Tm"), vs - 1.2, 30);
  },
  post: (c) => {
    const set = Number(c.props.set ?? 180);
    const dt = Math.max(0, c.dt);
    const enabled = on24(c, "H1", "H2");
    let T = c.mem.T ?? 25;
    // heaters drive toward 260 °C (τ 4 s), the thermostat cuts them at the set point; it cools slowly
    const heating = enabled && T < set;
    T += heating ? ((260 - T) / 4) * dt : ((25 - T) / 25) * dt;
    c.mem.T = T;
    const hot = T >= set - 25;
    const d = drawnBox(c.place);
    let warn: string | undefined;
    const convs = c.all(CONVEYOR_TYPES);
    const conv = convs.find((o) => {
      const b = beltOf(o);
      return o.rot === 0 && d.y0 < b.y1 && d.y1 > b.y0 && d.x1 > b.x0 && d.x0 < b.x1;
    });
    if (conv) {
      const b = beltOf(conv);
      const u0 = d.x0 - b.x0;
      const u1 = d.x1 - b.x0;
      const dirSign = conv.props.dir === "left" ? -1 : 1;
      const exit = dirSign > 0 ? u1 : u0;
      const every = DEFECT_EVERY[String(c.props.defects ?? "1in6")] ?? 0;
      const bake = Number(c.props.bake ?? 1);
      for (const it of boxesOf(conv.mem)) {
        if (it.kind !== "batter" || it.state !== 0) continue;
        if (it.u >= u0 && it.u <= u1) {
          if (hot) it.heat += dt;
          if (it.heat >= bake) {
            c.mem.baked = (c.mem.baked ?? 0) + 1;
            it.kind = every && c.mem.baked % every === 0 ? "bad" : "sheet";
          }
        } else if ((it.u - exit) * dirSign > BOX / 2) it.kind = "bad"; // came out raw
      }
    } else warn = "Not over a belt — place the tunnel across a conveyor";
    return {
      on: heating,
      indicator: T >= set - 8,
      reading: Math.round(T),
      readingUnit: "°C",
      levels: [T, set],
      text: [`${Math.round(T)} °C`, enabled ? (T >= set - 8 ? "READY" : "heating") : "off"],
      warn: warn ?? (enabled && !hot ? undefined : undefined),
    };
  },
};

const roller: PartDef = {
  type: "roller",
  name: "Rolling station (spring-roll roller)",
  category: "control",
  description: "Rolling drum over a conveyor: 24 V on R1 / R2 turns it. A filled sheet held under it for the roll time becomes a roll; rolling an empty sheet spoils it.",
  w: 20.32,
  h: 33.02,
  h3: 44,
  pins: [pin("R1", "R1", 6.35, 1.27, "passive"), pin("R2", "R2", 13.97, 1.27, "passive")],
  props: [{ key: "time", label: "Roll time", type: "number", default: 0.9, min: 0.2, max: 5, step: 0.1, unit: "s" }],
  keywords: ["roller", "rolling", "wrap", "roll", "ม้วน", "ลูกกลิ้ง", "ม้วนแป้ง", "ปอเปี๊ยะ"],
  stamp: (c) => c.R(c.n("R1"), c.n("R2"), 2_400),
  post: (c) => {
    const turning = on24(c, "R1", "R2");
    const dt = Math.max(0, c.dt);
    c.mem.ang = ((c.mem.ang ?? 0) + (turning ? 540 * dt : 0)) % 360;
    const near = nearestBelt(c.place, c.all(CONVEYOR_TYPES), 4);
    if (near && turning) {
      const it = itemAt(boxesOf(near.conv.mem), near.u, 6);
      if (it && (it.kind === "filled" || it.kind === "sheet")) {
        it.work += dt;
        if (it.work >= Number(c.props.time ?? 0.9)) {
          it.kind = it.kind === "filled" ? "roll" : "bad";
          c.mem.rolled = (c.mem.rolled ?? 0) + 1;
        }
      }
    }
    return { on: turning, angle: c.mem.ang, reading: c.mem.rolled ?? 0, readingUnit: "rolls", text: [`${c.mem.rolled ?? 0} rolls`], warn: near ? undefined : "Not over a belt — place it across a conveyor" };
  },
};

// ------------------------------------------------------------------ robot arm

export const ARM_L1 = 42;
export const ARM_L2 = 40;
/** Seconds per phase at speed 1: idle, to pick, grip, to place, release, home. */
const ARM_PHASES = [0, 0.45, 0.15, 0.55, 0.15, 0.4];
/** Carried-item code for the filling scoop (beyond the item kinds). */
export const FILLING = 8;

const robotArm: PartDef = {
  type: "robot-arm",
  name: "Robot arm (pick & place, SCARA)",
  category: "control",
  description:
    "Two-link SCARA arm with a gripper. +24V / 0V power it; a 24 V pulse on START runs one cycle — move to the pick point, grip, move to the place point, release, return — and READY (+24 V) is on while it is idle. Task Pick & place takes the item under the pick point off a conveyor and puts it into the carton under the place point (or on the belt there); task Add filling scoops from its bowl at the pick point onto the sheet under the place point. Points are in mm from the centre of the base. Click it to run a cycle by hand.",
  w: 30.48,
  h: 30.48,
  h3: 60,
  pins: [
    pin("Vp", "+24V", 5.08, 29.21, "vcc"),
    pin("Vm", "0V", 10.16, 29.21, "gnd"),
    pin("START", "START", 20.32, 29.21, "digital-in"),
    pin("READY", "READY", 25.4, 29.21, "digital-out"),
  ],
  props: [
    {
      key: "task",
      label: "Task",
      type: "select",
      default: "pick",
      options: [
        { value: "pick", label: "Pick & place (into a carton or onto a belt)" },
        { value: "fill", label: "Add filling from its bowl" },
      ],
    },
    { key: "pickX", label: "Pick point X", type: "number", default: -40, min: -82, max: 82, step: 1, unit: "mm" },
    { key: "pickY", label: "Pick point Y", type: "number", default: 40, min: -82, max: 82, step: 1, unit: "mm" },
    { key: "placeX", label: "Place point X", type: "number", default: 40, min: -82, max: 82, step: 1, unit: "mm" },
    { key: "placeY", label: "Place point Y", type: "number", default: 40, min: -82, max: 82, step: 1, unit: "mm" },
    { key: "speed", label: "Speed", type: "range", default: 1, min: 0.3, max: 2.5, step: 0.1, live: true },
  ],
  pressable: true,
  keywords: ["robot", "robot arm", "scara", "pick and place", "gripper", "แขนกล", "หุ่นยนต์", "แขนหุ่นยนต์", "หยิบวาง"],
  stamp: (c) => {
    c.R(c.n("Vp"), c.n("Vm"), 1_200);
    c.R(c.n("START"), c.n("Vm"), 2_400);
    const vs = c.supply("Vp", "Vm");
    if (vs > 18 && !(c.mem.ph ?? 0)) c.V(c.n("READY"), c.n("Vm"), vs - 1.2, 30);
  },
  post: (c) => armPost(c),
};

function armPost(c: PostCtx): PartLive {
  const powered = c.supply("Vp", "Vm") > 18;
  const speed = Math.max(0.1, Number(c.input.speed ?? c.props.speed ?? 1));
  const task = String(c.props.task ?? "pick");
  const P = { x: Number(c.props.pickX ?? -40), y: Number(c.props.pickY ?? 40) };
  const Q = { x: Number(c.props.placeX ?? 40), y: Number(c.props.placeY ?? 40) };
  const H = { x: (P.x + Q.x) * 0.25, y: (P.y + Q.y) * 0.25 };
  const base = drawnBox(c.place);
  const start = c.v(c.n("START")) - c.v(c.n("Vm")) >= 15;
  const trig = rose(c.mem, "prevS", start) || rose(c.mem, "prevP", !!c.input.pressed);
  let ph = c.mem.ph ?? 0;
  let warn: string | undefined;
  if (ph === 0 && trig && powered) {
    ph = 1;
    c.mem.pt = c.t;
  }
  if (!powered && ph) ph = 0;
  // advance through the phases; things happen at the end of "grip" and "release"
  for (let guard = 0; ph && guard < 6; guard++) {
    const dur = ARM_PHASES[ph] / speed;
    if (c.t - (c.mem.pt ?? c.t) < dur) break;
    c.mem.pt = (c.mem.pt ?? c.t) + dur;
    const convs = c.all(CONVEYOR_TYPES);
    if (ph === 2) {
      if (task === "fill") c.mem.carry = FILLING + 1;
      else {
        const under = beltUnder(convs, base.cx + P.x, base.cy + P.y, 8);
        const boxes = under ? boxesOf(under.conv.mem) : null;
        const it = boxes && itemAt(boxes, under!.u, BOX / 2 + 1.5);
        if (it && boxes) {
          boxes.splice(boxes.indexOf(it), 1);
          c.mem.carry = KIND_CODE[it.kind] + 1;
          c.mem.cn = it.n;
          c.mem.ccap = it.cap;
        } else {
          c.mem.carry = 0;
          c.mem.missed = (c.mem.missed ?? 0) + 1;
        }
      }
    }
    if (ph === 4 && c.mem.carry) {
      const under = beltUnder(convs, base.cx + Q.x, base.cy + Q.y, 8);
      const boxes = under ? boxesOf(under.conv.mem) : null;
      const target = boxes ? itemAt(boxes, under!.u, BOX / 2 + 2) : undefined;
      const carried = c.mem.carry - 1;
      if (carried === FILLING) {
        if (target && target.kind === "sheet") {
          target.kind = "filled";
          c.mem.placed = (c.mem.placed ?? 0) + 1;
        } else c.mem.spilt = (c.mem.spilt ?? 0) + 1;
      } else if (target && target.kind === "carton" && carried !== KIND_CODE.carton && target.n < target.cap) {
        target.n += 1;
        c.mem.placed = (c.mem.placed ?? 0) + 1;
      } else if (boxes && !target && hasRoom(boxes, under!.u, 0)) {
        const it = newItem(KIND_OF[carried], under!.u, c.t, c.mem.ccap ?? 6);
        it.n = c.mem.cn ?? 0;
        boxes.push(it);
        c.mem.placed = (c.mem.placed ?? 0) + 1;
      } else c.mem.dropped = (c.mem.dropped ?? 0) + 1;
      c.mem.carry = 0;
    }
    ph = ph >= 5 ? 0 : ph + 1;
  }
  c.mem.ph = ph;
  // gripper position along the path (eased)
  const k = ph ? clamp((c.t - (c.mem.pt ?? c.t)) / (ARM_PHASES[ph] / speed), 0, 1) : 0;
  const e = k * k * (3 - 2 * k);
  const lerp = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e });
  const tip = ph === 1 ? lerp(H, P) : ph === 2 ? P : ph === 3 ? lerp(P, Q) : ph === 4 ? Q : ph === 5 ? lerp(Q, H) : H;
  const closed = ph === 3 || (ph === 2 && k > 0.5) || (ph === 4 && k < 0.5);
  const reach = ARM_L1 + ARM_L2;
  if (Math.hypot(P.x, P.y) > reach || Math.hypot(Q.x, Q.y) > reach) warn = `Pick or place point out of reach (${reach} mm)`;
  else if ((c.mem.missed ?? 0) > 0 && task === "pick") warn = "Nothing was under the pick point on the last try";
  if (!powered) warn = "No power — wire +24V and 0V";
  return {
    powered,
    on: ph !== 0,
    indicator: powered && ph === 0,
    pose: [tip.x, tip.y, closed ? 1 : 0, (c.mem.carry ?? 0) - 1, ph, P.x, P.y, Q.x, Q.y],
    reading: c.mem.placed ?? 0,
    readingUnit: "placed",
    text: [task === "fill" ? "FILL" : "PICK", ph ? "BUSY" : "READY"],
    warn,
  };
}

export const FACTORY_PARTS: PartDef[] = [
  conveyor("conveyor", "Belt conveyor 1.1 m", 1.1, 218),
  conveyor("conveyor-long", "Belt conveyor 2.2 m", 2.2, 438),
  conveyor("conveyor-short", "Belt conveyor 0.6 m", 0.6, 118),
  proxSensor,
  bin,
  dispenser,
  oven,
  roller,
  robotArm,
];

export { BELT_X0 };
