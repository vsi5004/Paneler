import { Vector3 } from "three";
import type { PanelColors, PanelTopology } from "@/lib/types";
import { arc, buildSeamLayout, onCircle, type SeamCurve, type SeamDome, type SeamPanel } from "./seamLayout";

/**
 * The Cute Frog: a squat, mochi-round frog with big eyes on top, a smile with
 * puffy cheeks at its corners, plump thighs and little feet, in 31 panels of
 * roughly even size. Coordinates: y up, z toward the face, x to the frog's
 * left. Its shape is the unit sphere pushed out to the body plus domes, and
 * every dome's base is a seam, so each crease is stitched.
 *
 * Seams:
 * - the smile runs round the body: face and sides above, chin and belly
 *   below, rising to the cheeks at its corners;
 * - a centre strip runs over the top from the smile to the tail, cut into
 *   face, upper back and lower back;
 * - each eye is a white dome on a strip seam, split in two by it (one whole
 *   dome stretches too much flat), with a black pupil on that seam;
 * - each side is cut from eye to cheek and from back to thigh;
 * - the chin runs between the front feet; the belly is quartered.
 */

export interface CuteFrogParams {
  /** Body width and length against its height, %. */
  chubby: number;
  /** Eye size, %. */
  eyes: number;
}

export const CUTE_FROG_DEFAULTS: CuteFrogParams = { chubby: 100, eyes: 100 };

const DEG = Math.PI / 180;
const STRIP_HALF_WIDTH = 25 * DEG;

type Role = "body" | "back" | "face" | "eye" | "pupil" | "cheek" | "belly" | "chin" | "foot" | "thigh" | "spot";

const COLORS: Record<Role, string> = {
  body: "#7cc242",
  back: "#5aa02c",
  face: "#7cc242",
  eye: "#ffffff",
  pupil: "#1c1c1c",
  cheek: "#f4a6b6",
  belly: "#f5ddc0",
  chin: "#f5ddc0",
  foot: "#7cc242",
  thigh: "#7cc242",
  spot: "#3d7a1e",
};

interface Bump {
  center: Vector3;
  radius: number;
  height: number;
}

interface Layout {
  curves: SeamCurve[];
  domes: SeamDome[];
  panels: (SeamPanel & { role: Role })[];
  bumps: Bump[];
  body: { ax: number; ayTop: number; ayBottom: number; az: number };
}

const fromAzEl = (az: number, el: number) =>
  new Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));

/** A strip seam: the small circle STRIP_HALF_WIDTH from the y-z plane, `alpha` up from the front. */
const stripPoint = (side: number, alpha: number) =>
  new Vector3(side * Math.sin(STRIP_HALF_WIDTH), Math.cos(STRIP_HALF_WIDTH) * Math.sin(alpha), Math.cos(STRIP_HALF_WIDTH) * Math.cos(alpha));

/**
 * The smile's elevation by azimuth: low at the middle of the face, up at the
 * cheeks, down along the flanks to where the belly rounds under.
 */
const SMILE: [number, number][] = [
  [0, -16],
  [42, -5],
  [90, -24],
  [180, -22],
  [270, -24],
  [318, -5],
];
function smileElevation(az: number): number {
  const deg = (((az / DEG) % 360) + 360) % 360;
  const n = SMILE.length;
  let i = n - 1;
  for (let k = 0; k < n; k++) if (SMILE[k][0] <= deg) i = k;
  const at = (k: number) => {
    const [x, y] = SMILE[((k % n) + n) % n];
    const wraps = Math.floor(k / n);
    return [x + 360 * wraps, y] as const;
  };
  const [x0, y0] = at(i - 1);
  const [x1, y1] = at(i);
  const [x2, y2] = at(i + 1);
  const [x3, y3] = at(i + 2);
  const t = (deg - x1) / (x2 - x1);
  // Catmull-Rom on unevenly spaced points: tangents from the neighbours.
  const m1 = ((y2 - y0) / (x2 - x0)) * (x2 - x1);
  const m2 = ((y3 - y1) / (x3 - x1)) * (x2 - x1);
  const t2 = t * t;
  const t3 = t2 * t;
  const y = (2 * t3 - 3 * t2 + 1) * y1 + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * y2 + (t3 - t2) * m2;
  return y * DEG;
}
const smileAt = (az: number) => fromAzEl(az, smileElevation(az));
const aboveSmile = (v: Vector3) => Math.asin(Math.max(-1, Math.min(1, v.y))) - smileElevation(Math.atan2(v.x, v.z));

function bisect(f: (t: number) => number, a: number, b: number): number {
  let fa = f(a);
  for (let i = 0; i < 60; i++) {
    const m = (a + b) / 2;
    const fm = f(m);
    if (Math.sign(fm) === Math.sign(fa)) {
      a = m;
      fa = fm;
    } else b = m;
  }
  return (a + b) / 2;
}

