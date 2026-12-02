/**
 * Belt conveyor model shared by conveyors, the sensors and machines placed beside or over them,
 * bins at their ends and air cylinders mounted across them as pushers.
 *
 * Canvas geometry (conveyor not rotated): the belt runs between x = BELT_X0 and BELT_X0 + L, where
 * L = footprint width − 36, and its band spans y = BAND_Y0 … BAND_Y1. One canvas mm is SCALE real mm,
 * so a 218 mm drawn belt is a 1.1 m conveyor and a 16 mm item is 80 mm long.
 */

import type { Placement } from "./parts";

export const CONVEYOR_TYPES = ["conveyor", "conveyor-long", "conveyor-short"];
export const BELT_X0 = 18;
export const BAND_Y0 = 16;
export const BAND_Y1 = 34;
/** Real mm per canvas mm. */
export const SCALE = 5;
/** Item size on the canvas (along the belt / across it). */
export const BOX = 16;
export const BOX_W = 13;

export type ItemKind = "metal" | "plastic" | "batter" | "sheet" | "bad" | "filled" | "roll" | "carton";
export const KIND_CODE: Record<ItemKind, number> = { plastic: 0, metal: 1, batter: 2, sheet: 3, bad: 4, filled: 5, roll: 6, carton: 7 };
export const KIND_OF: ItemKind[] = ["plastic", "metal", "batter", "sheet", "bad", "filled", "roll", "carton"];

export interface Box {
  id: number;
  /** Centre along the belt, canvas mm from the belt's left end. */
  u: number;
  kind: ItemKind;
  /** 0 on the belt, 1 pushed off sideways, 2 dropping off the end. */
  state: 0 | 1 | 2;
  /** Sideways travel while pushed (canvas mm, + = toward larger y). */
  side: number;
  dir: number;
  t0: number;
  /** Cartons: rolls inside and how many fit. */
  n: number;
  cap: number;
  /** Seconds baked in an oven / worked under a roller. */
  heat: number;
  work: number;
}

/** Items live next to the conveyor's solver memory, so a restart clears them. */
const BOXES = new WeakMap<Record<string, number>, Box[]>();
export function boxesOf(mem: Record<string, number>) {
  let b = BOXES.get(mem);
  if (!b) {
    b = [];
    BOXES.set(mem, b);
  }
  return b;
}

let ids = 0;
export function newItem(kind: ItemKind, u: number, t: number, cap = 6): Box {
  return { id: ++ids, u, kind, state: 0, side: 0, dir: 1, t0: t, n: 0, cap, heat: 0, work: 0 };
}

/** "PMPPM…": a fixed mixed sequence so runs are repeatable. */
const MIX: ItemKind[] = ["plastic", "metal", "plastic", "plastic", "metal", "metal", "plastic", "metal"];
export function nextKind(mix: string, n: number): ItemKind | null {
  if (mix === "none") return null;
  if (mix === "metal" || mix === "plastic" || mix === "carton" || mix === "batter" || mix === "sheet") return mix;
  return MIX[n % MIX.length];
}

/** Footprint centre and extents as drawn (a 90° rotation swaps width and height). */
export function drawnBox(p: Placement) {
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h / 2;
  const swap = p.rot === 90 || p.rot === 270;
  const w = swap ? p.h : p.w;
  const h = swap ? p.w : p.h;
  return { cx, cy, x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 };
}

/** The belt of a conveyor in canvas coordinates. */
export function beltOf(conv: Placement) {
  const L = conv.w - 36;
  const x0 = conv.x + BELT_X0;
  return { L, x0, x1: x0 + L, y0: conv.y + BAND_Y0, y1: conv.y + BAND_Y1, mid: conv.y + (BAND_Y0 + BAND_Y1) / 2 };
}

/** Where something beside or over a belt acts: its position along the belt, or null when it is not there. */
export function beltSpot(part: Placement, conv: Placement, reach = 36) {
  if (conv.rot !== 0) return null;
  const s = drawnBox(part);
  const b = beltOf(conv);
  const gap = s.y1 < b.y0 ? b.y0 - s.y1 : s.y0 > b.y1 ? s.y0 - b.y1 : 0;
  if (gap > reach) return null;
  const u = s.cx - b.x0;
  if (u < -4 || u > b.L + 4) return null;
  return { u, gap };
}

/** The conveyor a part is placed beside or over (the closest one). */
export function nearestBelt<T extends Placement>(part: Placement, convs: T[], reach = 36): { conv: T; u: number } | null {
  let best: { conv: T; u: number; gap: number } | null = null;
  for (const c of convs) {
    const s = beltSpot(part, c, reach);
    if (s && (!best || s.gap < best.gap)) best = { conv: c, u: s.u, gap: s.gap };
  }
  return best;
}

/** The belt under a point (a gripper or a nozzle), with the position along it. */
export function beltUnder<T extends Placement>(convs: T[], ax: number, ay: number, reach = 6): { conv: T; u: number } | null {
  for (const c of convs) {
    if (c.rot !== 0) continue;
    const b = beltOf(c);
    if (ay < b.y0 - reach || ay > b.y1 + reach || ax < b.x0 - 4 || ax > b.x1 + 4) continue;
    return { conv: c, u: ax - b.x0 };
  }
  return null;
}

/** The item on the belt in front of position u (within tol), optionally of the kinds a sensor sees. */
export function itemAt(boxes: Box[], u: number, tol = BOX / 2, sees?: (k: ItemKind) => boolean) {
  return boxes.find((b) => b.state === 0 && Math.abs(b.u - u) <= tol && (!sees || sees(b.kind)));
}

/** Is a box (of a kind the sensor sees) in front of position u? Pushed boxes count until they leave the band. */
export function boxAt(boxes: Box[], u: number, sees: (k: ItemKind) => boolean, tol = BOX / 2) {
  return boxes.some((b) => b.state !== 2 && b.side < BOX_W && Math.abs(b.u - u) <= tol && sees(b.kind));
}

/** Room on the belt for an item centred at u (nothing within one item length plus a gap). */
export function hasRoom(boxes: Box[], u: number, gap = 0.5) {
  return !boxes.some((b) => b.state === 0 && Math.abs(b.u - u) < BOX + gap);
}
