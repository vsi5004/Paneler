import { describe, expect, it } from "vitest";
import { Document, NodeIO } from "@gltf-transform/core";
import { Vector3 } from "three";
import { extractSurfaceTopology } from "@/lib/topology/extractSurface";
import { generateDocumentFromTopology } from "@/lib/glb/generate";
import { parseGlb } from "@/lib/topology/gltf";
import { arapFlattenMesh } from "@/lib/flatten/arap";
import { groupPanelsByCongruence } from "@/lib/laser/congruence";
import { buildLaserTemplate } from "@/lib/laser/template";
import { defaultLaserSettings } from "@/lib/laser/constants";

type Tri = [Vector3, Vector3, Vector3];

/**
 * A GLB shaped like a Blender export: one node per panel, each mesh in its
 * own local frame (offset by `shift`), placed back by the node translation.
 */
function blenderLikeDoc(panels: Tri[][], shift = new Vector3(5, -3, 2)): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  panels.forEach((tris, i) => {
    const positions: number[] = [];
    const indices: number[] = [];
    const index = new Map<string, number>();
    for (const tri of tris) {
      for (const p of tri) {
        const local = p.clone().sub(shift);
        const key = local.toArray().map((x) => x.toFixed(6)).join(",");
        let k = index.get(key);
        if (k === undefined) {
          k = positions.length / 3;
          positions.push(local.x, local.y, local.z);
          index.set(key, k);
        }
        indices.push(k);
      }
    }
    const prim = doc
      .createPrimitive()
      .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(new Float32Array(positions)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType("SCALAR").setArray(new Uint32Array(indices)).setBuffer(buffer));
    const node = doc.createNode(`Face.${i}`).setMesh(doc.createMesh(`Face.${i}`).addPrimitive(prim)).setTranslation(shift.toArray());
    scene.addChild(node);
  });
  return doc;
}

/** A triangle split into n² sub-triangles, each point passed through `lift`. */
function gridTriangle(
  a: Vector3,
  b: Vector3,
  c: Vector3,
  n: number,
  lift: (p: Vector3, bary: number) => Vector3 = (p) => p,
): Tri[] {
  // `bary` is the product of the barycentric weights: 0 on every edge.
  const at = (i: number, j: number) =>
    lift(
      a.clone().multiplyScalar((n - i - j) / n).addScaledVector(b, i / n).addScaledVector(c, j / n),
      ((n - i - j) / n) * (i / n) * (j / n),
    );
  const out: Tri[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n - i; j++) {
      out.push([at(i, j), at(i + 1, j), at(i, j + 1)]);
      if (i + j < n - 1) out.push([at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
    }
  }
  return out;
}

const T = [new Vector3(1, 1, 1), new Vector3(1, -1, -1), new Vector3(-1, 1, -1), new Vector3(-1, -1, 1)];
const TETRA_FACES = [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]];

async function viaGlb(doc: Document) {
  const raw = extractSurfaceTopology(doc);
  const out = generateDocumentFromTopology(raw, { assetName: "imported", projectToSphere: false });
  return parseGlb(await new NodeIO().writeBinary(out));
}

describe("extractSurfaceTopology (import without sphere projection)", () => {
  it("reads a pyramid exported as 4 objects, applying node transforms", async () => {
    const doc = blenderLikeDoc(TETRA_FACES.map(([a, b, c]) => gridTriangle(T[a], T[b], T[c], 4)));
    const raw = extractSurfaceTopology(doc);
    // Straight seams simplify to the three corners.
    expect(raw.panels.map((p) => p.vertexIndices.length)).toEqual([3, 3, 3, 3]);
    expect(raw.vertices).toHaveLength(4);
    expect(raw.edges).toHaveLength(6);
    expect(raw.edges.every((e) => e.panelB)).toBe(true);
    // Node translation undone: corners sit where the model put them.
    for (const v of raw.vertices) expect(T.some((t) => t.distanceTo(v) < 1e-5)).toBe(true);

    const { topology } = await viaGlb(doc);
    expect(topology.surface?.size).toBe(4);
    const settings = { ...defaultLaserSettings(), diameterIn: 2 };
    const [cls] = groupPanelsByCongruence(topology);
    const t = buildLaserTemplate(topology, cls, settings);
    for (const e of t.edgeLengths) expect(e.lengthMm).toBeCloseTo(50.8, 1);
  });

  it("flips a model wound inside out", () => {
    const doc = blenderLikeDoc(TETRA_FACES.map(([a, b, c]) => gridTriangle(T[a], T[c], T[b], 2)));
    const raw = extractSurfaceTopology(doc);
    for (const panel of raw.panels) {
      const [a, b, c] = panel.vertexIndices.map((i) => raw.vertices[i]);
      const n = new Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a));
      expect(n.dot(a.clone().add(b).add(c))).toBeGreaterThan(0);
    }
  });

  it("rejects an open model", () => {
    const doc = blenderLikeDoc(TETRA_FACES.slice(0, 3).map(([a, b, c]) => gridTriangle(T[a], T[b], T[c], 2)));
    expect(() => extractSurfaceTopology(doc)).toThrow(/isn't closed/);
  });

  it("rejects a single object", () => {
    const doc = blenderLikeDoc([TETRA_FACES.flatMap(([a, b, c]) => gridTriangle(T[a], T[b], T[c], 2))]);
    expect(() => extractSurfaceTopology(doc)).toThrow(/one object per panel/);
  });

  it("flattens a curved, non-spherical model with matching seams", async () => {
    // A pyramid with puffed faces: each face bulges out by up to 15% of its
    // size, so panels are curved but nowhere near a sphere.
    const doc = blenderLikeDoc(
      TETRA_FACES.map(([a, b, c]) => {
        const n = new Vector3().crossVectors(T[b].clone().sub(T[a]), T[c].clone().sub(T[a])).normalize();
        // 27·uvw peaks at 1 in the middle of the face.
        const lift = (p: Vector3, bary: number) => p.clone().addScaledVector(n, 0.15 * 2.83 * 27 * bary);
        return gridTriangle(T[a], T[b], T[c], 12, lift);
      }),
    );
    const { topology } = await viaGlb(doc);
    for (const panel of topology.panels) {
      const mesh = arapFlattenMesh(panel, topology)!;
      let pos = 0;
      let neg = 0;
      for (const [a, b, c] of mesh.triangles) {
        const [p, q, r] = [mesh.flat[a], mesh.flat[b], mesh.flat[c]];
        const det = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
        if (det > 0) pos++;
        else neg++;
      }
      expect(Math.min(pos, neg)).toBe(0);
    }
    const settings = defaultLaserSettings();
    const [cls] = groupPanelsByCongruence(topology);
    const t = buildLaserTemplate(topology, cls, settings);
    expect(new Set(t.edgeHoles).size).toBe(1);
    // Symmetric faces flatten symmetrically (the hinge-unfold seed left
    // one side 1.2% longer).
    const lens = t.edgeLengths.map((e) => e.lengthMm);
    expect(Math.max(...lens) - Math.min(...lens)).toBeLessThan(0.1);
    // A puffed face's straight 3D seams flatten to curves, so the outline
    // keeps every seam point instead of collapsing to three corners.
    expect(topology.panels[0].vertexIndices.length).toBeGreaterThan(3);
  });
});
