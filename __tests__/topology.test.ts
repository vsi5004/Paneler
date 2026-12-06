import { describe, expect, it } from "vitest";
import { Vector3 } from "three";

import {
  cube,
  cuboctahedron,
  dodecahedron,
  icosahedron,
  octahedron,
  rhombicDodecahedron,
  rhombicuboctahedron,
  rhombicuboctahedronShortAngle,
  tetrahedron,
  presetById,
  resolvePresetParams,
  PRESETS,
} from "@/lib/topology/presets";
import { morphFeaturePanels } from "@/lib/topology/panelScaleWarp";
import { goldberg11, goldbergClassI, gp2ShortEdgeAngle } from "@/lib/topology/goldberg";
import { projectToSphere } from "@/lib/mesh/projectToSphere";
import { subdivideTopology, getPanelTriangles } from "@/lib/mesh/subdivide";
import { groupPanelsByCongruence } from "@/lib/laser/congruence";
import { seamMm } from "@/lib/laser/lengthSlider";
import { isWavyPanel } from "@/lib/types";

describe("topology presets", () => {
  it("tetrahedron has 4 panels, all triangles", () => {
    const t = tetrahedron();
    expect(t.panels).toHaveLength(4);
    expect(t.panels.every((p) => p.shape === "triangle")).toBe(true);
    expect(t.vertices).toHaveLength(4);
  });

  it("cube has 6 quad panels", () => {
    const t = cube();
    expect(t.panels).toHaveLength(6);
    expect(t.panels.every((p) => p.shape === "quad")).toBe(true);
    expect(t.vertices).toHaveLength(8);
  });

  it("octahedron has 8 triangle panels", () => {
    const t = octahedron();
    expect(t.panels).toHaveLength(8);
    expect(t.panels.every((p) => p.shape === "triangle")).toBe(true);
    expect(t.vertices).toHaveLength(6);
  });

  it("cuboctahedron has 8 triangles + 6 quads", () => {
    const t = cuboctahedron();
    expect(t.panels).toHaveLength(14);
    expect(t.panels.filter((p) => p.shape === "triangle")).toHaveLength(8);
    expect(t.panels.filter((p) => p.shape === "quad")).toHaveLength(6);
  });

  it("dodecahedron has 12 pentagon panels", () => {
    const t = dodecahedron();
    expect(t.panels).toHaveLength(12);
    expect(t.panels.every((p) => p.shape === "pentagon")).toBe(true);
    expect(t.vertices).toHaveLength(20);
  });

  it("icosahedron has 20 triangle panels", () => {
    const t = icosahedron();
    expect(t.panels).toHaveLength(20);
    expect(t.panels.every((p) => p.shape === "triangle")).toBe(true);
    expect(t.vertices).toHaveLength(12);
  });

  it("panel IDs are stable and uniquely identified", () => {
    for (const preset of PRESETS) {
      const t = preset.topology();
      const ids = new Set(t.panels.map((p) => p.id));
      expect(ids.size).toBe(t.panels.length);
      // Each id starts with panel_, has 3-digit index, ends with shape name.
      for (const p of t.panels) {
        expect(p.id).toMatch(/^panel_\d{3}_(triangle|quad|pentagon|hexagon|polygon|circle|axis\d|swirl\d)$/);
      }
    }
  });

  it("each boundary edge is shared by at most 2 panels", () => {
    for (const preset of PRESETS) {
      const t = preset.topology();
      for (const edge of t.edges) {
        expect(edge.panelA).toBeDefined();
        // Closed polyhedra: every edge should be shared by exactly 2 panels.
        expect(edge.panelB).not.toBeNull();
      }
    }
  });
});

