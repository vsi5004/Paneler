"use client";

import { Slider } from "@/components/ui/slider";
import {
  MAX_BITE_DEPTH_MM,
  MAX_SHORT_EDGE_EXTENSION_MM,
  MIN_SHORT_EDGE_EXTENSION_MM,
  MAX_CORNER_MARGIN_MM,
  MAX_CURVATURE_PCT,
  MAX_DIAMETER_IN,
  MAX_REAL_SIZE_IN,
  MAX_HOLE_SPACING_MM,
  MIN_BITE_DEPTH_MM,
  MIN_CORNER_MARGIN_MM,
  MIN_CURVATURE_PCT,
  MIN_DIAMETER_IN,
  MIN_REAL_SIZE_IN,
  MIN_HOLE_SPACING_MM,
  MAX_HEX_EDGE_HOLES,
  MIN_HEX_EDGE_HOLES,
  curvatureFor,
} from "@/lib/laser/constants";
import type { LaserSettings } from "@/lib/laser/types";

interface LaserSettingsPanelProps {
  values: LaserSettings;
  onChange: (partial: Partial<LaserSettings>) => void;
  /**
   * Whether the loaded design has simple polygon panels (≤6 corners).
   * Wavy imported shapes (trionda pinwheels, baseball) carry their
   * curvature in the boundary data itself, and their holes are laid
   * corner-anchored/evenly — so both the edge-bulge and corner-margin
   * sliders are meaningless there and hidden.
   */
  hasPolygonPanels: boolean;
  /**
   * Whether the design has edges of different lengths (e.g. soccer ball
   * hex-hex vs hex-pent). When false, the short-edge holes toggle and
   * extension slider are hidden — they're meaningless on equal-edge
   * designs like the tetrahedron or cube.
   */
  hasShortEdges: boolean;
  /**
   * Present for templates whose stitch holes are set by count (circle
   * soccers, GP(3,0)): replaces the Hole spacing slider with a
   * Holes-per-hex-edge slider showing the resulting hole-to-hole distance
   * (undefined while it can't be measured), and hides the spacing-based
   * controls — short-edge holes and extension, corner margin.
   */
  holeCount?: {
    gapMm: number | undefined;
    sliderLabel: string;
    matchSide: string;
    /** The side the convention marks with an extra hole; shows the Edge marker switch. */
    markEdgeLabel?: string;
  };
  /**
   * Hole bunching slider: the design's value until the slider moves, and
   * the max (half the pitch). Absent → hidden (closed single-seam balls).
   */
  bunching?: { defaultMm: number; maxMm: number };
  /**
   * The design's panel types (template labels). With more than one, Panel
   * curvature becomes one slider per type.
   */
  panelTypes: string[];
  /**
   * The design keeps its real shape (a pyramid, not a ball): size is its
   * largest dimension, and there's no sphere bulge to scale, so the
   * curvature sliders are hidden.
   */
  realSurface?: boolean;
}

/**
 * Sidebar "Templates" section: footbag size, bite depth, stitch holes and
 * curvature. Hole size and gather correction are hard-coded to proven values
 * in lib/laser/constants.ts.
 */
