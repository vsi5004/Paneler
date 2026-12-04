# Non-spherical designs

How to make a design that isn't a ball: a pyramid, a frog, eventually a stuffed animal. The rules
come from building the 4-Panel Pyramid, the Chubby Frog (13 panels) and the Cute Frog (31 panels),
December 2026. AGENTS.md "Real surfaces" has the code-level contract.

## How a real surface works

A ball design stores only panel corners; every step rebuilds the panels as patches of a sphere. A
real-surface design stores each panel's own triangle mesh (`PanelTopology.surface`, GLB asset
extras `surface: "mesh"`), and every step measures that mesh instead:

- Flattening runs ARAP on the panel's mesh, seeded by projecting it onto its best-fit plane. Big
  panels flatten on a coarse copy, charted from the best-fit view or, for a steep dome, from its
  centre.
- Seam lengths, hole counts and corner turns come from 3D chords between seam points.
- Size is the longest distance across the whole surface, domes included ("Size (longest)", 1-8in).
- Gather is 1 unless the preset says otherwise; footbag-style construction uses 1.18.

Ball designs never touch this path. `scripts/sphere-baseline.ts` hashes every ball preset's output;
run it before and after any change and expect "no differences".

## Three ways to make one

1. **Flat faces** (`pyramid4`): give the preset `projectToSphere: false`. Faces are meshed flat in
   their own plane. Good for polyhedra.
2. **A shape built from a sphere** (`frog`, `cutefrog`): give the preset `displace`. Panels are
   laid out and meshed on the unit sphere, then every vertex is pushed out to the shape. Works for
   any shape you can see all of from its centre (a chubby animal with tucked legs, not a long tail).
   Draw the seams with `buildSeamLayout` (`lib/topology/seamLayout.ts`): curves on the sphere,
   domes centred on them, and a point inside each panel to name it. `lib/topology/cuteFrog.ts` is
   the worked example. Where two curves meet, one must end on the other; ends at one point share a
   `key`.
3. **Import from Blender** with the Sphere switch off: one mesh object per panel and a closed
   surface. Node transforms are applied and an inside-out model is flipped. Errors name the problem
   (open edges, a panel with a hole or in pieces, mixed face directions).

## Where seams go

- **On creases.** A dome (eye, leg) rises from a seam, so its crease is stitched. Make the bump
  start exactly on the panel outline (`cuteFrogDisplace`).
- **On colour changes.** Belly against back, cheek against face: one panel per colour region.
- **Features sit on a seam, never inside a panel.** A panel is one closed outline with no holes. A
  spot or eye in the middle of a panel can't be cut; centre it on a seam instead.
- **Split anything that stretches.** Flatten every panel and measure: aim for under 5% RMS edge
  stretch, never over 8%. A whole eye dome measured 12%; split in two by a seam through it, 4.7%.
  A lower dome also stretches less (eye height 0.3 → 0.2: 10% → 6%).
- **Design the look first, then hit the panel count.** Aim for the requested count (the Cute Frog:
  ~30) with roughly even panel sizes, cutting big regions (sides, belly, back) along the form. Don't
  recolour an existing ball layout to suggest the subject; that was tried and rejected.
- **Keep panels well short of half the sphere.** One head-to-tail strip (~180°) left 455 sliver
  triangles in the sphere mesher; a seam across the head fixed it. The frog's back (~150°) still
  leaves 16, harmless but a sign it's near the limit.
- **Keep slider extremes legal.** Domes must stay clear of seam junctions at every slider value:
  cap their size by clearance (the frog's legs at 140% ran into the back strip).

## Names, colours, holes

- Panel ids are frozen by what the panel is ("belly", "eyeL"), never by the order faces are found;
  that keeps paint and selection across slider moves.
- `Panel.label` ("Eye", "Belly") names the template. Give mirror pairs the same label so they share
  a template.
- Every seam needs holes: set `laserDefaults: { shortEdgeHoles: true }`, or reuse a footbag
  convention (`laserHoleCount`) when the layout is a footbag's.
- A shape that isn't a ball needs more distinct templates than a ball: the Cute Frog's 31 panels
  make 18 templates, mostly left/right pairs.

## Checklist before shipping a design

1. `npx tsx --tsconfig tsconfig.scripts.json scripts/sphere-baseline.ts <out.json> --compare <before.json>`.
2. Tests: panel count and frozen ids at every slider extreme, no folds, stretch bound, holes on
   every seam (`__tests__/frog.test.ts`, `__tests__/cuteFrog.test.ts`).
3. Render it and read the templates before baking; then `npm run bake:glb`.
4. In the app: gallery card, default view (it opens facing +z, so put the face there), All
   Templates, and sweep every slider.

## Not built yet

- Seam detection by hard edges or UV seams on imports with the switch off.
- Shapes you can't see all of from the centre (long tails, separate limbs).
- Puff along surface normals; a gather value calibrated on a stitched non-ball.
- Camera framing for long models.