describe("goldberg(1,1) — truncated icosahedron (soccer ball)", () => {
  it("has 32 panels: 12 pentagons + 20 hexagons", () => {
    const t = goldberg11();
    expect(t.panels).toHaveLength(32);
    expect(t.panels.filter((p) => p.shape === "pentagon")).toHaveLength(12);
    expect(t.panels.filter((p) => p.shape === "hexagon")).toHaveLength(20);
  });

  it("has 60 vertices and 90 edges (Euler: V - E + F = 2)", () => {
    const t = goldberg11();
    expect(t.vertices).toHaveLength(60);
    expect(t.edges).toHaveLength(90);
    expect(t.vertices.length - t.edges.length + t.panels.length).toBe(2);
  });

  it("every vertex sits on the unit sphere by default", () => {
    const t = goldberg11(1);
    for (const v of t.vertices) {
      expect(v.length()).toBeCloseTo(1, 5);
    }
  });

  it("every edge is shared by exactly 2 panels", () => {
    const t = goldberg11();
    for (const edge of t.edges) {
      expect(edge.panelB).not.toBeNull();
    }
  });

  it("hexagons alternate pentagon/hexagon neighbours along their boundary", () => {
    // Standard truncated-icosahedron property: every hexagon edge alternates
    // between sharing with a pentagon and sharing with a hexagon (3 of each).
    const t = goldberg11();
    const panelById = new Map(t.panels.map((p) => [p.id, p]));
    for (const hex of t.panels.filter((p) => p.shape === "hexagon")) {
      const loop = hex.vertexIndices;
      const neighbourShapes: string[] = [];
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        const edge = t.edges.find(
          (e) =>
            (e.vertexA === Math.min(a, b) && e.vertexB === Math.max(a, b)),
        )!;
        const otherId = edge.panelA === hex.id ? edge.panelB : edge.panelA;
        neighbourShapes.push(panelById.get(otherId!)!.shape);
      }
      // Should alternate: pent/hex/pent/hex/pent/hex (3 of each).
      expect(neighbourShapes.filter((s) => s === "pentagon")).toHaveLength(3);
      expect(neighbourShapes.filter((s) => s === "hexagon")).toHaveLength(3);
    }
  });
});

