/**
 * Belt conveyor model shared by the conveyor, the proximity / photo sensors beside it, the end bin
 * and any air cylinder mounted across it as a pusher.
 *
 * Canvas geometry (conveyor footprint 254 × 50.8 mm, not rotated): the belt runs left → right
 * between x = BELT_X0 and BELT_X1, its band spans y = BAND_Y0 … BAND_Y1. One canvas mm is
 * SCALE real mm, so the 218 mm drawn belt is a 1.1 m conveyor and an 80 mm box is 16 mm wide.
 */

import type { Placement } from "./parts";

export const BELT_X0 = 18;
export const BELT_X1 = 236;
export const BELT_LEN = BELT_X1 - BELT_X0;
export const BAND_Y0 = 16;
export const BAND_Y1 = 34;
/** Real mm per canvas mm. */
export const SCALE = 5;
/** Box size on the canvas (mm along the belt / across it). */
export const BOX = 16;
export const BOX_W = 13;

export type BoxKind = "metal" | "plastic";
export interface Box {
  id: number;
  /** Centre along the belt, canvas mm from BELT_X0. */
  u: number;
  kind: BoxKind;
  /** 0 on the belt, 1 pushed off sideways, 2 dropping off the end. */
  state: 0 | 1 | 2;
  /** Sideways travel while pushed (canvas mm, + = toward larger y). */
  side: number;
  dir: number;
  t0: number;
}

/** Boxes live next to the conveyor's solver memory, so a restart clears them. */
const BOXES = new WeakMap<Record<string, number>, Box[]>();
export function boxesOf(mem: Record<string, number>) {
  let b = BOXES.get(mem);
  if (!b) {
    b = [];
    BOXES.set(mem, b);
  }
  return b;
}

/** "PMPPM…": a fixed mixed sequence so runs are repeatable. */
const MIX: BoxKind[] = ["plastic", "metal", "plastic", "plastic", "metal", "metal", "plastic", "metal"];
export function nextKind(mix: string, n: number): BoxKind {
  if (mix === "metal") return "metal";
  if (mix === "plastic") return "plastic";
  return MIX[n % MIX.length];
}

/** Footprint centre and size as drawn (rotation by 90° swaps width and height). */
export function drawnBox(p: Placement) {
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h / 2;
  const swap = p.rot === 90 || p.rot === 270;
  const w = swap ? p.h : p.w;
  const h = swap ? p.w : p.h;
  return { cx, cy, x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 };
}

/** Where a sensor beside the belt looks: its position along the belt, or null when it is not beside it. */
export function beltSpot(sensor: Placement, conv: Placement, reach = 36) {
  if (conv.rot !== 0) return null;
  const s = drawnBox(sensor);
  const b0 = conv.y + BAND_Y0;
  const b1 = conv.y + BAND_Y1;
  const gap = s.y1 < b0 ? b0 - s.y1 : s.y0 > b1 ? s.y0 - b1 : 0;
  if (gap > reach) return null;
  const u = s.cx - (conv.x + BELT_X0);
  if (u < -4 || u > BELT_LEN + 4) return null;
  return u;
}

/** Is a box (of a kind the sensor sees) in front of position u? */
export function boxAt(boxes: Box[], u: number, sees: (k: BoxKind) => boolean) {
  return boxes.some((b) => b.state !== 2 && b.side < BOX_W && Math.abs(b.u - u) <= BOX / 2 && sees(b.kind));
}
