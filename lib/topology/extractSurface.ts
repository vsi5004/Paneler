import type { Document, Node } from "@gltf-transform/core";
import { Matrix4, Vector3 } from "three";
import {
  panelId,
  shapeForVertexCount,
  type Panel,
  type PanelEdge,
  type PanelSurface,
  type PanelTopology,
} from "@/lib/types";

/**
 * On a seam between two flat panels, samples within this fraction of the
 * model's size of a straight line are dropped.
 */
const SEAM_SIMPLIFY = 1e-3;
/** Vertices closer than this fraction of the model's size are the same point. */
const WELD = 1e-5;

/**
 * Read a model that keeps its real shape (the import switch "Project onto a
 * sphere" off). Each mesh object is one panel, as Blender exports a model
 * built from one object per panel. Node transforms are applied, nothing is
 * snapped to a sphere, and the triangles become each panel's surface.
 *
 * Throws with a reason a maker can act on when the model isn't a closed,
 * consistently oriented surface made of one-piece panels.
 */
export function extractSurfaceTopology(doc: Document): PanelTopology {
  const sources = collectPanels(doc);
  if (sources.length < 2) {
    throw new Error("found fewer than 2 mesh objects; export one object per panel");
  }

  // Weld across panels so shared seams share vertices.
  let size = 0;
  {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const s of sources) for (const p of s.positions) { min.min(p); max.max(p); }
    size = max.distanceTo(min) || 1;
  }
  const eps = WELD * size;
  const pool: Vector3[] = [];
  const byKey = new Map<string, number>();
  const weld = (p: Vector3): number => {
    const key = `${Math.round(p.x / eps)},${Math.round(p.y / eps)},${Math.round(p.z / eps)}`;
    let i = byKey.get(key);
    if (i === undefined) {
      i = pool.length;
      pool.push(p.clone());
      byKey.set(key, i);
    }
    return i;
  };
  const panelTris = sources.map((s) => {
    const ids = s.positions.map(weld);
    return s.triangles
      .map(([a, b, c]) => [ids[a], ids[b], ids[c]] as [number, number, number])
      .filter(([a, b, c]) => a !== b && b !== c && c !== a);
  });

  // Closed and manifold: every edge is shared by exactly two triangles,
  // which run it in opposite directions.
  const directed = new Map<string, number>();
  const undirected = new Map<string, number>();
  for (const tris of panelTris) {
    for (const [a, b, c] of tris) {
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        directed.set(`${u}>${v}`, (directed.get(`${u}>${v}`) ?? 0) + 1);
        const k = u < v ? `${u}-${v}` : `${v}-${u}`;
        undirected.set(k, (undirected.get(k) ?? 0) + 1);
      }
    }
  }
  const open = [...undirected.values()].filter((n) => n === 1).length;
  if (open > 0) throw new Error(`the model isn't closed (${open} open edges); fill the gaps between panels`);
  if ([...undirected.values()].some((n) => n > 2)) {
    throw new Error("some edges are shared by more than two faces; the model must be a single closed surface");
  }
  if ([...directed.values()].some((n) => n > 1)) {
    throw new Error("face directions are inconsistent; recalculate normals outside in Blender");
  }

  // Outward-facing: a closed surface wound outward has positive volume.
  let volume = 0;
  for (const tris of panelTris) {
    for (const [a, b, c] of tris) volume += pool[a].dot(new Vector3().crossVectors(pool[b], pool[c]));
  }
  if (volume < 0) for (const tris of panelTris) for (const t of tris) t.reverse();

  const loops = panelTris.map((tris, i) => boundaryLoop(tris, sources[i].name));

  // Corners are where three or more panels meet. Between them, a seam's
  // points can go only where both its panels are flat: a straight seam on a
  // curved panel still flattens to a curve, which the outline must keep.
  const uses = new Map<number, number>();
  for (const loop of loops) for (const v of loop) uses.set(v, (uses.get(v) ?? 0) + 1);
  const flat = panelTris.map((tris) => isPlanar(tris, pool, SEAM_SIMPLIFY * size));
  const panelOfEdge = new Map<string, number>();
  loops.forEach((loop, i) => loop.forEach((v, k) => panelOfEdge.set(`${v}>${loop[(k + 1) % loop.length]}`, i)));
  const keep = new Set<number>();
  for (const [panelIndex, loop] of loops.entries()) {
    const corners = loop.filter((v) => (uses.get(v) ?? 0) >= 3);
    if (corners.length === 0) {
      // A seam with no corners (a two-panel ball): keep every point.
      for (const v of loop) keep.add(v);
      continue;
    }
    const start = loop.indexOf(corners[0]);
    const rotated = [...loop.slice(start), ...loop.slice(0, start), corners[0]];
    let runStart = 0;
    for (let i = 1; i < rotated.length; i++) {
      if ((uses.get(rotated[i]) ?? 0) < 3) continue;
      // Simplify each seam in one direction only, so both panels on it agree.
      const run = rotated.slice(runStart, i + 1);
      const neighbour = panelOfEdge.get(`${run[1]}>${run[0]}`);
      if (!flat[panelIndex] || neighbour === undefined || !flat[neighbour]) {
        for (const v of run) keep.add(v);
        runStart = i;
        continue;
      }
      const forward = run[0] < run[run.length - 1] || (run[0] === run[run.length - 1] && run[1] < run[run.length - 2]);
      const canonical = forward ? run : [...run].reverse();
      for (const k of simplify(canonical, pool, SEAM_SIMPLIFY * size)) keep.add(canonical[k]);
      runStart = i;
    }
  }

  const compact = new Map<number, number>();
  const vertices: Vector3[] = [];
  const panels: Panel[] = [];
  const surface = new Map<string, PanelSurface>();
  loops.forEach((loop, i) => {
    const kept = loop.filter((v) => keep.has(v));
    if (kept.length < 3) throw new Error(`panel "${sources[i].name}" has fewer than 3 corners`);
    const vertexIndices = kept.map((v) => {
      let c = compact.get(v);
      if (c === undefined) {
        c = vertices.length;
        vertices.push(pool[v].clone());
        compact.set(v, c);
      }
      return c;
    });
    const id = panelId(i, shapeForVertexCount(vertexIndices.length));
    panels.push({ id, vertexIndices, shape: shapeForVertexCount(vertexIndices.length) });
    const local = new Map<number, number>();
    const positions: Vector3[] = [];
    const at = (g: number) => {
      let l = local.get(g);
      if (l === undefined) {
        l = positions.length;
        positions.push(pool[g].clone());
        local.set(g, l);
      }
      return l;
    };
    const triangles = panelTris[i].map(([a, b, c]) => [at(a), at(b), at(c)] as [number, number, number]);
    surface.set(id, { positions, triangles, corners: kept.map(at) });
  });

  return { vertices, panels, edges: panelEdges(panels), surface };
}

