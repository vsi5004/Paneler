import type { Document } from "@gltf-transform/core";
import {
  presetById,
  resolvePresetParams,
  type PresetParams,
} from "@/lib/topology/presets";
import { subdivideTopology, puffPanels } from "@/lib/mesh/subdivide";
import { projectToSphere } from "@/lib/mesh/projectToSphere";
import { buildGlbDocument } from "@/lib/glb/build";
import { Vector3 } from "three";
import type { PanelColors, PanelTopology } from "@/lib/types";

export const SPHERE_RADIUS = 2;
export const TARGET_TOTAL_TRIANGLES = 30_000;
/**
 * Mesh budget while a Shape slider is being dragged. Full quality: giant
 * fan-triangulated panels (the Baseball's hemispheres) show chord-sag
 * creases at reduced resolution, and a lumpy mid-drag state reads as a
 * bug. Full regen + reload measures ~100ms — acceptable behind the drag
 * debounce. Lower this again if a preset ever makes dragging stutter.
 */
export const DRAFT_TOTAL_TRIANGLES = TARGET_TOTAL_TRIANGLES;
export const PANEL_PUFF = 0.06;
const FLAT_PANEL_LEVEL = 8;

export interface GenerateOptions {
  /** Subdivision budget; defaults to full quality. */
  targetTriangles?: number;
}

/**
 * Centre a real-surface design and scale it to the sphere designs' radius, so
 * the viewer's camera, lights and GIF orbit frame it the same way.
 */
function fitToSphereFrame(topo: PanelTopology): PanelTopology {
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const v of topo.vertices) {
    min.min(v);
    max.max(v);
  }
  const center = min.add(max).multiplyScalar(0.5);
  let radius = 0;
  for (const v of topo.vertices) radius = Math.max(radius, v.distanceTo(center));
  const k = radius > 0 ? SPHERE_RADIUS / radius : 1;
  const fit = (v: Vector3) => v.clone().sub(center).multiplyScalar(k);
  return {
    ...topo,
    vertices: topo.vertices.map(fit),
    ...(topo.surface
      ? {
          surface: new Map(
            [...topo.surface].map(([id, s]) => [id, { ...s, positions: s.positions.map(fit) }]),
          ),
        }
      : {}),
  };
}

/**
 * A topology carrying its own surface (an import) as the subdivided form
 * buildGlbDocument expects: one shared vertex pool with corners first, each
 * panel's triangles, and each seam's boundary path between corners.
 */
function surfaceRenderTopology(topo: PanelTopology): PanelTopology {
  const pool = topo.vertices.map((v) => v.clone());
  const triangles = new Map<string, [number, number, number][]>();
  const arcs = new Map<string, number[]>();
  for (const panel of topo.panels) {
    const s = topo.surface!.get(panel.id)!;
    const global = new Map<number, number>();
    s.corners.forEach((l, i) => global.set(l, panel.vertexIndices[i]));
    const g = (l: number) => {
      let i = global.get(l);
      if (i === undefined) {
        i = pool.length;
        pool.push(s.positions[l].clone());
        global.set(l, i);
      }
      return i;
    };
    triangles.set(panel.id, s.triangles.map(([a, b, c]) => [g(a), g(b), g(c)]));
    const corners = new Set(panel.vertexIndices);
    const loop = outlineOf(s.triangles).map(g);
    const first = loop.findIndex((v) => corners.has(v));
    if (first < 0) continue;
    const ring = [...loop.slice(first), ...loop.slice(0, first), loop[first]];
    let start = 0;
    for (let i = 1; i < ring.length; i++) {
      if (!corners.has(ring[i])) continue;
      const path = ring.slice(start, i + 1);
      const [lo, hi] = [path[0], path[path.length - 1]].sort((x, y) => x - y);
      const key = `${lo}-${hi}`;
      if (!arcs.has(key)) arcs.set(key, path[0] === lo ? path : [...path].reverse());
      start = i;
    }
  }
  const out = { ...topo, vertices: pool } as PanelTopology & {
    _triangles?: Map<string, [number, number, number][]>;
    _boundaryArcs?: Map<string, number[]>;
  };
  out._triangles = triangles;
  out._boundaryArcs = arcs;
  return out;
}