function layout(params: Partial<CuteFrogParams> = {}): Layout {
  const p = { ...CUTE_FROG_DEFAULTS, ...params };
  const chub = p.chubby / 100;
  const curves: SeamCurve[] = [];
  const domes: SeamDome[] = [];
  const bumps: Bump[] = [];
  const panels: Layout["panels"] = [];
  const dome = (name: string, center: Vector3, radius: number, height: number, keepInside?: string[]) => {
    domes.push({ name, center: center.clone().normalize(), radius, keepInside });
    if (height) bumps.push({ center: center.clone().normalize(), radius, height });
  };

  curves.push({ name: "smile", at: smileAt, t0: 0, t1: 2 * Math.PI, closed: true });

  const eyeAlpha = 55 * DEG;
  const eyeCenter = (side: number) => stripPoint(side, eyeAlpha);
  // Eyes as big as fits: their gap over the head must stay a stitchable seam.
  const eyeGap = eyeCenter(1).angleTo(eyeCenter(-1));
  const eyeR = Math.min(20 * DEG * (p.eyes / 100), eyeGap / 2 - 4 * DEG);
  const pupilCenter = (side: number, r: number) =>
    stripPoint(side, eyeAlpha - (0.55 * r) / Math.cos(STRIP_HALF_WIDTH));
  const backAlpha = 125 * DEG;
  const flankAlpha = 100 * DEG;

  for (const side of [1, -1]) {
    const s = side === 1 ? "L" : "R";
    const front = bisect((a) => aboveSmile(stripPoint(side, a)), -60 * DEG, 30 * DEG);
    const rear = bisect((a) => aboveSmile(stripPoint(side, a)), 150 * DEG, 240 * DEG);
    curves.push({
      name: `strip${s}`,
      at: (a) => stripPoint(side, a),
      t0: front,
      t1: rear,
      start: { on: "smile" },
      end: { on: "smile" },
    });

    // Eye, split by the strip seam, with the pupil on that seam toward the front.
    const eye = eyeCenter(side);
    dome(`eye${s}`, eye, eyeR, 0.26 * (eyeR / (20 * DEG)), [`strip${s}`]);
    // Forward and down on the eye, so the frog looks at you; it must stay
    // inside the eye (offset + radius < 1 eye radius).
    dome(`pupil${s}`, pupilCenter(side, eyeR), eyeR * 0.38, 0);

    const cheek = smileAt(side * 42 * DEG);
    dome(`cheek${s}`, cheek, 10 * DEG, 0.035);
    const foot = smileAt(side * 64 * DEG);
    dome(`foot${s}`, foot, 9 * DEG, 0.06);
    const thigh = smileAt(side * 120 * DEG);
    dome(`thigh${s}`, thigh, 25 * DEG, 0.13);

    // Side cuts: eye to cheek, and from the back strip down to the thigh.
    curves.push({
      name: `temple${s}`,
      at: arc(onCircle(eye, eyeR, cheek), onCircle(cheek, 10 * DEG, eye)),
      t0: 0,
      t1: 1,
      start: { on: `eye${s}` },
      end: { on: `cheek${s}` },
    });
    curves.push({
      name: `flank${s}`,
      at: arc(stripPoint(side, flankAlpha), onCircle(thigh, 25 * DEG, stripPoint(side, flankAlpha))),
      t0: 0,
      t1: 1,
      start: { on: `strip${s}` },
      end: { on: `thigh${s}` },
    });
    dome(`spot${s}`, arc(stripPoint(side, flankAlpha), onCircle(thigh, 25 * DEG, stripPoint(side, flankAlpha)))(0.45), 7 * DEG, 0.012);
  }

  // Across the head between the eyes, and across the back.
  const eyeL = eyeCenter(1);
  const eyeRgt = eyeCenter(-1);
  curves.push({
    name: "brow",
    at: arc(onCircle(eyeL, eyeR, eyeRgt), onCircle(eyeRgt, eyeR, eyeL)),
    t0: 0,
    t1: 1,
    start: { on: "eyeL" },
    end: { on: "eyeR" },
  });
  curves.push({
    name: "backCross",
    at: arc(stripPoint(1, backAlpha), stripPoint(-1, backAlpha)),
    t0: 0,
    t1: 1,
    start: { on: "stripL" },
    end: { on: "stripR" },
  });
  dome("spotC", stripPoint(0, backAlpha), 7 * DEG, 0.012);

  // Under the chin, between the front feet; then the belly, quartered.
  const chinDir = new Vector3(0, -0.6, 0.8);
  const footL = smileAt(64 * DEG);
  const footR = smileAt(-64 * DEG);
  const chinArc = arc(onCircle(footL, 9 * DEG, chinDir), onCircle(footR, 9 * DEG, chinDir));
  curves.push({ name: "chin", at: chinArc, t0: 0, t1: 1, start: { on: "footL" }, end: { on: "footR" } });
  const tail = smileAt(Math.PI);
  curves.push({ name: "bellyMid", at: arc(chinArc(0.5), tail), t0: 0, t1: 1, start: { on: "chin" }, end: { on: "smile" } });
  const thighL = smileAt(120 * DEG);
  const thighR = smileAt(-120 * DEG);
  const down = new Vector3(0, -1, 0);
  const cross = arc(chinArc(0.5), tail)(0.55);
  for (const [side, thigh] of [[1, thighL], [-1, thighR]] as const) {
    const s = side === 1 ? "L" : "R";
    const start = onCircle(thigh, 25 * DEG, down);
    curves.push({
      name: `bellyCross${s}`,
      at: arc(start, cross),
      t0: 0,
      t1: 1,
      start: { on: `thigh${s}` },
      end: { on: "bellyMid", key: "bellyCross" },
    });
    // A back foot peeking out from under each thigh.
    dome(`hindFoot${s}`, arc(start, cross)(0.3), 8 * DEG, 0.05);
  }

  // Panels, each named by a point inside it.
  const add = (name: string, role: Role, probe: Vector3, label?: string) => panels.push({ name, role, probe, label });
  add("face", "face", new Vector3(0, Math.sin(18 * DEG), Math.cos(18 * DEG)), "Face");
  add("backUpper", "back", new Vector3(0, 1, -0.05), "Upper back");
  add("backLower", "back", stripPoint(0, 165 * DEG), "Lower back");
  add("chin", "chin", chinArc(0.5).add(smileAt(0)), "Chin");
  for (const side of [1, -1]) {
    const s = side === 1 ? "L" : "R";
    const eye = eyeCenter(side);
    const other = eyeCenter(-side);
    add(`eyeIn${s}`, "eye", onCircle(eye, eyeR * 0.6, other), "Eye");
    add(`eyeOut${s}`, "eye", onCircle(eye, eyeR * 0.6, eye.clone().multiplyScalar(2).sub(other)), "Eye");
    add(`pupil${s}`, "pupil", pupilCenter(side, eyeR), "Pupil");
    add(`cheek${s}`, "cheek", smileAt(side * 42 * DEG), "Cheek");
    add(`foot${s}`, "foot", smileAt(side * 64 * DEG), "Foot");
    add(`thigh${s}`, "thigh", smileAt(side * 120 * DEG), "Thigh");
    add(`sideFront${s}`, "body", fromAzEl(side * 32 * DEG, 10 * DEG), "Side front");
    add(`sideMid${s}`, "body", fromAzEl(side * 80 * DEG, 12 * DEG), "Side");
    add(`sideRear${s}`, "body", fromAzEl(side * 150 * DEG, 8 * DEG), "Side rear");
    add(`spot${s}`, "spot", arc(stripPoint(side, flankAlpha), onCircle(side === 1 ? thighL : thighR, 25 * DEG, stripPoint(side, flankAlpha)))(0.45), "Spot");
    add(`belly${s}Front`, "belly", new Vector3(side * 0.3, -0.94, 0.15), "Belly front");
    add(`belly${s}Rear`, "belly", new Vector3(side * 0.3, -0.85, -0.45), "Belly rear");
    const start = onCircle(side === 1 ? thighL : thighR, 25 * DEG, down);
    add(`hindFoot${s}`, "foot", arc(start, cross)(0.3), "Hind foot");
  }
  add("spotC", "spot", stripPoint(0, backAlpha), "Spot");

  return {
    curves,
    domes,
    panels,
    bumps,
    body: { ax: 1 + 0.14 * chub, ayTop: 0.86, ayBottom: 0.72, az: 1 + 0.04 * chub },
  };
}

