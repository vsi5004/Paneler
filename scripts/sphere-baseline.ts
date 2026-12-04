/**
 * Regression guard for the sphere pipeline: writes, per preset, a hash of the
 * baked GLB plus the unfold outlines, default laser templates and ARAP
 * flattenings, so a change can be diffed against the previous output.
 *
 * Run: `npx tsx --tsconfig tsconfig.scripts.json scripts/sphere-baseline.ts <out.json> [--compare <before.json>]`
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import { NodeIO } from "@gltf-transform/core";

import { PRESETS, presetById } from "@/lib/topology/presets";
import { generateTemplateDocument } from "@/lib/glb/generate";
import { setLaserExtras } from "@/lib/glb/mutate";
import { defaultLaserSettings } from "@/lib/laser/constants";
import { parseDocument } from "@/lib/topology/gltf";
import { unfoldNet } from "@/lib/flatten/unfoldNet";
import { arapFlattenMesh } from "@/lib/flatten/arap";
import { groupPanelsByCongruence } from "@/lib/laser/congruence";
import { buildLaserTemplate } from "@/lib/laser/template";

const r = (x: number) => Math.round(x * 1e6) / 1e6;
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

function templateOptions(id: string) {
  const p = presetById(id)!;
  return {
    ...(p.laserSharpBendAnchors ? { sharpBendAnchors: true } : {}),
    ...(p.seamTrueFlatten ? { seamTrueBands: true } : {}),
    ...(p.laserCornerHoles ? { cornerHoles: true } : {}),
    ...(p.laserHoleCount ? { holeCount: p.laserHoleCount } : {}),
    ...(p.gatherCorrection !== undefined ? { gatherCorrection: p.gatherCorrection } : {}),
  };
}

async function snapshot() {
  const io = new NodeIO();
  const out: Record<string, Record<string, string>> = {};
  for (const preset of PRESETS) {
    const doc = generateTemplateDocument(preset.id);
    if (preset.laserDefaults) setLaserExtras(doc, { ...defaultLaserSettings(), ...preset.laserDefaults });
    const bytes = await io.writeBinary(doc);
    const topo = parseDocument(doc).topology;
    const entry: Record<string, string> = {
      glb: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
    };
    const net = unfoldNet(topo, { seamTrueBands: preset.seamTrueFlatten });
    entry.unfold = hash([...net.entries()].map(([id, p]) => [id, p.corners.map((c) => [r(c.x), r(c.y)]), p.sagittaRatios.map(r)]));
    const settings = { ...defaultLaserSettings(), ...preset.laserDefaults };
    const options = templateOptions(preset.id);
    for (const cls of groupPanelsByCongruence(topo)) {
      const t = buildLaserTemplate(topo, cls, settings, options);
      entry[`template:${cls.label}`] = hash({
        cut: t.cutPath, seam: t.seamPath,
        holes: t.holes.map((h) => [r(h.x), r(h.y)]), edgeHoles: t.edgeHoles, edgeLengths: t.edgeLengths,
      });
      const flat = arapFlattenMesh(cls.representative, topo);
      entry[`arap:${cls.label}`] = flat ? hash(flat.flat.map((p) => [r(p.x), r(p.y)])) : "null";
    }
    out[preset.id] = entry;
  }
  return out;
}

async function main() {
  const [outPath, flag, beforePath] = process.argv.slice(2);
  const snap = await snapshot();
  await writeFile(outPath, JSON.stringify(snap, null, 2) + "\n");
  console.log(`wrote ${Object.keys(snap).length} presets to ${outPath}`);
  if (flag === "--compare" && beforePath) {
    const before = JSON.parse(await readFile(beforePath, "utf8")) as typeof snap;
    let diffs = 0;
    for (const [id, entry] of Object.entries(before)) {
      for (const [k, v] of Object.entries(entry)) {
        if (snap[id]?.[k] !== v) {
          diffs++;
          console.log(`DIFF ${id} ${k}: ${v} -> ${snap[id]?.[k] ?? "missing"}`);
        }
      }
    }
    const added = Object.keys(snap).filter((id) => !(id in before));
    if (added.length) console.log(`new presets (not compared): ${added.join(", ")}`);
    console.log(diffs ? `${diffs} differences` : "no differences in existing presets");
    process.exitCode = diffs ? 1 : 0;
  }
}

main();