describe("goldbergClassI(m) — GP(m, 0)", () => {
  // Counts: 12 pentagons + 10*(m²-1) hexagons; vertices = 20*m² (formula
  // for the geodesic icosahedron with m subdivisions). For class I:
  //   m=2 → 12+30=42 panels, vertices=80
  //   m=3 → 12+80=92 panels, vertices=180
  //   m=4 → 12+150=162 panels, vertices=320
  it.each([
    [2, 42, 30],
    [3, 92, 80],
    [4, 162, 150],
  ])("m=%i: %i panels (%i hexagons + 12 pentagons)", (m, totalPanels, hexCount) => {
    const t = goldbergClassI(m);
    expect(t.panels).toHaveLength(totalPanels);
    expect(t.panels.filter((p) => p.shape === "pentagon")).toHaveLength(12);
    expect(t.panels.filter((p) => p.shape === "hexagon")).toHaveLength(hexCount);
  });

  it("Euler invariant holds for m=2 (V - E + F = 2)", () => {
    const t = goldbergClassI(2);
    expect(t.vertices.length - t.edges.length + t.panels.length).toBe(2);
  });

  it("every vertex sits on the unit sphere by default", () => {
    const t = goldbergClassI(2, 1);
    for (const v of t.vertices) {
      expect(v.length()).toBeCloseTo(1, 5);
    }
  });

  it("every edge is shared by exactly 2 panels", () => {
    for (const m of [2, 3]) {
      const t = goldbergClassI(m);
      for (const edge of t.edges) {
        expect(edge.panelB).not.toBeNull();
      }
    }
  });

  it("shortEdge param: uniform short edges, topology stable, inverse coupling", () => {
    // GP(3,0)/GP(4,0) with the param relax so the short edges (spokes +
    // opposite) are all EQUAL (GP(2,0) sets them exactly; tested below).
    // The panel count/shapes are fixed across the range; and a
    // shorter short edge ⟺ bigger pentagon (the physical bag's coupling).
    const shortEdges = (t: ReturnType<typeof goldbergClassI>) => {
      const pentIds = new Set(
        t.panels.filter((p) => p.shape === "pentagon").map((p) => p.id),
      );
      const key = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
      const nb = new Map<string, string[]>();
      for (const e of t.edges) {
        const k = key(e.vertexA, e.vertexB);
        (nb.get(k) ?? nb.set(k, []).get(k)!).push(
          ...([e.panelA, e.panelB].filter(Boolean) as string[]),
        );
      }
      const lens: number[] = [];
      for (const panel of t.panels) {
        if (panel.shape !== "hexagon") continue;
        const loop = panel.vertexIndices;
        let pentPos = -1;
        for (let i = 0; i < 6; i++) {
          const other = (nb.get(key(loop[i], loop[(i + 1) % 6])) ?? []).find(
            (id) => id !== panel.id,
          );
          if (other && pentIds.has(other)) pentPos = i;
        }
        if (pentPos < 0) continue;
        for (const off of [-1, 1, 3]) {
          const i = (((pentPos + off) % 6) + 6) % 6;
          lens.push(t.vertices[loop[i]].distanceTo(t.vertices[loop[(i + 1) % 6]]));
        }
      }
      const mean = lens.reduce((s, x) => s + x, 0) / lens.length;
      return { mean, spread: Math.max(...lens) - Math.min(...lens) };
    };
    const spokeAndPentEdge = (t: ReturnType<typeof goldbergClassI>) => {
      const pentIds = new Set(
        t.panels.filter((p) => p.shape === "pentagon").map((p) => p.id),
      );
      const corner = new Set<number>();
      for (const p of t.panels)
        if (p.shape === "pentagon") for (const vi of p.vertexIndices) corner.add(vi);
      const key = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
      const nb = new Map<string, string[]>();
      for (const e of t.edges) {
        const k = key(e.vertexA, e.vertexB);
        (nb.get(k) ?? nb.set(k, []).get(k)!).push(
          ...([e.panelA, e.panelB].filter(Boolean) as string[]),
        );
      }
      let spoke = 0,
        sn = 0,
        pentE = 0,
        pn = 0;
      for (const e of t.edges) {
        const ids = nb.get(key(e.vertexA, e.vertexB)) ?? [];
        const len = t.vertices[e.vertexA].distanceTo(t.vertices[e.vertexB]);
        const hexHex = ids.length === 2 && !ids.some((id) => pentIds.has(id));
        const oneCorner =
          (corner.has(e.vertexA) ? 1 : 0) + (corner.has(e.vertexB) ? 1 : 0) === 1;
        if (hexHex && oneCorner) {
          spoke += len;
          sn++;
        }
        if (ids.some((id) => pentIds.has(id))) {
          pentE += len;
          pn++;
        }
      }
      return { spoke: spoke / sn, pentEdge: pentE / pn };
    };

    // The relaxation genuinely uniformizes: the raw Goldberg's short edges
    // vary; after relaxation they collapse to (near) one length.
    const rawGp3 = shortEdges(goldbergClassI(3, 1));
    const relaxedGp3 = shortEdges(goldbergClassI(3, 1, 100));
    expect(rawGp3.spread).toBeGreaterThan(relaxedGp3.spread * 5);

    for (const m of [3, 4]) {
      const def = goldbergClassI(m, 1, 100);
      const short = goldbergClassI(m, 1, 70); // shorter short edge
      const long = goldbergClassI(m, 1, 130); // longer short edge
      // panel count + shape mix unchanged across the range
      for (const t of [def, short, long]) {
        expect(t.panels).toHaveLength(m === 3 ? 92 : 162);
        expect(t.panels.filter((p) => p.shape === "pentagon")).toHaveLength(12);
        // every vertex on the sphere
        for (const v of t.vertices) expect(v.length()).toBeCloseTo(1, 4);
      }
      // short edges are all (near) equal after relaxation
      for (const t of [def, short, long]) {
        expect(shortEdges(t).spread).toBeLessThan(0.003);
      }
      const sM = spokeAndPentEdge(short);
      const dM = spokeAndPentEdge(def);
      const lM = spokeAndPentEdge(long);
      // spoke grows with the %; pentagon edge moves the opposite way
      expect(sM.spoke).toBeLessThan(dM.spoke);
      expect(lM.spoke).toBeGreaterThan(dM.spoke);
      expect(sM.pentEdge).toBeGreaterThan(dM.pentEdge); // shorter spoke → bigger pentagon
      expect(lM.pentEdge).toBeLessThan(dM.pentEdge);
    }
  });

  it.each([12, 46.351, 100])("GP(2,0) at shortEdge %s%%: all 60 short sides exact, pentagons regular, hexes convex", (pct) => {
    const t = goldbergClassI(2, 1, pct);
    const pent = new Set(t.panels.filter((p) => p.shape === "pentagon").map((p) => p.id));
    const short = t.edges.filter((e) => !pent.has(e.panelA) && !pent.has(e.panelB!));
    expect(short).toHaveLength(60);
    for (const e of short) {
      expect(t.vertices[e.vertexA].angleTo(t.vertices[e.vertexB])).toBeCloseTo(gp2ShortEdgeAngle(pct), 9);
    }
    const shortest = Math.min(...short.map((e) => t.vertices[e.vertexA].angleTo(t.vertices[e.vertexB])));
    for (const p of t.panels) {
      const loop = p.vertexIndices.map((i) => t.vertices[i]);
      const sides = loop.map((v, i) => v.angleTo(loop[(i + 1) % loop.length]));
      if (p.shape === "pentagon") {
        expect(Math.max(...sides) - Math.min(...sides)).toBeLessThan(1e-9);
        // Stitched sides stay longer than the unstitched short ones.
        expect(Math.min(...sides)).toBeGreaterThan(shortest);
      }
      loop.forEach((v, i) => {
        const a = loop[(i + loop.length - 1) % loop.length];
        const b = loop[(i + 1) % loop.length];
        expect(Math.sign(v.clone().sub(a).cross(b.clone().sub(v)).dot(v))).toBe(1);
      });
    }
  });
});

