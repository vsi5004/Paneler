import { Vector3 } from "three";
import { enumerateFaces, pruneSpuriousFace } from "@/scripts/lib/planar-dual";
import type { CurveSegment } from "@/scripts/lib/types";
import { importedBallTopology } from "./importedBall";
import { panelId, type PanelColors, type PanelTopology } from "@/lib/types";

/**
 * The Chubby Frog: a footbag-sized frog whose shape is a ball pushed out
 * along each direction (body, eyes, legs), so every point stays visible from
 * the centre and the sphere meshing can lay out its panels. Coordinates:
 * y up, z toward the face, x to the frog's left.
 *
 * Seams follow the frog's creases and colour changes:
 * - the mouth runs round the body, green top above, pale belly below;
 * - the top splits into a centre strip and two sides, and the strip into
 *   head and back by a seam from eye to eye (one long strip wraps too far
 *   for the sphere mesher, which slivered its far end);
 * - each eye is a dome set on a strip seam, its base seam on the crease;
 *   the strip seam carries on across it, splitting a lid (inner half) from
 *   the eyeball (outer half): one whole dome flattened with 12% RMS stretch;
 * - each back thigh and front foot is a dome set on the mouth seam.
 */

export interface FrogParams {
  /** Body width and length against its height, %. */
  chubby: number;
  /** Eye size, %. */
  eyes: number;
  /** Leg size, %. */
  legs: number;
}

export const FROG_DEFAULTS: FrogParams = { chubby: 100, eyes: 100, legs: 100 };

/** Panels in id order; ids are frozen to this order at every slider value. */
const PANEL_NAMES = [
  "belly",
  "head",
  "back",
  "sideL",
  "sideR",
  "eyeL",
  "eyeR",
  "lidL",
  "lidR",
  "thighL",
  "thighR",
  "footL",
  "footR",
] as const;
type PanelName = (typeof PANEL_NAMES)[number];

/** Template labels: mirror pairs share one, so they group as one template. */
const PANEL_LABELS: Record<PanelName, string> = {
  belly: "Belly",
  head: "Head",
  back: "Back",
  sideL: "Side",
  sideR: "Side",
  eyeL: "Eye",
  eyeR: "Eye",
  lidL: "Eyelid",
  lidR: "Eyelid",
  thighL: "Thigh",
  thighR: "Thigh",
  footL: "Foot",
  footR: "Foot",
};

const DEG = Math.PI / 180;
/** Seam sample spacing on the unit sphere. */
const STEP = 3 * DEG;

interface Dome {
  name: PanelName;
  center: Vector3;
  /** Angular radius of its base on the unit sphere. */
  radius: number;
  /** How far it stands out, in body radii. */
  height: number;
}

interface Layout {
  /** Mouth seam elevation at azimuth φ (0 = front, +π/2 = left). */
  mouthElevation: (phi: number) => number;
  /** Half-width of the back strip, as an angle from the y-z plane. */
  stripHalfWidth: number;
  /** Where each strip seam meets the mouth seam, by `alpha` along the strip. */
  stripEnds: { side: 1 | -1; front: number; rear: number }[];
  domes: Dome[];
  body: { ax: number; ayTop: number; ayBottom: number; az: number };
}

/** Leg domes stay this far clear of the strip's ends and of each other. */
const LEG_CLEARANCE = 5 * DEG;

const fromAzEl = (phi: number, el: number) =>
  new Vector3(Math.sin(phi) * Math.cos(el), Math.sin(el), Math.cos(phi) * Math.cos(el));

