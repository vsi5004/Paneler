import { Vector3 } from "three";
import { Point as CdtPoint, SweepContext } from "poly2tri";
import type { Panel, PanelSurface } from "@/lib/types";

/** Panels with more vertices than this flatten on a coarse copy. */
const MAX_VERTS = 900;
/** Interior points the coarse copy aims for. */
const TARGET_INTERIOR = 500;

class IndexedPoint extends CdtPoint {
  constructor(x: number, y: number, public index: number) {
    super(x, y);
  }
}

/**
 * A coarse copy of a real-surface panel for flattening: its outline (every
 * seam point, so the flat outline is exact there) plus an even grid of
 * interior points lifted onto the surface. A render mesh of ~6k vertices took
 * ~1s a panel to flatten; this takes a few tens of milliseconds.
 *
 * Null when the panel is small enough to flatten as is, or when its best-fit
 * plane is a poor chart of it (it then flattens as is).
 */
export function coarseFlattenMesh(
  panel: Panel,
  surface: PanelSurface,
): {
  positions3D: Vector3[];
  triangles: [number, number, number][];
  boundaryMeshIndex: Map<number, number>;
} | null {
  const { positions, triangles } = surface;
  if (positions.length <= MAX_VERTS) return null;

  // The chart: the panel seen from its best-fit normal, else from its own
  // centre (better for a dome on a round body, whose steep base wall made the
  // best-fit view's outline cross itself), else halfway between. A view is
  // usable when its outline is simple and under 2% of the area folds over
  // (the lift below skips folded triangles, which is close enough for a few
  // on the steepest edges).
  const normal = new Vector3();
  const ab = new Vector3();
  const ac = new Vector3();
  for (const [a, b, c] of triangles) {
    ab.subVectors(positions[b], positions[a]);
    ac.subVectors(positions[c], positions[a]);
    normal.add(ab.cross(ac));
  }
  if (normal.lengthSq() === 0) return null;
  normal.normalize();
  const radial = positions.reduce((m, p) => m.add(p), new Vector3()).normalize();
  const views = [normal, radial, normal.clone().add(radial).normalize()];
  const chart = views.map((n) => planeChart(positions, triangles, surface.corners, n)).find((c) => c !== null);
  if (!chart) return null;
  const { px, py } = chart;
  const signed = (a: number, b: number, c: number) =>
    (px[b] - px[a]) * (py[c] - py[a]) - (py[b] - py[a]) * (px[c] - px[a]);

  const contour = surface.corners.map((i, k) => new IndexedPoint(px[i], py[i], k));
  let area = 0;
  let perimeter = 0;
  for (let i = 0; i < contour.length; i++) {
    const a = contour[i];
    const b = contour[(i + 1) % contour.length];
    area += a.x * b.y - b.x * a.y;
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  }
  area = Math.abs(area) / 2;
  const h = Math.max(perimeter / contour.length, Math.sqrt((area * 1.155) / TARGET_INTERIOR));

  const inside = (x: number, y: number) => {
    let hit = false;
    for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
      const a = contour[i];
      const b = contour[j];
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
    }
    return hit;
  };
  const clearance = (x: number, y: number) => {
    let best = Infinity;
    for (let i = 0; i < contour.length; i++) {
      const a = contour[i];
      const b = contour[(i + 1) % contour.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1e-18)));
      best = Math.min(best, Math.hypot(x - a.x - dx * t, y - a.y - dy * t));
    }
    return best;
  };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of contour) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const interior: { x: number; y: number }[] = [];
  const rowStep = h * 0.866;
  for (let row = 0, y = minY + rowStep / 2; y < maxY; y += rowStep, row++) {
    for (let x = minX + (row % 2 ? h / 2 : 0) + h / 4; x < maxX; x += h) {
      if (inside(x, y) && clearance(x, y) > 0.5 * h) interior.push({ x, y });
    }
  }

  // Lift each interior point onto the surface: the dense triangle it falls
  // in, found through a bucket grid.
  const cellSize = h;
  const buckets = new Map<string, number[]>();
  triangles.forEach(([a, b, c], t) => {
    const x0 = Math.floor(Math.min(px[a], px[b], px[c]) / cellSize);
    const x1 = Math.floor(Math.max(px[a], px[b], px[c]) / cellSize);
    const y0 = Math.floor(Math.min(py[a], py[b], py[c]) / cellSize);
    const y1 = Math.floor(Math.max(py[a], py[b], py[c]) / cellSize);
    for (let i = x0; i <= x1; i++) {
      for (let j = y0; j <= y1; j++) {
        const k = `${i}:${j}`;
        const list = buckets.get(k);
        if (list) list.push(t);
        else buckets.set(k, [t]);
      }
    }
  });
  // Search the plane's upright triangles only: a folded one would give the
  // point's position on the wrong layer.
  const lift = (x: number, y: number): Vector3 | null => {
    for (const t of buckets.get(`${Math.floor(x / cellSize)}:${Math.floor(y / cellSize)}`) ?? []) {
      const [a, b, c] = triangles[t];
      const d = signed(a, b, c);
      const wa = ((px[b] - x) * (py[c] - y) - (py[b] - y) * (px[c] - x)) / d;
      const wb = ((px[c] - x) * (py[a] - y) - (py[c] - y) * (px[a] - x)) / d;
      const wc = 1 - wa - wb;
      if (d > 0 && wa >= -1e-9 && wb >= -1e-9 && wc >= -1e-9) {
        return positions[a].clone().multiplyScalar(wa).addScaledVector(positions[b], wb).addScaledVector(positions[c], wc);
      }
    }
    return null;
  };

  const positions3D = surface.corners.map((i) => positions[i].clone());
  const steiner: IndexedPoint[] = [];
  for (const p of interior) {
    const q = lift(p.x, p.y);
    if (!q) continue;
    steiner.push(new IndexedPoint(p.x, p.y, positions3D.length));
    positions3D.push(q);
  }

  const out: [number, number, number][] = [];
  try {
    const sweep = new SweepContext(contour);
    for (const p of steiner) sweep.addPoint(p);
    sweep.triangulate();
    for (const tri of sweep.getTriangles()) {
      const [p0, p1, p2] = ([0, 1, 2] as const).map((k) => tri.getPoint(k) as IndexedPoint);
      const ccw = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x) >= 0;
      out.push(ccw ? [p0.index, p1.index, p2.index] : [p0.index, p2.index, p1.index]);
    }
  } catch {
    return null;
  }

  const boundaryMeshIndex = new Map<number, number>();
  panel.vertexIndices.forEach((vi, k) => boundaryMeshIndex.set(vi, k));
  return { positions3D, triangles: out, boundaryMeshIndex };
}

