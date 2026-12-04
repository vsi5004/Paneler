import { describe, expect, it } from "vitest";
import { NodeIO } from "@gltf-transform/core";
import { generateTemplateDocument } from "@/lib/glb/generate";
import { parseGlb } from "@/lib/topology/gltf";
import { arapFlattenMesh } from "@/lib/flatten/arap";
import { groupPanelsByCongruence } from "@/lib/laser/congruence";
import { buildLaserTemplate } from "@/lib/laser/template";
import { defaultLaserSettings } from "@/lib/laser/constants";
import { cuteFrogColors, cuteFrogTopology } from "@/lib/topology/cuteFrog";
import { presetById } from "@/lib/topology/presets";

const ids = Array.from({ length: 31 }, (_, i) => `panel_${String(i + 1).padStart(3, "0")}_polygon`);

async function build(params?: Record<string, number>) {
  const bytes = await new NodeIO().writeBinary(generateTemplateDocument("cutefrog", params));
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

describe("Cute Frog", () => {
  it.each<Record<string, number>>([{}, { eyes: 70 }, { eyes: 120 }, { chubby: 0 }, { chubby: 200 }])(
    "lays out 31 closed panels with frozen ids (%o)",
    (params) => {
      const topo = cuteFrogTopology(1, params);
      expect(topo.panels.map((p) => p.id)).toEqual(ids);
      expect(topo.edges.every((e) => e.panelB)).toBe(true);
    },
  );

  it("has the cute parts: white eyes with pupils, pink cheeks, a pale chin and belly", () => {
    const topo = cuteFrogTopology(1);
    const colors = cuteFrogColors(topo);
    const byLabel = (label: string) => topo.panels.filter((p) => p.label === label).map((p) => colors[p.id]);
    expect(byLabel("Eye")).toEqual(["#ffffff", "#ffffff", "#ffffff", "#ffffff"]);
    expect(byLabel("Pupil")).toEqual(["#1c1c1c", "#1c1c1c"]);
    expect(byLabel("Cheek")).toEqual(["#f4a6b6", "#f4a6b6"]);
    expect(new Set([...byLabel("Chin"), ...byLabel("Belly front"), ...byLabel("Belly rear")])).toEqual(new Set(["#f5ddc0"]));
  });

  it.each<Record<string, number> | undefined>([undefined, { eyes: 120 }, { chubby: 0 }, { chubby: 200 }])(
    "flattens without folds and with under 5%% stretch (%o)",
    async (params) => {
      const { worst, folds } = await worstStretch(await build(params));
      expect(folds).toBe(0);
      expect(worst).toBeLessThan(0.05);
    },
    30_000,
  );

  it("stitches every seam, and mirror pairs share a template", async () => {
    const topo = await build();
    const settings = { ...defaultLaserSettings(), ...presetById("cutefrog")!.laserDefaults };
    const classes = groupPanelsByCongruence(topo);
    for (const cls of classes) {
      const t = buildLaserTemplate(topo, cls, settings);
      for (const n of t.edgeHoles) expect(n).toBeGreaterThan(0);
    }
    // 31 panels: four singles (face, two backs, chin), one centre spot, and
    // the rest in left/right pairs.
    expect(classes.reduce((n, c) => n + c.panelIds.length, 0)).toBe(31);
    expect(classes.filter((c) => c.panelIds.length === 2).length).toBeGreaterThanOrEqual(12);
  }, 30_000);
});
