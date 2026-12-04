import { describe, expect, it } from "vitest";
import { NodeIO } from "@gltf-transform/core";
import { generateTemplateDocument } from "@/lib/glb/generate";
import { parseGlb } from "@/lib/topology/gltf";
import { arapFlattenMesh } from "@/lib/flatten/arap";
import { groupPanelsByCongruence } from "@/lib/laser/congruence";
import { buildLaserTemplate } from "@/lib/laser/template";
import { defaultLaserSettings } from "@/lib/laser/constants";
import { frog32Colors, frog32Topology } from "@/lib/topology/frog32";
import { presetById } from "@/lib/topology/presets";

async function build(params?: Record<string, number>) {
  const bytes = await new NodeIO().writeBinary(generateTemplateDocument("frog32", params));
  return (await parseGlb(bytes)).topology;
}

function worstStretch(topo: Awaited<ReturnType<typeof build>>) {
  let worst = 0;
  let folds = 0;
  for (const panel of topo.panels) {
    const m = arapFlattenMesh(panel, topo)!;
    const strains: number[] = [];
    let pos = 0;
    let neg = 0;
    for (const [a, b, c] of m.triangles) {
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const flat = Math.hypot(m.flat[q].x - m.flat[p].x, m.flat[q].y - m.flat[p].y);
        strains.push(flat / m.positions3D[p].distanceTo(m.positions3D[q]) - 1);
      }
      const det =
        (m.flat[b].x - m.flat[a].x) * (m.flat[c].y - m.flat[a].y) -
        (m.flat[b].y - m.flat[a].y) * (m.flat[c].x - m.flat[a].x);
      if (det > 0) pos++;
      else neg++;
    }
    folds += Math.min(pos, neg);
    worst = Math.max(worst, Math.sqrt(strains.reduce((s, x) => s + x * x, 0) / strains.length));
  }
  return { worst, folds };
}

describe("Cute Frog (32 panels)", () => {
  it("puts the features on the footbag's pentagons", () => {
    const topo = frog32Topology(1);
    expect(topo.panels.filter((p) => p.id.endsWith("_pentagon"))).toHaveLength(12);
    expect(topo.panels.filter((p) => p.id.endsWith("_hexagon"))).toHaveLength(20);
    const count = (label: string) => topo.panels.filter((p) => p.label === label).length;
    expect([count("Eye"), count("Foot"), count("Thigh")]).toEqual([2, 2, 2]);
    // Eyes sit up front, feet low at the front sides, thighs under the back.
    const center = (label: string) =>
      topo.panels
        .filter((p) => p.label === label)
        .map((p) => p.vertexIndices.reduce((c, i) => c.add(topo.vertices[i]), topo.vertices[0].clone().setScalar(0)).normalize());
    for (const c of center("Eye")) expect(c.y > 0.5 && c.z > 0.3).toBe(true);
    for (const c of center("Foot")) expect(c.y < 0 && c.z > 0.3).toBe(true);
    for (const c of center("Thigh")) expect(c.y < -0.5 && c.z < 0).toBe(true);
    const colors = Object.values(frog32Colors(topo));
    expect(colors.filter((c) => c === "#e88a9a")).toHaveLength(2); // two cheeks
  });

  it.each<Record<string, number> | undefined>([undefined, { eyes: 120 }, { legs: 150 }, { chubby: 0 }, { chubby: 200 }])(
    "flattens without folds and with under 8%% stretch (%o)",
    async (params) => {
      const { worst, folds } = await worstStretch(await build(params));
      expect(folds).toBe(0);
      expect(worst).toBeLessThan(0.08);
    },
    20_000,
  );

  it("stitches by the 32-panel convention", async () => {
    const topo = await build();
    const preset = presetById("frog32")!;
    const settings = { ...defaultLaserSettings(), ...preset.laserDefaults };
    for (const cls of groupPanelsByCongruence(topo)) {
      const t = buildLaserTemplate(topo, cls, settings, { holeCount: preset.laserHoleCount });
      // Pentagons carry N − 2 = 6 on every side; hexagons 8 on pentagon
      // seams and none on their short hex-hex sides.
      if (cls.cornerCount === 5) expect(t.edgeHoles).toEqual([6, 6, 6, 6, 6]);
      else expect([...t.edgeHoles].sort()).toEqual([0, 0, 0, 8, 8, 8]);
    }
  });
});
