import { describe, expect, it } from "vitest";
import { NodeIO } from "@gltf-transform/core";
import { Vector3 } from "three";
import { generateTemplateDocument } from "@/lib/glb/generate";
import { parseGlb } from "@/lib/topology/gltf";
import { arapFlattenMesh } from "@/lib/flatten/arap";
import { unfoldNet, flattenPanelUnscaled } from "@/lib/flatten/unfoldNet";
import { groupPanelsByCongruence } from "@/lib/laser/congruence";
import { buildLaserTemplate } from "@/lib/laser/template";
import { defaultLaserSettings } from "@/lib/laser/constants";
import { sizeAcross, type PanelTopology } from "@/lib/types";
import type { Vec2 } from "@/lib/flatten/types";

async function roundTrip(presetId: string) {
  const bytes = await new NodeIO().writeBinary(generateTemplateDocument(presetId));
  return parseGlb(bytes);
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.y - a.y);

function cornerAnglesDeg(pts: Vec2[]): number[] {
  return pts.map((p, i) => {
    const a = pts[(i + pts.length - 1) % pts.length];
    const b = pts[(i + 1) % pts.length];
    const u = { x: a.x - p.x, y: a.y - p.y };
    const v = { x: b.x - p.x, y: b.y - p.y };
    return (Math.acos((u.x * v.x + u.y * v.y) / (Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y))) * 180) / Math.PI;
  });
}

describe("4-panel pyramid (real surface)", () => {
  it("keeps its flat faces through a GLB round-trip", async () => {
    const { topology } = await roundTrip("pyramid4");
    expect(topology.surface?.size).toBe(4);
    expect(topology.panels).toHaveLength(4);
    expect(topology.edges).toHaveLength(6);
    const lens = topology.edges.map((e) => topology.vertices[e.vertexA].distanceTo(topology.vertices[e.vertexB]));
    for (const l of lens) expect(l).toBeCloseTo(lens[0], 5);
    // Every surface point lies in its panel's plane.
    for (const panel of topology.panels) {
      const s = topology.surface!.get(panel.id)!;
      const [a, b, c] = s.corners.map((i) => s.positions[i]);
      const n = new Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a)).normalize();
      for (const p of s.positions) expect(Math.abs(p.clone().sub(a).dot(n))).toBeLessThan(1e-5);
    }
  });

  it("leaves sphere designs without a surface", async () => {
    const { topology } = await roundTrip("tetra");
    expect(topology.surface).toBeUndefined();
  });

  it("flattens each face exactly: no strain, no bulge, 60° corners", async () => {
    const { topology } = await roundTrip("pyramid4");
    const edge = topology.vertices[topology.edges[0].vertexA].distanceTo(
      topology.vertices[topology.edges[0].vertexB],
    );
    for (const panel of topology.panels) {
      const mesh = arapFlattenMesh(panel, topology)!;
      for (const [a, b, c] of mesh.triangles) {
        for (const [i, j] of [[a, b], [b, c], [c, a]]) {
          expect(dist(mesh.flat[i], mesh.flat[j])).toBeCloseTo(mesh.positions3D[i].distanceTo(mesh.positions3D[j]), 4);
        }
      }
      const flat = flattenPanelUnscaled(panel, topology);
      expect(flat.sagittaRatios.every((r) => r === 0)).toBe(true);
      for (const angle of cornerAnglesDeg(flat.corners)) expect(angle).toBeCloseTo(60, 2);
      for (let i = 0; i < 3; i++) expect(dist(flat.corners[i], flat.corners[(i + 1) % 3])).toBeCloseTo(edge, 4);
    }
    for (const [, p] of unfoldNet(topology)) expect(p.sagittaRatios.every((r) => r === 0)).toBe(true);
  });

  it("cuts true triangles at the set size with matching holes on every seam", async () => {
    const { topology } = await roundTrip("pyramid4");
    const settings = { ...defaultLaserSettings(), diameterIn: 2 };
    const classes = groupPanelsByCongruence(topology);
    expect(classes).toHaveLength(1);
    const t = buildLaserTemplate(topology, classes[0], settings, { cornerHoles: true });
    // Size is the longest dimension, which on a regular pyramid is an edge.
    const edgeMm = 2 * 25.4;
    expect(t.edgeLengths).toHaveLength(3);
    for (const e of t.edgeLengths) expect(e.lengthMm).toBeCloseTo(edgeMm, 1);
    expect(new Set(t.edgeHoles).size).toBe(1);
    expect(t.edgeHoles[0]).toBeGreaterThan(2);
  });

  it("draws seams just outside the faces", async () => {
    const doc = generateTemplateDocument("pyramid4");
    const seams = doc.getRoot().listNodes().find((n) => n.getName() === "__seams")!;
    const pos = seams.getMesh()!.listPrimitives()[0].getAttribute("POSITION")!.getArray()!;
    const { topology } = await roundTrip("pyramid4");
    // The pyramid is centred, so "outside" is past every face plane it touches.
    const planes = topology.panels.map((panel) => {
      const [a, b, c] = panel.vertexIndices.map((i) => topology.vertices[i]);
      const n = new Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a)).normalize();
      return { n, d: n.dot(a) };
    });
    for (let i = 0; i < pos.length; i += 3) {
      const p = new Vector3(pos[i], pos[i + 1], pos[i + 2]);
      const outside = Math.max(...planes.map(({ n, d }) => n.dot(p) - d));
      expect(outside).toBeGreaterThan(0);
      expect(outside).toBeLessThan(0.02);
    }
  });

  it("measures its size as the longest distance across", async () => {
    const { topology } = await roundTrip("pyramid4");
    const t: PanelTopology = topology;
    const edge = t.vertices[t.edges[0].vertexA].distanceTo(t.vertices[t.edges[0].vertexB]);
    expect(sizeAcross(t)).toBeCloseTo(edge, 6);
  });
});
