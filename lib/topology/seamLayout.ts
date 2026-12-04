import { Vector3 } from "three";
import { enumerateFaces, pruneSpuriousFace } from "@/scripts/lib/planar-dual";
import type { CurveSegment } from "@/scripts/lib/types";
import { importedBallTopology } from "./importedBall";
import { panelId, type PanelTopology } from "@/lib/types";

/**
 * Panels from seams drawn on the unit sphere: curves, plus domes (circles)
 * centred on them. A design describes its seams and names each panel by a
 * point inside it; this cuts the curves where they meet, finds the panels and
 * builds the topology with ids frozen to the panel list's order.
 *
 * Only curve-dome crossings are found automatically. Where two curves meet,
 * one must end on the other (`start`/`end`), and curves ending at the same
 * point share a junction `key`.
 */

export interface SeamEnd {
  /** The curve or dome this end lies on. */
  on: string;
  /** Shared by every curve end at the same point. */
  key?: string;
}

export interface SeamCurve {
  name: string;
  at: (t: number) => Vector3;
  t0: number;
  t1: number;
  closed?: boolean;
  start?: SeamEnd;
  end?: SeamEnd;
}

export interface SeamDome {
  name: string;
  center: Vector3;
  /** Angular radius of the base circle. */
  radius: number;
  /** Curves whose pieces inside the dome stay as seams (an eye split in two). */
  keepInside?: string[];
}

export interface SeamPanel {
  name: string;
  /** A direction inside the panel. */
  probe: Vector3;
  label?: string;
}

/** Seam sample spacing on the unit sphere. */
const STEP = (3 * Math.PI) / 180;
const SAMPLES = 1500;

export function buildSeamLayout(
  curves: SeamCurve[],
  domes: SeamDome[],
  panels: SeamPanel[],
  radius = 1,
): PanelTopology {
  const points: Vector3[] = [];
  const add = (v: Vector3) => points.push(v.clone().normalize()) - 1;
  const junction = new Map<string, number>();
  const junctionIndex = (key: string, v: Vector3) => {
    let i = junction.get(key);
    if (i === undefined) {
      i = add(v);
      junction.set(key, i);
    }
    return i;
  };
  const domeByName = new Map(domes.map((d) => [d.name, d]));
  const onDome = new Map<string, Map<string, Vector3>>(domes.map((d) => [d.name, new Map()]));
  const onCurve = new Map<string, Map<string, Vector3>>(curves.map((c) => [c.name, new Map()]));
  const endKey = (c: SeamCurve, which: "start" | "end") => c[which]?.key ?? `${c.name}:${which}`;

  // Curve ends lying on another curve or dome become cuts there.
  for (const c of curves) {
    for (const which of ["start", "end"] as const) {
      const e = c[which];
      if (!e) continue;
      const point = c.at(which === "start" ? c.t0 : c.t1);
      const host = domeByName.has(e.on) ? onDome.get(e.on) : onCurve.get(e.on);
      if (!host) throw new Error(`seam ${c.name} ends on unknown ${e.on}`);
      host.set(endKey(c, which), point);
    }
  }

  type Cut = { t: number; key: string };
  const segments: CurveSegment[] = [];
  const cutCurve = (c: SeamCurve, cuts: Cut[], insideOf: (v: Vector3) => boolean) => {
    const span = c.t1 - c.t0;
    const sorted = [...new Map(cuts.map((x) => [x.key, x])).values()].sort((a, b) => a.t - b.t);
    if (c.closed && sorted.length === 0) throw new Error(`closed seam ${c.name} meets nothing`);
    const pieces: [Cut, Cut][] = [];
    for (let i = 0; i + 1 < sorted.length; i++) pieces.push([sorted[i], sorted[i + 1]]);
    if (c.closed) {
      const first = sorted[0];
      pieces.push([sorted[sorted.length - 1], { t: first.t + span, key: first.key }]);
    }
    for (const [a, b] of pieces) {
      if (insideOf(c.at((a.t + b.t) / 2))) continue;
      const ia = junctionIndex(a.key, c.at(a.t));
      const ib = junctionIndex(b.key, c.at(b.t));
      const n = Math.max(2, Math.ceil(arcLength(c.at, a.t, b.t) / STEP));
      const path = [ia];
      for (let k = 1; k < n; k++) path.push(add(c.at(a.t + ((b.t - a.t) * k) / n)));
      path.push(ib);
      segments.push({ a: ia, b: ib, path });
    }
  };

  for (const c of curves) {
    const cuts: Cut[] = [];
    if (!c.closed) {
      cuts.push({ t: c.t0, key: endKey(c, "start") }, { t: c.t1, key: endKey(c, "end") });
    }
    for (const [key, point] of onCurve.get(c.name)!) cuts.push({ t: paramOf(c, point), key });
    for (const d of domes) {
      const skipNear = [c.start?.on === d.name ? c.t0 : null, c.end?.on === d.name ? c.t1 : null];
      crossings(c, d, skipNear).forEach((t, k) => {
        const key = `${d.name}~${c.name}~${k}`;
        cuts.push({ t, key });
        onDome.get(d.name)!.set(key, c.at(t));
      });
    }
    cutCurve(c, cuts, (v) => domes.some((d) => v.angleTo(d.center) < d.radius && !d.keepInside?.includes(c.name)));
  }
  for (const d of domes) {
    const circle = circleCurve(d);
    const cuts = [...onDome.get(d.name)!].map(([key, point]) => ({ t: paramOf(circle, point), key }));
    if (cuts.length === 0) throw new Error(`dome ${d.name} touches no seam`);
    // A dome inside another (a pupil in an eye) keeps its whole outline.
    cutCurve(circle, cuts, () => false);
  }

  const positions = new Float32Array(points.length * 3);
  points.forEach((v, i) => positions.set([v.x, v.y, v.z], i * 3));
  const { panels: rawLoops } = enumerateFaces(segments, positions);
  const edges = segments.flatMap((s) => s.path.slice(1).map((v, k) => [s.path[k], v] as const));
  const loops = pruneSpuriousFace(rawLoops, { vertices: new Set(junction.values()), edges });
  if (loops.length !== panels.length) {
    throw new Error(`seams made ${loops.length} panels, expected ${panels.length}`);
  }

  const ordered = panels.map((p) => {
    const hits = loops.filter((loop) => winds(loop, points, p.probe.clone().normalize()));
    if (hits.length !== 1) throw new Error(`panel ${p.name}: its probe lies in ${hits.length} panels`);
    return hits[0];
  });
  if (new Set(ordered).size !== ordered.length) throw new Error("two panels share a probe's panel");

  const topo = importedBallTopology(points.map((v) => [v.x, v.y, v.z] as const), ordered, radius);
  topo.panels.forEach((panel, i) => {
    const id = panelId(i, "polygon");
    for (const e of topo.edges) {
      if (e.panelA === panel.id) e.panelA = id;
      if (e.panelB === panel.id) e.panelB = id;
    }
    panel.id = id;
    if (panels[i].label) panel.label = panels[i].label;
  });
  return topo;
}