interface SourcePanel {
  name: string;
  positions: Vector3[];
  triangles: [number, number, number][];
}

function collectPanels(doc: Document): SourcePanel[] {
  const out: SourcePanel[] = [];
  const visit = (node: Node) => {
    const mesh = node.getMesh();
    if (mesh) {
      const world = new Matrix4().fromArray(node.getWorldMatrix());
      for (const [k, prim] of mesh.listPrimitives().entries()) {
        if (prim.getMode() !== 4) continue; // triangles only
        const pos = prim.getAttribute("POSITION")?.getArray();
        if (!pos) continue;
        const positions: Vector3[] = [];
        for (let i = 0; i < pos.length; i += 3) {
          positions.push(new Vector3(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(world));
        }
        const idx = prim.getIndices()?.getArray() ?? Array.from(positions.keys());
        const triangles: [number, number, number][] = [];
        for (let i = 0; i + 2 < idx.length; i += 3) triangles.push([idx[i], idx[i + 1], idx[i + 2]]);
        const name = node.getName() || mesh.getName() || `panel ${out.length + 1}`;
        out.push({ name: mesh.listPrimitives().length > 1 ? `${name} ${k + 1}` : name, positions, triangles });
      }
    }
    for (const child of node.listChildren()) visit(child);
  };
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  for (const node of scene?.listChildren() ?? []) visit(node);
  return out;
}

/** The panel's outline, wound with its triangles; it must be one loop. */
function boundaryLoop(tris: [number, number, number][], name: string): number[] {
  const count = new Map<string, number>();
  for (const [a, b, c] of tris) {
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = u < v ? `${u}-${v}` : `${v}-${u}`;
      count.set(k, (count.get(k) ?? 0) + 1);
    }
  }
  const next = new Map<number, number>();
  for (const [a, b, c] of tris) {
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      if (count.get(u < v ? `${u}-${v}` : `${v}-${u}`) !== 1) continue;
      if (next.has(u)) throw new Error(`panel "${name}" touches itself at a point`);
      next.set(u, v);
    }
  }
  if (next.size === 0) throw new Error(`panel "${name}" has no edge to stitch`);
  const start = next.keys().next().value!;
  const loop = [start];
  for (let v = next.get(start)!; v !== start; v = next.get(v)!) {
    if (v === undefined || loop.length > next.size) throw new Error(`panel "${name}" has a broken outline`);
    loop.push(v);
  }
  if (loop.length !== next.size) throw new Error(`panel "${name}" has a hole or is in pieces`);
  return loop;
}