export function LaserSettingsPanel({
  values,
  onChange,
  hasPolygonPanels,
  hasShortEdges,
  holeCount,
  bunching,
  panelTypes,
  realSurface = false,
}: LaserSettingsPanelProps) {
  const first = (v: number | readonly number[]) =>
    Array.isArray(v) ? v[0] : (v as number);
  return (
    <section>
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="font-heading text-lg tracking-[0.15em] text-foreground">
          Templates
        </h2>
        <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          cut settings
        </span>
      </div>
      <div className="flex flex-col gap-4">
        <div>
          <div className="mb-2 flex items-baseline justify-between">
            <label className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">
              {realSurface ? "Size (longest)" : "Footbag size"}
            </label>
            <span className="font-mono text-[10px] tabular-nums text-foreground">
              {values.diameterIn.toFixed(2)}in
            </span>
          </div>
          <Slider
            value={[values.diameterIn]}
            min={realSurface ? MIN_REAL_SIZE_IN : MIN_DIAMETER_IN}
            max={realSurface ? MAX_REAL_SIZE_IN : MAX_DIAMETER_IN}
            step={0.05}
            onValueChange={(v) => onChange({ diameterIn: first(v) })}
          />
        </div>
        <div>
          <div className="mb-2 flex items-baseline justify-between">
            <label className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">
              Bite depth
            </label>
            <span className="font-mono text-[10px] tabular-nums text-foreground">
              {values.biteDepthMm.toFixed(1)}mm
            </span>
          </div>
          <Slider
            value={[values.biteDepthMm]}
            min={MIN_BITE_DEPTH_MM}
            max={MAX_BITE_DEPTH_MM}
            step={0.1}
            onValueChange={(v) => onChange({ biteDepthMm: first(v) })}
          />
        </div>
        {holeCount ? (
        <div>
          <div className="mb-2 flex items-baseline justify-between">
            <label className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">
              {holeCount.sliderLabel}
            </label>
            <span className="font-mono text-[10px] tabular-nums text-foreground">
              {values.hexEdgeHoles}
            </span>
          </div>
          <Slider
            value={[values.hexEdgeHoles]}
            min={MIN_HEX_EDGE_HOLES}
            max={MAX_HEX_EDGE_HOLES}
            step={2}
            onValueChange={(v) => onChange({ hexEdgeHoles: first(v) })}
          />
          <p className="mt-1.5 font-mono text-[10px] tabular-nums text-muted-foreground">
            {holeCount.gapMm !== undefined
              ? `Holes ${holeCount.gapMm.toFixed(2)}mm apart`
              : "Measuring hole spacing…"}
            {" · "}
            {values.hexEdgeHoles - 2} per {holeCount.matchSide}
          </p>
          {holeCount.markEdgeLabel && (
            <div className="mt-3">
              <div className="flex items-center justify-between">
                <label
                  className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground"
                  htmlFor="edge-marker"
                >
                  Edge marker
                </label>
                <button
                  id="edge-marker"
                  type="button"
                  role="switch"
                  aria-checked={values.edgeMarker}
                  onClick={() => onChange({ edgeMarker: !values.edgeMarker })}
                  className={`relative h-4 w-8 rounded-full border transition-colors ${
                    values.edgeMarker
                      ? "border-primary bg-primary/30"
                      : "border-border bg-muted"
                  }`}
                >
                  <span
                    className={`absolute top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full transition-all ${
                      values.edgeMarker
                        ? "left-[calc(100%-0.75rem)] bg-primary"
                        : "left-1 bg-muted-foreground"
                    }`}
                  />
                </button>
              </div>
              <p className="mt-1.5 font-mono text-[10px] text-muted-foreground">
                Extra hole near the cut edge marks {holeCount.markEdgeLabel}
              </p>
            </div>
          )}
        </div>
        ) : (
        <div>
          <div className="mb-2 flex items-baseline justify-between">
            <label className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">
              Hole spacing
            </label>
            <span className="font-mono text-[10px] tabular-nums text-foreground">
              {values.holeSpacingMm.toFixed(1)}mm
            </span>
          </div>
          <Slider
            value={[values.holeSpacingMm]}
            min={MIN_HOLE_SPACING_MM}
            max={MAX_HOLE_SPACING_MM}
            step={0.1}
            onValueChange={(v) => onChange({ holeSpacingMm: first(v) })}
          />
        </div>
        )}
        {bunching && (() => {
          const max = Math.max(0, Math.floor(bunching.maxMm * 10) / 10);
          const value = Math.min(values.holeBunchingMm ?? bunching.defaultMm, max);
          return (
            <div>
              <div className="mb-2 flex items-baseline justify-between">
                <label className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">
                  Hole bunching
                </label>
                <span className="font-mono text-[10px] tabular-nums text-foreground">
                  {value.toFixed(1)}mm
                </span>
              </div>
              <Slider
                value={[value]}
                min={0}
                max={max}
                step={0.1}
                onValueChange={(v) => onChange({ holeBunchingMm: first(v) })}
              />
              <p className="mt-1.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                {value > 0
                  ? `Holes in pairs: gap ${value.toFixed(1)}mm shorter inside a pair, longer between`
                  : "Off: holes evenly spaced"}
              </p>
            </div>
          );
        })()}
        {hasShortEdges && !holeCount && (
        <div className="flex items-center justify-between">
          <label
            className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground"
            htmlFor="short-edge-holes"
          >
            Short-edge holes
          </label>
          <button
            id="short-edge-holes"
            type="button"
            role="switch"
            aria-checked={values.shortEdgeHoles}
            onClick={() => onChange({ shortEdgeHoles: !values.shortEdgeHoles })}
            className={`relative h-4 w-8 rounded-full border transition-colors ${
              values.shortEdgeHoles
                ? "border-primary bg-primary/30"
                : "border-border bg-muted"
            }`}
          >
            <span
              className={`absolute top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full transition-all ${
                values.shortEdgeHoles
                  ? "left-[calc(100%-0.75rem)] bg-primary"
                  : "left-1 bg-muted-foreground"
              }`}
            />
          </button>
        </div>
        )}
        {hasShortEdges && !values.shortEdgeHoles && !holeCount && (
        <div>
          <div className="mb-2 flex items-baseline justify-between">
            <label className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">
              Short edge extension
            </label>
            <span className="font-mono text-[10px] tabular-nums text-foreground">
              {values.shortEdgeExtensionMm.toFixed(1)}mm
            </span>
          </div>
          <Slider
            value={[values.shortEdgeExtensionMm]}
            min={MIN_SHORT_EDGE_EXTENSION_MM}
            max={MAX_SHORT_EDGE_EXTENSION_MM}
            step={0.5}
            onValueChange={(v) => onChange({ shortEdgeExtensionMm: first(v) })}
          />
        </div>
        )}
        {hasPolygonPanels && !holeCount && (
        <div>
          <div className="mb-2 flex items-baseline justify-between">
            <label className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">
              Corner margin
            </label>
            <span className="font-mono text-[10px] tabular-nums text-foreground">
              {values.cornerMarginMm.toFixed(2)}mm
            </span>
          </div>
          <Slider
            value={[values.cornerMarginMm]}
            min={MIN_CORNER_MARGIN_MM}
            max={MAX_CORNER_MARGIN_MM}
            step={0.25}
            onValueChange={(v) => onChange({ cornerMarginMm: first(v) })}
          />
        </div>
        )}
        {hasPolygonPanels && !realSurface &&
          (panelTypes.length > 1 ? panelTypes : [null]).map((type) => {
            const pct = type === null ? values.curvaturePct : curvatureFor(values, type);
            return (
              <div key={type ?? "all"}>
                <div className="mb-2 flex items-baseline justify-between">
                  <label className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground">
                    {type === null ? "Panel curvature" : `${type} curvature`}
                  </label>
                  <span className="font-mono text-[10px] tabular-nums text-foreground">
                    {pct.toFixed(0)}%
                  </span>
                </div>
                <Slider
                  value={[pct]}
                  min={MIN_CURVATURE_PCT}
                  max={MAX_CURVATURE_PCT}
                  step={5}
                  onValueChange={(v) =>
                    onChange(
                      type === null
                        ? { curvaturePct: first(v) }
                        : { curvatureByType: { ...values.curvatureByType, [type]: first(v) } },
                    )
                  }
                />
              </div>
            );
          })}
        {(panelTypes.length > 1
          ? panelTypes.some((type) => curvatureFor(values, type) === 0)
          : values.curvaturePct === 0) && (
        <div className="flex items-center justify-between">
          <label
            className="font-mono text-[10px] uppercase tracking-[0.15em] text-muted-foreground"
            htmlFor="sharp-corners"
          >
            Sharp corners
          </label>
          <button
            id="sharp-corners"
            type="button"
            role="switch"
            aria-checked={values.sharpCorners}
            onClick={() => onChange({ sharpCorners: !values.sharpCorners })}
            className={`relative h-4 w-8 rounded-full border transition-colors ${
              values.sharpCorners
                ? "border-primary bg-primary/30"
                : "border-border bg-muted"
            }`}
          >
            <span
              className={`absolute top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full transition-all ${
                values.sharpCorners
                  ? "left-[calc(100%-0.75rem)] bg-primary"
                  : "left-1 bg-muted-foreground"
              }`}
            />
          </button>
        </div>
        )}
      </div>
    </section>
  );
}
