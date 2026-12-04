import { describe, expect, it } from "vitest";
import { NodeIO } from "@gltf-transform/core";
import { generateTemplateDocument } from "@/lib/glb/generate";
import { parseGlb } from "@/lib/topology/gltf";
import { arapFlattenMesh } from "@/lib/flatten/arap";
import { groupPanelsByCongruence } from "@/lib/laser/congruence";
import { buildLaserTemplate } from "@/lib/laser/template";
import { defaultLaserSettings } from "@/lib/laser/constants";
import { frogTopology } from "@/lib/topology/frog";
import { presetById } from "@/lib/topology/presets";

const ids = Array.from({ length: 13 }, (_, i) => `panel_${String(i + 1).padStart(3, "0")}_polygon`);

async function build(params?: Record<string, number>) {
  const bytes = await new NodeIO().writeBinary(generateTemplateDocument("frog", params));
  return (await parseGlb(bytes)).topology;
}

/** RMS and max edge stretch of a panel's flattening, and its fold-over count. */
function flattenStats(topo: Awaited<ReturnType<typeof build>>, index: number) {
  const m = arapFlattenMesh(topo.panels[index], topo)!;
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
  return { rms: Math.sqrt(strains.reduce((s, x) => s + x * x, 0) / strains.length), folds: Math.min(pos, neg) };
}

describe("Chubby Frog", () => {
  it("lays out 13 closed panels with frozen ids", () => {
    const topo = frogTopology(1);
    expect(topo.panels.map((p) => p.id)).toEqual(ids);
    expect(topo.edges.every((e) => e.panelB)).toBe(true);
  });

  it.each([
    ["chubby", 0],
    ["chubby", 200],
    ["eyes", 60],
    ["eyes", 140],
    ["legs", 60],
    ["legs", 140],
  ])("keeps the same panels at %s %i", (key, value) => {
    const topo = frogTopology(1, { [key]: value });
    expect(topo.panels.map((p) => p.id)).toEqual(ids);
    expect(topo.edges.every((e) => e.panelB)).toBe(true);
  });

  it("flattens every panel without folds and with little stretch", async () => {
    const topo = await build();
    expect(topo.surface?.size).toBe(13);
    for (let i = 0; i < topo.panels.length; i++) {
      const { rms, folds } = flattenStats(topo, i);
      expect(folds).toBe(0);
      // Whole-dome eyes measured 12% RMS; split into lid and eyeball, every
      // panel is under 5%.
      expect(rms).toBeLessThan(0.05);
    }
  }, 20_000);

  it.each([
    ["chubby", 0],
    ["chubby", 200],
    ["eyes", 140],
    ["legs", 60],
    ["legs", 140],
  ])("flattens cleanly at %s %i", async (key, value) => {
    const topo = await build({ [key]: value });
    for (let i = 0; i < topo.panels.length; i++) {
      const { rms, folds } = flattenStats(topo, i);
      expect(folds).toBe(0);
      expect(rms).toBeLessThan(0.06);
    }
  }, 20_000);

  it("names its templates after the frog's parts", async () => {
    const topo = await build();
    expect(groupPanelsByCongruence(topo).map((c) => c.label).sort()).toEqual(
      ["Back", "Belly", "Eye", "Eyelid", "Foot", "Head", "Side", "Thigh"],
    );
  });

  it("stitches every seam", async () => {
    const topo = await build();
    const settings = { ...defaultLaserSettings(), ...presetById("frog")!.laserDefaults };
    for (const cls of groupPanelsByCongruence(topo)) {
      const t = buildLaserTemplate(topo, cls, settings);
      expect(t.edgeHoles.length).toBeGreaterThan(0);
      for (const n of t.edgeHoles) expect(n).toBeGreaterThan(0);
    }
  });
});