function layout(p: FrogParams): Layout {
  const eye = p.eyes / 100;
  const leg = p.legs / 100;
  const chub = p.chubby / 100;
  // Front -8°, sides -28°, rear -22°: the mouth sits mid-face and the seam
  // drops along the flanks to where the belly rounds under.
  const mouthElevation = (phi: number) => (-21.5 + 7 * Math.cos(phi) + 6.5 * Math.cos(2 * phi)) * DEG;
  const stripHalfWidth = 22 * DEG;
  const onMouth = (phi: number) => fromAzEl(phi, mouthElevation(phi));
  const onStrip = (side: 1 | -1, alpha: number) => stripPoint(side, stripHalfWidth, alpha);
  const aboveMouth = (v: Vector3) => Math.asin(Math.max(-1, Math.min(1, v.y))) - mouthElevation(Math.atan2(v.x, v.z));
  const stripEnds = ([1, -1] as const).map((side) => ({
    side,
    front: bisect((a) => aboveMouth(onStrip(side, a)), -60 * DEG, 40 * DEG),
    rear: bisect((a) => aboveMouth(onStrip(side, a)), 140 * DEG, 240 * DEG),
  }));
  // Legs grow with the slider until they would reach a strip end or each
  // other (at 140% the thighs ran into the strip's rear junction).
  const legs = ([1, -1] as const).flatMap((side) => {
    const end = stripEnds.find((e) => e.side === side)!;
    const thighC = onMouth(side * 115 * DEG);
    const footC = onMouth(side * 50 * DEG);
    const thighR = Math.min(27 * DEG * leg, thighC.angleTo(onStrip(side, end.rear)) - LEG_CLEARANCE);
    const footR = Math.min(
      11 * DEG * leg,
      footC.angleTo(onStrip(side, end.front)) - LEG_CLEARANCE,
      footC.angleTo(thighC) - thighR - LEG_CLEARANCE,
    );
    const s = side === 1 ? "L" : "R";
    return [
      { name: `thigh${s}` as PanelName, center: thighC, radius: thighR, height: 0.11 * leg },
      { name: `foot${s}` as PanelName, center: footC, radius: footR, height: 0.06 * leg },
    ];
  });
  const domes: Dome[] = [
    { name: "eyeL", center: onStrip(1, 52 * DEG), radius: 15 * DEG * eye, height: 0.22 * eye },
    { name: "eyeR", center: onStrip(-1, 52 * DEG), radius: 15 * DEG * eye, height: 0.22 * eye },
    ...["thighL", "thighR", "footL", "footR"].map((n) => legs.find((d) => d.name === n)!),
  ];
  return {
    mouthElevation,
    stripHalfWidth,
    stripEnds,
    domes,
    body: { ax: 1 + 0.12 * chub, ayTop: 0.9, ayBottom: 0.8, az: 1 + 0.04 * chub },
  };
}

/** A point on a strip seam: the small circle at `halfWidth` from the y-z plane, `alpha` up from the front. */
function stripPoint(side: 1 | -1, halfWidth: number, alpha: number): Vector3 {
  const c = Math.cos(halfWidth);
  return new Vector3(side * Math.sin(halfWidth), c * Math.sin(alpha), c * Math.cos(alpha));
}

/**
 * The frog's seams on the unit sphere, as panels. Radius scales the sphere
 * the panels are laid out on; the frog's shape comes from frogDisplace.
 */