/** A one-piece mesh's outline, wound with its triangles. */
function outlineOf(tris: [number, number, number][]): number[] {
  const count = new Map<string, number>();
  const key = (u: number, v: number) => (u < v ? `${u}-${v}` : `${v}-${u}`);
  for (const [a, b, c] of tris) for (const [u, v] of [[a, b], [b, c], [c, a]]) count.set(key(u, v), (count.get(key(u, v)) ?? 0) + 1);
  const next = new Map<number, number>();
  for (const [a, b, c] of tris) for (const [u, v] of [[a, b], [b, c], [c, a]]) if (count.get(key(u, v)) === 1) next.set(u, v);
  const start = next.keys().next().value;
  if (start === undefined) return [];
  const loop = [start];
  for (let v = next.get(start); v !== undefined && v !== start && loop.length <= next.size; v = next.get(v)) loop.push(v);
  return loop;
}

function totalFanTriangles(topo: PanelTopology): number {
  return topo.panels.reduce((sum, p) => sum + p.vertexIndices.length, 0);
}

/**
 * Run a preset generator through the full pipeline (topology → subdivide →
 * sphere-project → puff → GLB document) with the given shape param values.
 * Shared by the build-time bake script and the runtime Shape sliders so a
 * regenerated design is bit-compatible with a baked template.
 *
 * The resolved params are embedded in the document's asset extras
 * (`asset.extras.paneler`), which makes the output GLB self-describing: the
 * designer can re-run this with new values, and template defaults are changed
 * by re-baking (or hand-editing) the template GLB.
 */
export function generateTemplateDocument(
  presetId: string,
  params?: PresetParams,
  panelColors?: PanelColors,
  options: GenerateOptions = {},
): Document {
  const preset = presetById(presetId);
  if (!preset) {
    throw new Error(`generateTemplateDocument: unknown preset "${presetId}"`);
  }
  const resolved = resolvePresetParams(preset, params);
  const topology = preset.topology(1, resolved);

  return generateDocumentFromTopology(topology, {
    assetName: presetId,
    panelColors: preset.defaultColors
      ? { ...preset.defaultColors(topology, resolved), ...panelColors }
      : panelColors,
    design: { presetId, params: resolved },
    warp: preset.warp?.(resolved),
    ...(preset.projectToSphere === false ? { projectToSphere: false } : {}),
    ...(preset.displace ? { displace: preset.displace(resolved) } : {}),
    ...options,
  });
}

/**
 * The preset-independent tail of the pipeline (topology → subdivide →
 * sphere-project → puff → GLB document). Used directly for foreign ball
 * GLBs whose panel topology was extracted at import time — those have
 * no preset provenance, so `design` is omitted and the result carries
 * no Shape sliders, exactly like a Blender upload.
 */
export function generateDocumentFromTopology(
  raw: PanelTopology,
  options: GenerateOptions & {
    assetName: string;
    panelColors?: PanelColors;
    design?: { presetId: string; params: PresetParams };
    /** Applied to every subdivided vertex before projection (see PresetEntry.warp). */
    warp?: (v: Vector3) => void;
    /**
     * false: keep the real shape. Panels stay flat faces (no sphere
     * projection, no puff) and the GLB is marked as a real surface.
     */
    projectToSphere?: boolean;
    /**
     * Push every vertex of the sphere mesh out to a real shape (see
     * PresetEntry.displace); the GLB is then marked as a real surface.
     */
    displace?: (v: Vector3) => void;
  },
): Document {
  if (options.projectToSphere === false) {
    // An imported surface is used as is. A preset's flat faces need no
    // curvature budget: a modest grid keeps the suede texture even and the
    // flatten solve quick.
    const fitted = fitToSphereFrame(raw);
    const subdivided = fitted.surface
      ? surfaceRenderTopology(fitted)
      : subdivideTopology(fitted, FLAT_PANEL_LEVEL, { flat: true });
    return buildGlbDocument(subdivided, {
      assetName: options.assetName,
      panelColors: options.panelColors,
      design: options.design,
      surface: true,
    });
  }
  const target = options.targetTriangles ?? TARGET_TOTAL_TRIANGLES;
  const level = Math.max(1, Math.ceil(Math.sqrt(target / totalFanTriangles(raw))));
  // A warp's contract is convex input panels (see PresetEntry.warp).
  const subdivided = subdivideTopology(raw, level, {
    allowDenseFans: Boolean(options.warp),
  });
  if (options.warp) for (const v of subdivided.vertices) options.warp(v);
  projectToSphere(subdivided, SPHERE_RADIUS);
  if (options.displace) {
    for (const v of subdivided.vertices) options.displace(v);
    return buildGlbDocument(fitToSphereFrame(subdivided), {
      assetName: options.assetName,
      panelColors: options.panelColors,
      design: options.design,
      surface: true,
    });
  }
  puffPanels(subdivided, SPHERE_RADIUS, PANEL_PUFF);

  return buildGlbDocument(subdivided, {
    assetName: options.assetName,
    panelColors: options.panelColors,
    design: options.design,
  });
}