/** Where a curve crosses a dome's base circle (sign changes of distance − radius). */
function crossings(c: SeamCurve, d: SeamDome, skipNear: (number | null)[]): number[] {
  const f = (t: number) => c.at(t).angleTo(d.center) - d.radius;
  const span = c.t1 - c.t0;
  const margin = span * 0.002;
  const out: number[] = [];
  let ta = c.t0;
  let fa = f(ta);
  for (let k = 1; k <= SAMPLES; k++) {
    const tb = c.t0 + (span * k) / SAMPLES;
    const fb = f(tb);
    if (Math.sign(fa) !== Math.sign(fb) && fa !== 0) {
      let lo = ta;
      let hi = tb;
      let flo = fa;
      for (let i = 0; i < 60; i++) {
        const m = (lo + hi) / 2;
        const fm = f(m);
        if (Math.sign(fm) === Math.sign(flo)) {
          lo = m;
          flo = fm;
        } else hi = m;
      }
      const t = (lo + hi) / 2;
      if (!skipNear.some((s) => s !== null && Math.abs(t - s) < margin)) out.push(t);
    }
    ta = tb;
    fa = fb;
  }
  return out;
}

/** The parameter of the curve point nearest `p`. */
function paramOf(c: SeamCurve, p: Vector3): number {
  const span = c.t1 - c.t0;
  let best = c.t0;
  let bestD = Infinity;
  for (let k = 0; k <= SAMPLES; k++) {
    const t = c.t0 + (span * k) / SAMPLES;
    const d = c.at(t).angleTo(p);
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  let lo = best - span / SAMPLES;
  let hi = best + span / SAMPLES;
  for (let i = 0; i < 60; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (c.at(m1).angleTo(p) < c.at(m2).angleTo(p)) hi = m2;
    else lo = m1;
  }
  const t = (lo + hi) / 2;
  return c.closed ? c.t0 + ((((t - c.t0) % span) + span) % span) : Math.max(c.t0, Math.min(c.t1, t));
}

function circleCurve(d: SeamDome): SeamCurve {
  const c = d.center.clone().normalize();
  const helper = Math.abs(c.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const u = new Vector3().crossVectors(helper, c).normalize();
  const v = new Vector3().crossVectors(c, u);
  return {
    name: `${d.name}:circle`,
    closed: true,
    t0: 0,
    t1: 2 * Math.PI,
    at: (t) =>
      c
        .clone()
        .multiplyScalar(Math.cos(d.radius))
        .addScaledVector(u, Math.sin(d.radius) * Math.cos(t))
        .addScaledVector(v, Math.sin(d.radius) * Math.sin(t)),
  };
}

/** Whether a panel loop (CCW seen from outside) winds once around `probe`. */
function winds(loop: number[], points: Vector3[], probe: Vector3): boolean {
  const helper = Math.abs(probe.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const e1 = new Vector3().crossVectors(helper, probe).normalize();
  const e2 = new Vector3().crossVectors(probe, e1);
  let total = 0;
  let prev = Math.atan2(points[loop[loop.length - 1]].dot(e2), points[loop[loop.length - 1]].dot(e1));
  for (const i of loop) {
    const a = Math.atan2(points[i].dot(e2), points[i].dot(e1));
    let d = a - prev;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    total += d;
    prev = a;
  }
  return total > Math.PI;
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

/** Great-circle arc from a to b, t in [0, 1]. */
export function arc(a: Vector3, b: Vector3): (t: number) => Vector3 {
  const p = a.clone().normalize();
  const q = b.clone().normalize();
  const angle = p.angleTo(q);
  const axis = new Vector3().crossVectors(p, q).normalize();
  return (t) => p.clone().applyAxisAngle(axis, t * angle);
}

/** The point on a dome's base circle in the direction of `toward`. */
export function onCircle(center: Vector3, radius: number, toward: Vector3): Vector3 {
  const c = center.clone().normalize();
  const dir = toward.clone().sub(c.clone().multiplyScalar(toward.dot(c))).normalize();
  return c.multiplyScalar(Math.cos(radius)).addScaledVector(dir, Math.sin(radius));
}