export function frogTopology(radius = 1, params: Partial<FrogParams> = {}): PanelTopology {
  const p = { ...FROG_DEFAULTS, ...params };
  const L = layout(p);
  const points: Vector3[] = [];
  const add = (v: Vector3) => points.push(v.clone().normalize()) - 1;
  const segments: CurveSegment[] = [];

  // Mouth loop, by azimuth; its crossings with the strip seams and domes.
  const mouthAt = (phi: number) => fromAzEl(phi, L.mouthElevation(phi));
  const stripAt = (side: 1 | -1) => (alpha: number) => stripPoint(side, L.stripHalfWidth, alpha);
  const stripEnds = L.stripEnds;

  // Every curve is cut at its junctions; each piece becomes one segment.
  type Cut = { t: number; key: string };
  const junction = new Map<string, number>();
  const junctionIndex = (key: string, v: Vector3) => {
    let i = junction.get(key);
    if (i === undefined) {
      i = add(v);
      junction.set(key, i);
    }
    return i;
  };
  const addCurve = (at: (t: number) => Vector3, t0: number, t1: number, cuts: Cut[], closed: boolean) => {
    const sorted = [...cuts].sort((a, b) => a.t - b.t);
    const pieces: [Cut, Cut][] = [];
    if (closed) {
      for (let i = 0; i < sorted.length; i++) {
        const a = sorted[i];
        const b = sorted[(i + 1) % sorted.length];
        pieces.push([a, i + 1 < sorted.length ? b : { t: b.t + (t1 - t0), key: b.key }]);
      }
    } else {
      for (let i = 0; i + 1 < sorted.length; i++) pieces.push([sorted[i], sorted[i + 1]]);
    }
    for (const [a, b] of pieces) {
      const ia = junctionIndex(a.key, at(a.t));
      const ib = junctionIndex(b.key, at(b.t));
      const n = Math.max(2, Math.ceil(arcLength(at, a.t, b.t) / STEP));
      const path = [ia];
      for (let k = 1; k < n; k++) path.push(add(at(a.t + ((b.t - a.t) * k) / n)));
      path.push(ib);
      segments.push({ a: ia, b: ib, path });
    }
  };

  const domeCuts = (at: (t: number) => Vector3, t0: number, t1: number, dome: Dome) => {
    // The curve passes through the dome's centre region: find where it
    // enters and leaves the base circle.
    const dist = (t: number) => at(t).angleTo(dome.center) - dome.radius;
    let tMin = t0;
    for (let t = t0; t <= t1; t += STEP / 4) if (dist(t) < dist(tMin)) tMin = t;
    if (dist(tMin) >= 0) return [];
    return [bisect(dist, tMin - Math.PI / 2, tMin, true), bisect(dist, tMin, tMin + Math.PI / 2, true)];
  };

  // Mouth: cut by both strip ends and the leg domes.
  const mouthCuts: Cut[] = [];
  const azOf = (v: Vector3) => Math.atan2(v.x, v.z);
  const wrap = (phi: number) => ((phi % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  for (const e of stripEnds) {
    const s = stripAt(e.side);
    mouthCuts.push({ t: wrap(azOf(s(e.front))), key: `strip${e.side}-front` });
    mouthCuts.push({ t: wrap(azOf(s(e.rear))), key: `strip${e.side}-rear` });
  }
  const legDomes = L.domes.filter((d) => d.name.startsWith("thigh") || d.name.startsWith("foot"));
  const eyeDomes = L.domes.filter((d) => d.name.startsWith("eye"));
  const domeCrossings = new Map<PanelName, { point: Vector3; key: string }[]>();
  for (const d of legDomes) {
    const c = wrap(azOf(d.center));
    const [ta, tb] = domeCuts(mouthAt, c - Math.PI / 2, c + Math.PI / 2, d);
    mouthCuts.push({ t: wrap(ta), key: `${d.name}-a` }, { t: wrap(tb), key: `${d.name}-b` });
    domeCrossings.set(d.name, [
      { point: mouthAt(ta), key: `${d.name}-a` },
      { point: mouthAt(tb), key: `${d.name}-b` },
    ]);
  }
  addCurve(mouthAt, 0, 2 * Math.PI, mouthCuts, true);

  // Strip seams: front to rear, cut by the eye on that side.
  for (const e of stripEnds) {
    const s = stripAt(e.side);
    const cuts: Cut[] = [
      { t: e.front, key: `strip${e.side}-front` },
      { t: e.rear, key: `strip${e.side}-rear` },
    ];
    const eye = eyeDomes.find((d) => Math.sign(d.center.x) === e.side)!;
    const [ta, tb] = domeCuts(s, e.front, e.rear, eye);
    cuts.push({ t: ta, key: `${eye.name}-a` }, { t: tb, key: `${eye.name}-b` });
    domeCrossings.set(eye.name, [
      { point: s(ta), key: `${eye.name}-a` },
      { point: s(tb), key: `${eye.name}-b` },
    ]);
    // The piece inside the eye stays: it is the lid seam.
    addCurve(s, e.front, e.rear, cuts, false);
  }
  // Same for the mouth's pieces inside each leg dome.
  for (const d of legDomes) {
    const ia = junction.get(`${d.name}-a`);
    const ib = junction.get(`${d.name}-b`);
    const k = segments.findIndex((seg) => seg.a === ia && seg.b === ib);
    if (k >= 0) segments.splice(k, 1);
  }

  // Head/back seam: the great arc between the eyes' facing points.
  const facing = (from: Dome, to: Dome) => {
    const c = from.center.clone().normalize();
    const toward = to.center.clone().sub(c.clone().multiplyScalar(to.center.dot(c))).normalize();
    return c.multiplyScalar(Math.cos(from.radius)).addScaledVector(toward, Math.sin(from.radius));
  };
  const [eyeL, eyeR] = eyeDomes;
  const crossL = facing(eyeL, eyeR);
  const crossR = facing(eyeR, eyeL);
  domeCrossings.get(eyeL.name)!.push({ point: crossL, key: `${eyeL.name}-c` });
  domeCrossings.get(eyeR.name)!.push({ point: crossR, key: `${eyeR.name}-c` });
  const crossAngle = crossL.angleTo(crossR);
  const crossAxis = new Vector3().crossVectors(crossL, crossR).normalize();
  addCurve(
    (t) => crossL.clone().applyAxisAngle(crossAxis, t * crossAngle),
    0,
    1,
    [
      { t: 0, key: `${eyeL.name}-c` },
      { t: 1, key: `${eyeR.name}-c` },
    ],
    false,
  );

  // Dome base circles, cut where seams meet them.
  for (const d of L.domes) {
    const crossing = domeCrossings.get(d.name)!;
    const frame = circleFrame(d.center);
    const circleAt = (t: number) => circlePoint(frame, d.radius, t);
    const angleOf = (v: Vector3) => {
      const q = v.clone().sub(frame.c.clone().multiplyScalar(v.dot(frame.c)));
      return wrap(Math.atan2(q.dot(frame.v), q.dot(frame.u)));
    };
    const cuts = crossing.map(({ point, key }) => ({ t: angleOf(point), key }));
    addCurve(circleAt, 0, 2 * Math.PI, cuts, true);
  }

  const positions = new Float32Array(points.length * 3);
  points.forEach((v, i) => positions.set([v.x, v.y, v.z], i * 3));
  const { panels: rawLoops } = enumerateFaces(segments, positions);
  const graphEdges = segments.flatMap((s) => s.path.slice(1).map((v, k) => [s.path[k], v] as const));
  const loops = pruneSpuriousFace(rawLoops, { vertices: new Set(junction.values()), edges: graphEdges });
  if (loops.length !== PANEL_NAMES.length) {
    throw new Error(`frog seams made ${loops.length} panels, expected ${PANEL_NAMES.length}`);
  }

  const ordered = namePanels(loops, points, L);
  const topo = importedBallTopology(
    points.map((v) => [v.x, v.y, v.z] as const),
    ordered,
    radius,
  );
  // importedBallTopology numbers panels by shape; the frog's ids follow
  // PANEL_NAMES so colours and selections survive slider changes.
  topo.panels.forEach((panel, i) => {
    panel.label = PANEL_LABELS[PANEL_NAMES[i]];
    const id = panelId(i, "polygon");
    for (const e of topo.edges) {
      if (e.panelA === panel.id) e.panelA = id;
      if (e.panelB === panel.id) e.panelB = id;
    }
    panel.id = id;
  });
  return topo;
}

/** Order the face loops as PANEL_NAMES, by where each one's middle points. */
function namePanels(loops: number[][], points: Vector3[], L: Layout): number[][] {
  const middle = (loop: number[]) => {
    const area = new Vector3();
    for (let i = 0; i < loop.length; i++) {
      area.add(new Vector3().crossVectors(points[loop[i]], points[loop[(i + 1) % loop.length]]));
    }
    return area.normalize();
  };
  const remaining = loops.map((loop) => ({ loop, mid: middle(loop) }));
  const take = (score: (mid: Vector3) => number) => {
    let best = 0;
    for (let i = 1; i < remaining.length; i++) if (score(remaining[i].mid) > score(remaining[best].mid)) best = i;
    return remaining.splice(best, 1)[0].loop;
  };
  const byName = new Map<PanelName, number[]>();
  for (const d of L.domes) {
    if (!d.name.startsWith("eye")) {
      byName.set(d.name, take((m) => m.dot(d.center)));
      continue;
    }
    // Each eye is two panels either side of its strip seam: the lid toward
    // the frog's middle, the eyeball outward.
    const side = Math.sign(d.center.x);
    const near = (m: Vector3) => (m.angleTo(d.center) < d.radius ? 1 : 0);
    byName.set(d.name, take((m) => near(m) * 10 + m.x * side));
    byName.set(d.name === "eyeL" ? "lidL" : "lidR", take((m) => near(m) * 10 - m.x * side));
  }
  byName.set("belly", take((m) => -m.y));
  byName.set("head", take((m) => m.y + m.z - 2 * Math.abs(m.x)));
  byName.set("back", take((m) => m.y - m.z - 2 * Math.abs(m.x)));
  byName.set("sideL", take((m) => m.x));
  byName.set("sideR", remaining.splice(0, 1)[0].loop);
  return PANEL_NAMES.map((n) => byName.get(n)!);
}

/**
 * The frog's shape: each sphere point pushed out to the body's surface plus
 * any dome over it. Domes rise as (1 − t²)^0.6 over their base, so each meets
 * the body in a crease, right on its seam.
 */
export function frogDisplace(params: Partial<FrogParams> = {}): (v: Vector3) => void {
  const L = layout({ ...FROG_DEFAULTS, ...params });
  const { ax, ayTop, ayBottom, az } = L.body;
  return (v) => {
    const u = v.clone().normalize();
    const ay = u.y > 0 ? ayTop : ayBottom;
    let r = 1 / Math.sqrt((u.x / ax) ** 2 + (u.y / ay) ** 2 + (u.z / az) ** 2);
    for (const d of L.domes) {
      const t = u.angleTo(d.center) / d.radius;
      if (t < 1) r += d.height * (1 - t * t) ** 0.6;
    }
    v.copy(u.multiplyScalar(r));
  };
}

export function frogColors(topo: PanelTopology): PanelColors {
  const color: Record<PanelName, string> = {
    belly: "#c8ba56",
    head: "#34432e",
    back: "#34432e",
    sideL: "#4a8c1c",
    sideR: "#4a8c1c",
    eyeL: "#e8b800",
    eyeR: "#e8b800",
    lidL: "#4a8c1c",
    lidR: "#4a8c1c",
    thighL: "#4a8c1c",
    thighR: "#4a8c1c",
    footL: "#34432e",
    footR: "#34432e",
  };
  const out: PanelColors = {};
  topo.panels.forEach((p, i) => (out[p.id] = color[PANEL_NAMES[i]]));
  return out;
}

function circleFrame(center: Vector3) {
  const c = center.clone().normalize();
  const helper = Math.abs(c.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const u = new Vector3().crossVectors(helper, c).normalize();
  const v = new Vector3().crossVectors(c, u);
  return { c, u, v };
}

/** The circle at angular radius `r` about the frame's centre, CCW seen from outside. */
function circlePoint(f: ReturnType<typeof circleFrame>, r: number, t: number): Vector3 {
  return f.c
    .clone()
    .multiplyScalar(Math.cos(r))
    .addScaledVector(f.u, Math.sin(r) * Math.cos(t))
    .addScaledVector(f.v, Math.sin(r) * Math.sin(t));
}

function arcLength(at: (t: number) => Vector3, t0: number, t1: number): number {
  let len = 0;
  let prev = at(t0);
  for (let k = 1; k <= 32; k++) {
    const next = at(t0 + ((t1 - t0) * k) / 32);
    len += prev.angleTo(next);
    prev = next;
  }
  return len;
}

/** A root of f in [a, b] by bisection (f must change sign; `loose` takes the nearest sign change). */
function bisect(f: (t: number) => number, a: number, b: number, loose = false): number {
  let fa = f(a);
  if (loose) {
    // Walk in from `a` to the first sign change.
    const n = 64;
    for (let k = 1; k <= n; k++) {
      const t = a + ((b - a) * k) / n;
      const ft = f(t);
      if (Math.sign(ft) !== Math.sign(fa)) {
        b = t;
        break;
      }
      a = t;
      fa = ft;
    }
  }
  for (let i = 0; i < 60; i++) {
    const m = (a + b) / 2;
    const fm = f(m);
    if (Math.sign(fm) === Math.sign(fa)) {
      a = m;
      fa = fm;
    } else {
      b = m;
    }
  }
  return (a + b) / 2;
}