describe("projectToSphere", () => {
  it("normalizes every vertex to the given radius", () => {
    const t = icosahedron();
    projectToSphere(t, 2.5);
    for (const v of t.vertices) {
      expect(v.length()).toBeCloseTo(2.5, 6);
    }
  });
});

describe("subdivideTopology", () => {
  it("preserves the panel set and boundary loops", () => {
    const base = icosahedron();
    const sub = subdivideTopology(base, 4);
    expect(sub.panels).toHaveLength(base.panels.length);
    expect(sub.panels.map((p) => p.id)).toEqual(base.panels.map((p) => p.id));
    // Original vertices (indices 0..base.vertices.length-1) stay in place.
    for (let i = 0; i < base.vertices.length; i++) {
      expect(sub.vertices[i].equals(base.vertices[i])).toBe(true);
    }
  });

  it("emits a triangle list per panel", () => {
    const sub = subdivideTopology(icosahedron(), 3);
    const tris = getPanelTriangles(sub);
    expect(tris).toBeDefined();
    for (const panel of sub.panels) {
      const t = tris!.get(panel.id);
      expect(t).toBeDefined();
      expect(t!.length).toBeGreaterThan(0);
    }
  });

  it("shares boundary-edge and fan-line vertices (no T-junctions, no dupes)", () => {
    // Icosahedron has 30 edges. With sharing, the 3 interior subdivision
    // vertices on each edge are emitted once (90 total). Within each panel,
    // the interior fan-line vertices (corner → centroid) are shared between
    // the two fan sectors flanking each corner.
    const sub = subdivideTopology(icosahedron(), 3);
    const baseVerts = 12;
    const centroidVerts = 20; // one per panel
    const sharedEdgeVerts = 30 * 3;
    // Per panel: 3 fan lines × 2 interior rows (rows 1..2 for levels=3)
    // shared vertices, plus strictly-interior vertices per sector (row 1 has
    // one non-fan-line point; row 2 has none) × 3 sectors.
    const perPanelInterior = 3 * 2 + 3 * 1;
    const expected =
      baseVerts + centroidVerts + sharedEdgeVerts + 20 * perPanelInterior;
    expect(sub.vertices.length).toBe(expected);

    // No two distinct vertices may share a position (the old grid emitted
    // duplicated fan-line vertices at identical coordinates).
    const seen = new Set<string>();
    for (const v of sub.vertices) {
      const key = `${v.x.toFixed(9)},${v.y.toFixed(9)},${v.z.toFixed(9)}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });
});

describe("morphFeaturePanels (Teamgeist oval params)", () => {
  const preset = () => presetById("teamgeist")!;
  const topoAt = (pct: number) =>
    preset().topology(2, resolvePresetParams(preset(), { ovalSize: pct }));

  const panelAreas = (topo: import("@/lib/types").PanelTopology) => {
    const cross = new Vector3();
    return topo.panels.map((pnl) => {
      const av = new Vector3();
      const loop = pnl.vertexIndices;
      for (let i = 0; i < loop.length; i++) {
        cross.crossVectors(
          topo.vertices[loop[i]],
          topo.vertices[loop[(i + 1) % loop.length]],
        );
        av.add(cross);
      }
      return av.length() / 2;
    });
  };

  it("scales the six ovals, t-bones fill the rest", () => {
    const base = panelAreas(topoAt(100));
    const grown = panelAreas(topoAt(125));
    const sorted = [...base].sort((a, b) => a - b);
    const threshold = (sorted[7] + sorted[8]) / 2; // 8 t-bones below, 6 ovals above
    let ovals = 0;
    base.forEach((a, i) => {
      if (a > threshold) {
        ovals++;
        expect(grown[i]).toBeGreaterThan(a * 1.2); // oval grows
      } else {
        expect(grown[i]).toBeLessThan(a); // t-bone shrinks
      }
    });
    expect(ovals).toBe(6);
    // (No total-area assertion: vector-area is chord-based and lags true
    // solid angle more as caps grow. Full sphere coverage is structural —
    // panels share every boundary vertex — and meshing is covered below.)
  });

  it("preserves the oval's proportions exactly", () => {
    // Ovals never touch each other, so each scales uniformly about its
    // own center: the RATIO between any two of an oval's boundary-run
    // lengths must survive the warp.
    const runLensOf = (topo: import("@/lib/types").PanelTopology) => {
      const areas = panelAreas(topo);
      const sorted = [...areas].sort((a, b) => a - b);
      const threshold = (sorted[7] + sorted[8]) / 2;
      const ovalIdx = areas.findIndex((a) => a > threshold);
      const oval = topo.panels[ovalIdx];
      const loop = oval.vertexIndices;
      const n = loop.length;
      const neighborOf = new Map<string, string | null>();
      for (const e of topo.edges) {
        const key = `${Math.min(e.vertexA, e.vertexB)}-${Math.max(e.vertexA, e.vertexB)}`;
        neighborOf.set(key, e.panelA === oval.id ? e.panelB : e.panelA);
      }
      const nb = (i: number) =>
        neighborOf.get(
          `${Math.min(loop[i], loop[(i + 1) % n])}-${Math.max(loop[i], loop[(i + 1) % n])}`,
        ) ?? null;
      let startIdx = 0;
      for (let i = 0; i < n; i++) {
        if (nb(i) !== nb((i - 1 + n) % n)) {
          startIdx = i;
          break;
        }
      }
      const lens: number[] = [];
      let cur = 0;
      let curNb = nb(startIdx);
      for (let k = 0; k < n; k++) {
        const i = (startIdx + k) % n;
        if (nb(i) !== curNb) {
          lens.push(cur);
          cur = 0;
          curNb = nb(i);
        }
        cur += topo.vertices[loop[i]].angleTo(topo.vertices[loop[(i + 1) % n]]);
      }
      lens.push(cur);
      return lens;
    };
    const base = runLensOf(topoAt(100));
    const grown = runLensOf(topoAt(125));
    expect(grown.length).toBe(base.length);
    for (let i = 1; i < base.length; i++) {
      expect(grown[i] / grown[0]).toBeCloseTo(base[i] / base[0], 2);
    }
  });

  it("elongation: mid-values keep the waist, 0 is a perfect circle", () => {
    const base = topoAt(100);
    const at = (elongation: number) =>
      preset().topology(
        2,
        resolvePresetParams(preset(), { ovalSize: 100, elongation }),
      );
    const areasBase = panelAreas(base);
    const sorted = [...areasBase].sort((a, b) => a - b);
    const threshold = (sorted[7] + sorted[8]) / 2;
    const cross = new Vector3();
    const profile = (topo: typeof base, pi: number) => {
      const loop = topo.panels[pi].vertexIndices;
      const av = new Vector3();
      for (let i = 0; i < loop.length; i++) {
        cross.crossVectors(
          topo.vertices[loop[i]],
          topo.vertices[loop[(i + 1) % loop.length]],
        );
        av.add(cross);
      }
      const center = av.normalize();
      const helper =
        Math.abs(center.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
      const e1 = new Vector3().crossVectors(center, helper).normalize();
      const e2 = new Vector3().crossVectors(center, e1).normalize();
      const coords = loop.map((vi) => {
        const vN = topo.vertices[vi].clone().normalize();
        const theta = center.angleTo(vN);
        const az = vN.clone().sub(center.clone().multiplyScalar(vN.dot(center)));
        az.normalize();
        return { x: theta * az.dot(e1), y: theta * az.dot(e2) };
      });
      let sxx = 0;
      let sxy = 0;
      let syy = 0;
      for (const c of coords) {
        sxx += c.x * c.x;
        sxy += c.x * c.y;
        syy += c.y * c.y;
      }
      const phi = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      const ab = coords.map((c) => ({
        a: c.x * Math.cos(phi) + c.y * Math.sin(phi),
        b: -c.x * Math.sin(phi) + c.y * Math.cos(phi),
      }));
      const len = Math.max(...ab.map((c) => Math.abs(c.a)));
      const wid = Math.max(...ab.map((c) => Math.abs(c.b)));
      const waist = Math.max(
        ...ab.filter((c) => Math.abs(c.a) < len * 0.15).map((c) => Math.abs(c.b)),
      );
      const thetas = coords.map((c) => Math.hypot(c.x, c.y));
      return { len, wid, waist, thetas };
    };
    const half = at(50);
    const round = at(0);
    base.panels.forEach((_, pi) => {
      if (areasBase[pi] <= threshold) return; // t-bones
      const before = profile(base, pi);
      const mid = profile(half, pi);
      const after = profile(round, pi);
      // 50%: lobes half-slid, waist indent still clearly present with
      // near its original relative depth (rounding is cubic: 12.5% here)
      expect(mid.len / mid.wid).toBeLessThan(before.len / before.wid);
      expect(mid.len / mid.wid).toBeGreaterThan(1.15);
      const beforeDepth = 1 - before.waist / before.wid;
      const midDepth = 1 - mid.waist / mid.wid;
      expect(midDepth).toBeGreaterThan(beforeDepth * 0.6);
      // 0%: a perfect circle — every boundary point at the same angular
      // radius from the panel center
      const mean =
        after.thetas.reduce((s, t) => s + t, 0) / after.thetas.length;
      for (const t of after.thetas) {
        expect(Math.abs(t - mean)).toBeLessThan(0.01);
      }
    });
    // Area preservation: the ovals keep their solid angle through the
    // morph (vector-area is chord-based, so compare with slack).
    const areasRound = panelAreas(round);
    base.panels.forEach((_, pi) => {
      if (areasBase[pi] <= threshold) return;
      expect(areasRound[pi] / areasBase[pi]).toBeGreaterThan(0.9);
      expect(areasRound[pi] / areasBase[pi]).toBeLessThan(1.12);
    });
    expect(() => subdivideTopology(round, 2)).not.toThrow();
  });

  it("elongation 100 is the identity", () => {
    const a = topoAt(100);
    const b = preset().topology(
      2,
      resolvePresetParams(preset(), { ovalSize: 100, elongation: 100 }),
    );
    for (let i = 0; i < a.vertices.length; i++) {
      expect(a.vertices[i].distanceTo(b.vertices[i])).toBeLessThan(1e-9);
    }
  });

  it("is a no-op for single-class balls (trionda)", () => {
    const tri = presetById("trionda")!;
    const topo = tri.topology(2);
    const before = topo.vertices.map((v) => v.clone());
    morphFeaturePanels(topo, { scale: 0.7, elongation: 0.5 });
    for (let i = 0; i < before.length; i++) {
      expect(topo.vertices[i].distanceTo(before[i])).toBeLessThan(1e-9);
    }
  });
});

describe("scaleSeamAmplitude (Orbita spoke-length param)", () => {
  it("0% straightens every seam onto its junction great circle", () => {
    const preset = presetById("orbita")!;
    const topo = preset.topology(
      2,
      resolvePresetParams(preset, { spokeLength: 0 }),
    );
    const useCount = new Map<number, number>();
    for (const p of topo.panels) {
      for (const vi of p.vertexIndices) {
        useCount.set(vi, (useCount.get(vi) ?? 0) + 1);
      }
    }
    for (const p of topo.panels) {
      const loop = p.vertexIndices;
      const n = loop.length;
      const junctionIdx = loop
        .map((vi, i) => ({ vi, i }))
        .filter(({ vi }) => (useCount.get(vi) ?? 0) >= 3)
        .map(({ i }) => i);
      expect(junctionIdx.length).toBe(5);
      for (let k = 0; k < junctionIdx.length; k++) {
        const a = junctionIdx[k];
        const b = junctionIdx[(k + 1) % junctionIdx.length];
        const A = topo.vertices[loop[a]].clone().normalize();
        const B = topo.vertices[loop[b]].clone().normalize();
        const axis = new Vector3().crossVectors(A, B).normalize();
        for (let i = (a + 1) % n; i !== b; i = (i + 1) % n) {
          const d = Math.abs(topo.vertices[loop[i]].clone().normalize().dot(axis));
          expect(d).toBeLessThan(2e-3); // on the great circle
        }
      }
    }
  });

  it("100% is the identity; junctions never move", () => {
    const preset = presetById("orbita")!;
    const base = preset.topology(2);
    const same = preset.topology(
      2,
      resolvePresetParams(preset, { spokeLength: 100 }),
    );
    for (let i = 0; i < base.vertices.length; i++) {
      expect(base.vertices[i].distanceTo(same.vertices[i])).toBeLessThan(1e-9);
    }
    const long = preset.topology(
      2,
      resolvePresetParams(preset, { spokeLength: 130 }),
    );
    const useCount = new Map<number, number>();
    for (const p of base.panels) {
      for (const vi of p.vertexIndices) {
        useCount.set(vi, (useCount.get(vi) ?? 0) + 1);
      }
    }
    base.panels.forEach((p) => {
      p.vertexIndices.forEach((vi) => {
        if ((useCount.get(vi) ?? 0) >= 3) {
          expect(base.vertices[vi].distanceTo(long.vertices[vi])).toBeLessThan(1e-9);
        }
      });
    });
  });
});

describe("rhombus and 26-panel designs", () => {
  const closed = (t: ReturnType<typeof cube>) => {
    expect(t.vertices.length - t.edges.length + t.panels.length).toBe(2);
    expect(t.edges.every((e) => e.panelB !== null)).toBe(true);
    expect(t.vertices.every((v) => Math.abs(v.length() - 1) < 1e-9)).toBe(true);
  };
  const types = (t: ReturnType<typeof cube>) =>
    groupPanelsByCongruence(t).map((c) => `${c.label} ${c.panelIds.length}`);

  it("12-panel rhombus: 12 identical four-sided panels, closed", () => {
    const t = rhombicDodecahedron();
    expect(t.panels).toHaveLength(12);
    expect(t.panels.every((p) => p.vertexIndices.length === 4)).toBe(true);
    expect([t.vertices.length, t.edges.length]).toEqual([14, 24]);
    closed(t);
    expect(types(t)).toEqual(["Quad 12"]);
  });

  it("26-panel: 18 squares and 8 triangles, closed; all squares equal by default", () => {
    const t = rhombicuboctahedron();
    expect(t.panels).toHaveLength(26);
    expect(t.panels.filter((p) => p.vertexIndices.length === 4)).toHaveLength(18);
    expect(t.panels.filter((p) => p.vertexIndices.length === 3)).toHaveLength(8);
    expect([t.vertices.length, t.edges.length]).toEqual([24, 48]);
    closed(t);
    expect(types(t).sort()).toEqual(["Quad 18", "Triangle 8"]);
  });

  it("26-panel Big squares splits the 6 axis squares from the 12, keeping panel ids", () => {
    const even = rhombicuboctahedron(1, 1);
    const big = rhombicuboctahedron(1, 1.5);
    closed(big);
    expect(big.panels.map((p) => p.id)).toEqual(even.panels.map((p) => p.id));
    expect(types(big).sort()).toEqual(["Quad A 12", "Quad B 6", "Triangle 8"]);
  });

  it("26-panel Short edge turns the triangles into hexagons and the axis squares into octagons", () => {
    const flat = rhombicuboctahedron(1, 1, 0);
    const cut = rhombicuboctahedron(1, 1, 0.5);
    expect([cut.vertices.length, cut.edges.length, cut.panels.length]).toEqual([48, 72, 26]);
    closed(cut);
    expect(cut.panels.map((p) => p.id)).toEqual(flat.panels.map((p) => p.id));
    expect(types(cut).sort()).toEqual(["Hexagon 8", "Octagon 6", "Quad 12"]);
  });

  it("26-panel at 100% Big squares and 100% Short edge has every side equal (truncated cuboctahedron)", () => {
    const t = rhombicuboctahedron(1, 1, 1);
    const sides = t.edges.map((e) => t.vertices[e.vertexA].angleTo(t.vertices[e.vertexB]));
    expect(Math.max(...sides) - Math.min(...sides)).toBeLessThan(1e-9);
    expect(rhombicuboctahedronShortAngle(100, { bigSquares: 100 })).toBeCloseTo(sides[0], 9);
  });

  it("26-panel's default short side is 4.00mm at 1.8in", () => {
    const def = presetById("rhombicubocta")!.params!.find((d) => d.key === "shortEdge")!;
    expect(seamMm(def, def.defaultValue, 1.8, { bigSquares: 100 })).toBeCloseTo(4, 2);
  });

  it("both are listed as templates", () => {
    expect(presetById("rhombic12")?.panels).toBe(12);
    expect(presetById("rhombicubocta")?.panels).toBe(26);
    expect(PRESETS.find((p) => p.id === "rhombicubocta")?.topology(1, { bigSquares: 150 }).panels).toHaveLength(26);
  });
});

describe("Bagzuca", () => {
  const preset = presetById("bagzuca")!;
  const at = (swirl: number) => preset.topology(1, resolvePresetParams(preset, { swirl }));

  /** Area of a spherical polygon (unit sphere), signed sum of fan triangles from `c`. */
  const area = (pts: Vector3[], c: Vector3) =>
    pts.reduce((s, a, i) => {
      const b = pts[(i + 1) % pts.length];
      return s + 2 * Math.atan2(c.dot(a.clone().cross(b)), 1 + c.dot(a) + a.dot(b) + b.dot(c));
    }, 0);

  it.each([0, 100, 130])("swirl %i%%: six identical panels, a sixth of the sphere each, closed", (swirl) => {
    const t = at(swirl);
    expect(t.panels).toHaveLength(6);
    expect(t.vertices.length - t.edges.length + t.panels.length).toBe(2);
    expect(t.edges.every((e) => e.panelB !== null)).toBe(true);
    expect(groupPanelsByCongruence(t)).toHaveLength(1);
    for (const p of t.panels) {
      const pts = p.vertexIndices.map((i) => t.vertices[i].clone().normalize());
      const c = pts.reduce((s, v) => s.add(v), new Vector3()).normalize();
      expect(area(pts, c) / ((4 * Math.PI) / 6)).toBeCloseTo(1, 6);
    }
  });

  it("swirl 0% is the plain spherical cube: seams on the great arcs", () => {
    const t = at(0);
    const corners = cube().vertices.map((v) => v.clone().normalize());
    for (const e of t.edges) {
      // every seam point lies on a plane through two adjacent cube corners and the centre
      const p = t.vertices[e.vertexA];
      const onArc = corners.some((a) =>
        corners.some((b) => Math.abs(a.dot(b) - 1 / 3) < 1e-9 && Math.abs(a.clone().cross(b).normalize().dot(p)) < 1e-9),
      );
      expect(onArc).toBe(true);
    }
  });

  it("panels are wavy (a seam vertex belongs to two panels) and Y junctions are the 8 cube corners", () => {
    const t = at(100);
    const uses = new Map<number, number>();
    for (const p of t.panels) for (const i of p.vertexIndices) uses.set(i, (uses.get(i) ?? 0) + 1);
    expect([...uses.values()].filter((n) => n === 3)).toHaveLength(8);
    expect(isWavyPanel(t.panels[0], t)).toBe(true);
  });
});
