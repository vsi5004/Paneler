/**
 * Hard-coded laser-template parameters. Values are the user's proven
 * production settings (footbag-templates repo / Footbag-Panel-Generator
 * settings), deliberately not exposed in the UI — only footbag size and
 * bite depth are user-adjustable.
 */

import { SPHERE_RADIUS } from "@/lib/glb/generate";
import type { LaserSettings } from "@/lib/laser/types";

/** Diameter of each laser-cut stitch hole. */
export const STITCH_HOLE_DIAMETER_MM = 0.2;
/** Nominal hole-to-hole pitch along a seam. */
export const HOLE_SPACING_MM = 2.5;
/**
 * Default pair bunching on spacing-laid seams: each hole pair closes up by
 * this much, end holes fixed (see fixedEndOffsets). The Hole bunching
 * slider overrides it.
 */
export const HOLE_BUNCHING_MM = 0.4;
/** Distance of the first/last hole from a panel corner. */
export const CORNER_MARGIN_MM = 0;
/**
 * Seam runs shorter than this fraction of the panel's longest run get no
 * stitch holes — the truncation families' hex-hex "short edges" (proven
 * physical templates use short/long ratios of 0.25–0.4 with unholed
 * short edges). Equal-edged panels are unaffected.
 */
export const HOLE_MIN_RUN_RATIO = 0.55;

export const DEFAULT_BITE_DEPTH_MM = 2;
export const DEFAULT_DIAMETER_IN = 1.8;
export const MIN_DIAMETER_IN = 1.5;
export const MAX_DIAMETER_IN = 2.5;
/** Size range for real-surface designs (longest dimension), plush kits included. */
export const MIN_REAL_SIZE_IN = 1;
export const MAX_REAL_SIZE_IN = 8;
export const MIN_BITE_DEPTH_MM = 0.5;
export const MAX_BITE_DEPTH_MM = 4;
/**
 * Edge curvature as a percentage of the true spherical bulge: 100 = the
 * geometric sagitta of each edge's great-circle arc (default), 0 =
 * straight polygon edges, >100 = extra bow. Reference: the proven
 * footbag-templates pentagons (curveRadius 40mm on 17.5mm sides) sit at
 * ≈55% of spherical.
 */
export const DEFAULT_CURVATURE_PCT = 100;
export const MIN_CURVATURE_PCT = 0;
export const MAX_CURVATURE_PCT = 150;
export const MIN_HOLE_SPACING_MM = 1.5;
export const MAX_HOLE_SPACING_MM = 5;
/** Holes-per-hex-edge slider (count-controlled templates): even, ≥ 4. */
export const DEFAULT_HEX_EDGE_HOLES = 6;
/**
 * How far inside the cut line the edge-marker hole sits (see
 * HoleCountConvention.markEdge): in the seam allowance, close to the edge.
 */
export const EDGE_MARKER_INSET_MM = 0.5;
export const MIN_HEX_EDGE_HOLES = 4;
export const MAX_HEX_EDGE_HOLES = 16;
/** Short-edge extension slider bounds (extra fabric past the corner stitch). */
export const MIN_SHORT_EDGE_EXTENSION_MM = 0;
export const MAX_SHORT_EDGE_EXTENSION_MM = 5;
export const MIN_CORNER_MARGIN_MM = 0;
export const MAX_CORNER_MARGIN_MM = 5;

/**
 * Empirical gather/fabric correction on linear panel dimensions.
 *
 * Real footbags gather fabric and sit loose, so proven panels are larger
 * than rigid sphere geometry predicts. Calibrated on TOTAL FABRIC AREA
 * (the quantity that determines finished bag size — matching any single
 * panel's side length is a false anchor, because the proven 32-panel
 * design deliberately under-sizes its truncated hexes relative to
 * equal-area sharing while over-sizing pentagons).
 *
 * From the footbag-templates repo (32-panel series, per-size JSONs):
 * seam-enclosed area of 12 pentagons + 20 truncated hexes vs the target
 * sphere's surface:
 *
 *   1.6in: 6878mm² / 5189mm² → K = 1.151
 *   1.7in: 7992mm² / 5858mm² → K = 1.168
 *   1.8in: 9192mm² / 6567mm² → K = 1.183
 *   2.0in: 12236mm² / 8107mm² → K = 1.229
 *
 * K drifts up with size (bigger bags gather relatively more); 1.18
 * matches the 1.8in flagship and sits mid-range. Because the flatten is
 * equal-area, applying K linearly makes our total fabric = K² × sphere
 * area = the proven total, regardless of panel tiling.
 */
export const GATHER_CORRECTION = 1.18;

/**
 * Millimeters of physical fabric per topology sphere unit. The gather
 * correction is a per-design constant, not a user control: 1.18 is
 * calibrated on the proven 32-panel bags; single-seam designs override
 * it via their preset (the Spiral stitched at 1.18 came out ~18%
 * oversize — its seams take up almost nothing, so it carries 1.02).
 */
export function mmPerUnit(
  diameterIn: number,
  gatherCorrection: number = GATHER_CORRECTION,
): number {
  return ((diameterIn * 25.4) / 2 / SPHERE_RADIUS) * gatherCorrection;
}

/**
 * Millimeters per topology unit for a design that keeps its real shape:
 * `sizeIn` is its largest dimension (see sizeAcross). No gather by default,
 * so flat faces cut at their true size.
 */
export function mmPerUnitReal(sizeIn: number, sizeUnits: number, gatherCorrection = 1): number {
  return ((sizeIn * 25.4) / (sizeUnits || 1)) * gatherCorrection;
}

/** Fresh default settings object (new designs, missing extras). */
export function defaultLaserSettings(): LaserSettings {
  return {
    diameterIn: DEFAULT_DIAMETER_IN,
    biteDepthMm: DEFAULT_BITE_DEPTH_MM,
    curvaturePct: DEFAULT_CURVATURE_PCT,
    curvatureByType: {},
    showHoles: true,
    holeSpacingMm: HOLE_SPACING_MM,
    cornerMarginMm: CORNER_MARGIN_MM,
    shortEdgeHoles: false,
    shortEdgeExtensionMm: 0,
    sharpCorners: false,
    hexEdgeHoles: DEFAULT_HEX_EDGE_HOLES,
    edgeMarker: true,
  };
}

// SVG conventions (LightBurn/LaserWeb map colors to operations).
export const CUT_COLOR = "#000000";
export const HOLE_COLOR = "#ff0000";
export const CUT_STROKE_MM = 0.17;
export const HOLE_STROKE_MM = 0.1;
export const MARGIN_MM = 10;

/** Sampling density for outline offsetting / hole placement. */
export const SAMPLE_STEP_MM = 0.4;

/** A panel type's edge curvature: its own override, else the shared value. */
export function curvatureFor(settings: LaserSettings, typeLabel: string): number {
  return settings.curvatureByType[typeLabel] ?? settings.curvaturePct;
}