/** Whether every vertex of the triangles lies within `tol` of one plane. */
function isPlanar(tris: [number, number, number][], pool: Vector3[], tol: number): boolean {
  const ids = [...new Set(tris.flat())];
  const normal = new Vector3();
  const ab = new Vector3();
  const ac = new Vector3();
  for (const [a, b, c] of tris) {
    ab.subVectors(pool[b], pool[a]);
    ac.subVectors(pool[c], pool[a]);
    normal.add(ab.cross(ac));
  }
  if (normal.lengthSq() === 0) return false;
  normal.normalize();
  const origin = pool[ids[0]];
  return ids.every((i) => Math.abs(pool[i].clone().sub(origin).dot(normal)) <= tol);
}

/** Ramer-Douglas-Peucker on a 3D polyline: indices to keep (ends always). */
function simplify(run: number[], pool: Vector3[], tol: number): number[] {
  const kept = new Set([0, run.length - 1]);
  const stack: [number, number][] = [[0, run.length - 1]];
  const ab = new Vector3();
  const ap = new Vector3();
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const a = pool[run[i]];
    ab.subVectors(pool[run[j]], a);
    const len = ab.length();
    let worst = -1;
    let worstD = tol;
    for (let k = i + 1; k < j; k++) {
      ap.subVectors(pool[run[k]], a);
      const d = len > 0 ? ap.clone().cross(ab).length() / len : ap.length();
      if (d > worstD) { worstD = d; worst = k; }
    }
    if (worst >= 0) {
      kept.add(worst);
      stack.push([i, worst], [worst, j]);
    }
  }
  return [...kept].sort((x, y) => x - y);
}

function panelEdges(panels: Panel[]): PanelEdge[] {
  const byKey = new Map<string, PanelEdge>();
  for (const p of panels) {
    const n = p.vertexIndices.length;
    for (let i = 0; i < n; i++) {
      const a = p.vertexIndices[i];
      const b = p.vertexIndices[(i + 1) % n];
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      const hit = byKey.get(key);
      if (hit) hit.panelB = p.id;
      else byKey.set(key, { vertexA: a, vertexB: b, panelA: p.id, panelB: null });
    }
  }
  return [...byKey.values()];
}