export function cuteFrogTopology(radius = 1, params: Partial<CuteFrogParams> = {}): PanelTopology {
  const L = layout(params);
  return buildSeamLayout(L.curves, L.domes, L.panels, radius);
}

/**
 * The frog's shape: each sphere point pushed out to a squat, flat-bottomed
 * body plus any dome over it. Domes rise as (1 − t²)^0.6 over their base, so
 * each meets the body in a crease on its seam.
 */
export function cuteFrogDisplace(params: Partial<CuteFrogParams> = {}): (v: Vector3) => void {
  const { bumps, body } = layout(params);
  return (v) => {
    const u = v.clone().normalize();
    const ay = u.y > 0 ? body.ayTop : body.ayBottom;
    let r = 1 / Math.sqrt((u.x / body.ax) ** 2 + (u.y / ay) ** 2 + (u.z / body.az) ** 2);
    for (const b of bumps) {
      const t = u.angleTo(b.center) / b.radius;
      if (t < 1) r += b.height * (1 - t * t) ** 0.6;
    }
    v.copy(u.multiplyScalar(r));
  };
}

export function cuteFrogColors(topo: PanelTopology, params: Partial<CuteFrogParams> = {}): PanelColors {
  const { panels } = layout(params);
  const out: PanelColors = {};
  topo.panels.forEach((p, i) => (out[p.id] = COLORS[panels[i].role]));
  return out;
}