/**
 * The panel projected along `n` (u × v = n, so CCW is the outward winding),
 * or null when its outline crosses itself or over 2% of its area folds.
 */
function planeChart(
  positions: Vector3[],
  triangles: [number, number, number][],
  corners: number[],
  n: Vector3,
): { px: number[]; py: number[] } | null {
  if (n.lengthSq() === 0) return null;
  const helper = Math.abs(n.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const u = new Vector3().crossVectors(helper, n).normalize();
  const v = new Vector3().crossVectors(n, u);
  const px = positions.map((p) => p.dot(u));
  const py = positions.map((p) => p.dot(v));
  let total = 0;
  let folded = 0;
  for (const [a, b, c] of triangles) {
    const d = (px[b] - px[a]) * (py[c] - py[a]) - (py[b] - py[a]) * (px[c] - px[a]);
    total += Math.abs(d);
    if (d <= 0) folded += Math.abs(d);
  }
  if (folded > 0.02 * total) return null;
  const m = corners.length;
  const side = (i: number, j: number, k: number) =>
    Math.sign((px[corners[j]] - px[corners[i]]) * (py[corners[k]] - py[corners[i]]) - (py[corners[j]] - py[corners[i]]) * (px[corners[k]] - px[corners[i]]));
  for (let i = 0; i < m; i++) {
    for (let j = i + 2; j < m; j++) {
      if (i === 0 && j === m - 1) continue;
      const [a, b, c, d] = [i, (i + 1) % m, j, (j + 1) % m];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return null;
    }
  }
  return { px, py };
}
