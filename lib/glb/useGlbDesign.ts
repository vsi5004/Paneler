"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { parseGlb, parseDocument, type ParsedGlb } from "@/lib/topology/gltf";
import {
  setLaserExtras,
  setMaterialColor,
  serializeDocument,
} from "@/lib/glb/mutate";
import type { LaserSettings } from "@/lib/laser/types";
import { defaultLaserSettings } from "@/lib/laser/constants";
import { linearRgbaToHex } from "@/lib/glb/build";
import {
  generateTemplateDocument,
  generateDocumentFromTopology,
  TARGET_TOTAL_TRIANGLES,
  DRAFT_TOTAL_TRIANGLES,
} from "@/lib/glb/generate";
import { presetById, type PresetParams } from "@/lib/topology/presets";
import type { PanelColors, PanelTopology } from "@/lib/types";
import { fetchGlbBytes } from "./prefetch";

/** Preset provenance + current shape param values for the loaded design. */
export interface DesignInfo {
  presetId: string;
  params: PresetParams;
}

/**
 * Draft = coarse mesh while a slider drags; full = final quality on
 * release; play = an animation frame — full quality, no debounce. (A
 * lighter mesh doubled the frame rate but visibly faceted the puffed
 * panels mid-animation.)
 */
export type RegenQuality = "draft" | "full" | "play";

/**
 * Trailing debounce for mid-drag regens. Long enough that the natural
 * micro-pauses while aiming a slider never fire a regen (each one runs
 * a full synchronous rebuild — subdivision + flatten — which freezes
 * the thumb for a second on heavy presets like the Spiral, making fine
 * adjustment nearly impossible). Releasing the slider always fires an
 * immediate full-quality regen, so the only cost of the longer wait is
 * a slightly later mid-drag preview.
 */
const DRAFT_DEBOUNCE_MS = 400;

export interface UseGlbDesignResult {
  /** Latest GLB bytes — kept so the renderer can pass them to GLTFLoader. */
  bytes: Uint8Array | null;
  topology: PanelTopology | null;
  panelColors: PanelColors;
  /**
   * Preset id + shape param values parsed from the GLB's asset extras, or null
   * for custom uploads. Non-null only enables Shape sliders when the preset is
   * known and declares params.
   */
  designInfo: DesignInfo | null;
  /** Bumps on every panelColors mutation so memoized derived state can invalidate. */
  version: number;
  loading: boolean;
  error: string | null;

  /** Load a GLB by HTTP URL — used for the preset/template list. */
  loadFromUrl: (url: string) => Promise<void>;
  /** Load from already-fetched bytes (file upload, R2 fetch). */
  loadFromBytes: (bytes: Uint8Array, options?: { projectToSphere?: boolean }) => Promise<void>;

  /** Replace the entire panelColors map. Mirrors changes onto the GLB document. */
  setPanelColors: (next: PanelColors | ((prev: PanelColors) => PanelColors)) => void;
  /** Convenience: set one panel's color. */
  setPanelColor: (panelId: string, hex: string) => void;
  /** Reset a panel back to its template default (the linear baseColor on the parsed material). */
  resetPanel: (panelId: string) => void;
  /**
   * Set one shape param and regenerate the design's geometry from its preset.
   * Colors survive because panel ids are stable across param values.
   */
  setDesignParam: (key: string, value: number, quality: RegenQuality) => void;
  /** Laser template settings (footbag size, bite depth) for the loaded design. */
  laserSettings: LaserSettings;
  /**
   * Update laser settings: React state plus a direct extras write on the
   * parsed document (no geometry regeneration), so both save paths persist
   * them. Works for designs without preset provenance (Blender imports).
   */
  setLaserSettings: (partial: Partial<LaserSettings>) => void;
  /** Serialize the current GLB document back to bytes (for save). */
  serialize: () => Promise<Uint8Array | null>;
  /** Clear loaded design. */
  reset: () => void;
}

export function useGlbDesign(): UseGlbDesignResult {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [parsed, setParsed] = useState<ParsedGlb | null>(null);
  const [panelColors, setPanelColorsState] = useState<PanelColors>({});
  const [designInfo, setDesignInfo] = useState<DesignInfo | null>(null);
  const [laserSettings, setLaserSettingsState] = useState<LaserSettings>(
    defaultLaserSettings(),
  );
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Cache template defaults so resetPanel can recover them after edits.
  const defaultsRef = useRef<PanelColors>({});
  // Latest panelColors, readable inside async regen callbacks.
  const panelColorsRef = useRef<PanelColors>({});
  // Latest designInfo so rapid setDesignParam calls compound before re-render.
  const designInfoRef = useRef<DesignInfo | null>(null);
  // Latest laser settings, readable inside the regen path.
  const laserSettingsRef = useRef<LaserSettings>(defaultLaserSettings());
  // When > 0, the bytes-parse effect skips a run: a param regen already set
  // `parsed` from the freshly generated document, and re-parsing would clobber
  // defaultsRef (template default colors) and reset panelColors from materials.
  const skipParseRef = useRef(0);
  // Trailing-debounce timer for draft-quality regens while a slider drags.
  const regenTimerRef = useRef<number | null>(null);
  // Monotonic counter; stale async regen completions are dropped.
  const regenCounterRef = useRef(0);
  // Import-time notice (e.g. ball extraction failed, viewing raw model).
  // The parse effect clears `error` on success, so a notice set by
  // loadFromBytes must ride through it instead of being wiped.
  const importNoticeRef = useRef<string | null>(null);

  useEffect(() => {
    panelColorsRef.current = panelColors;
  }, [panelColors]);

  // Parse bytes → topology + materials. Initialise panelColors from the
  // material's baseColorFactor so a freshly-loaded design starts at its
  // baked colors.
  useEffect(() => {
    if (skipParseRef.current > 0) {
      skipParseRef.current -= 1;
      return;
    }
    if (!bytes) {
      setParsed(null);
      setPanelColorsState({});
      setDesignInfo(null);
      designInfoRef.current = null;
      const laserDefaults = defaultLaserSettings();
      setLaserSettingsState(laserDefaults);
      laserSettingsRef.current = laserDefaults;
      defaultsRef.current = {};
      return;
    }
    let cancelled = false;
    parseGlb(bytes)
      .then((p) => {
        if (cancelled) return;
        const defaults: PanelColors = {};
        for (const m of p.materials) {
          defaults[m.panelId] = linearRgbaToHex(m.baseColorLinear);
        }
        defaultsRef.current = defaults;
        setParsed(p);
        setPanelColorsState(defaults);
        // Shape sliders need preset provenance; laser settings do not.
        const info: DesignInfo | null =
          p.design?.presetId !== undefined
            ? { presetId: p.design.presetId, params: p.design.params }
            : null;
        setDesignInfo(info);
        designInfoRef.current = info;
        const laser: LaserSettings = p.design?.laser ?? defaultLaserSettings();
        setLaserSettingsState(laser);
        laserSettingsRef.current = laser;
        setVersion((v) => v + 1);
        setError(importNoticeRef.current);
        importNoticeRef.current = null;
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to parse GLB");
      });
    return () => {
      cancelled = true;
    };
  }, [bytes]);

  // Mirror panelColors → gltf-transform document materials so the next
  // serialize() captures the latest edits without us having to thread the
  // doc through every callback.
  useEffect(() => {
    if (!parsed) return;
    for (const [panelId, hex] of Object.entries(panelColors)) {
      setMaterialColor(parsed.document, panelId, hex);
    }
  }, [panelColors, parsed]);

  // Invalidate any in-flight or pending param regen (e.g. before loading a
  // different design) so a stale completion can't clobber the new state.
  const cancelRegen = useCallback(() => {
    regenCounterRef.current += 1;
    if (regenTimerRef.current !== null) {
      window.clearTimeout(regenTimerRef.current);
      regenTimerRef.current = null;
    }
  }, []);

  const loadFromBytes = useCallback(async (
    newBytes: Uint8Array,
    options: { projectToSphere?: boolean } = {},
  ) => {
    cancelRegen();
    setLoading(true);
    setError(null);
    let finalBytes = newBytes;
    // Foreign ball GLBs (artist models with no panelId structure) get the
    // same seam-extraction pipeline as scripts/import-ball-topology.ts and
    // are rebuilt as a real Paneler design — panels, flat net, and laser
    // templates all work, and the source's textures are dropped. If
    // extraction fails, fall back to viewing the raw GLB and say why.
    try {
      const probe = await parseGlb(newBytes);
      if (probe.topology.panels.length === 0 && options.projectToSphere === false) {
        // Keep the model's real shape: one mesh object per panel.
        const { extractSurfaceTopology } = await import(
          "@/lib/topology/extractSurface"
        );
        const raw = extractSurfaceTopology(probe.document);
        const doc = generateDocumentFromTopology(raw, {
          assetName: "imported-model",
          projectToSphere: false,
        });
        finalBytes = await serializeDocument(doc);
      } else if (probe.topology.panels.length === 0) {
        const { extractBallTopology } = await import(
          "@/lib/topology/extractBall"
        );
        const raw = extractBallTopology(probe.document);
        const doc = generateDocumentFromTopology(raw, {
          assetName: "imported-ball",
        });
        finalBytes = await serializeDocument(doc);
      }
    } catch (err) {
      importNoticeRef.current = `${
        options.projectToSphere === false ? "Panel import" : "Ball extraction"
      } failed (${
        err instanceof Error ? err.message : String(err)
      }) — showing the raw model`;
    }
    // Trigger the parse effect — actual parse is async there.
    setBytes(finalBytes);
    setLoading(false);
  }, [cancelRegen]);

  const loadFromUrl = useCallback(
    async (url: string) => {
      cancelRegen();
      setLoading(true);
      setError(null);
      try {
        // Reuses a download a hover over the template's card already started.
        setBytes(await fetchGlbBytes(url));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load GLB");
      } finally {
        setLoading(false);
      }
    },
    [cancelRegen],
  );

  const setPanelColors = useCallback(
    (next: PanelColors | ((prev: PanelColors) => PanelColors)) => {
      setPanelColorsState((prev) => {
        const value = typeof next === "function" ? next(prev) : next;
        return value;
      });
      setVersion((v) => v + 1);
    },
    [],
  );

  const setPanelColor = useCallback((panelId: string, hex: string) => {
    setPanelColors((prev) => ({ ...prev, [panelId]: hex }));
  }, [setPanelColors]);

  const resetPanel = useCallback(
    (panelId: string) => {
      const def = defaultsRef.current[panelId];
      if (def === undefined) return;
      setPanelColor(panelId, def);
    },
    [setPanelColor],
  );

  // Regenerate geometry from the preset at the given params, carrying the
  // current colors over (panel ids are stable across param values). Replaces
  // both `parsed` (topology/materials/document) and `bytes` (canvas) directly;
  // the bytes-parse effect is skipped via skipParseRef.
  const applyGenerated = useCallback(
    async (info: DesignInfo, targetTriangles: number) => {
      const generation = ++regenCounterRef.current;
      try {
        const doc = generateTemplateDocument(
          info.presetId,
          info.params,
          panelColorsRef.current,
          { targetTriangles },
        );
        // The fresh document only carries preset extras — re-apply the
        // laser settings or a slider regen would silently drop them.
        setLaserExtras(doc, laserSettingsRef.current);
        const newBytes = await serializeDocument(doc);
        if (generation !== regenCounterRef.current) return; // superseded
        skipParseRef.current += 1;
        const next = parseDocument(doc);
        // Params that change the panel set (the Kaleidoscope's panel count)
        // bring new ids: adopt their template colors so the flat net and
        // Summary show what the 3D view shows.
        const fresh = next.materials.filter(
          (m) => panelColorsRef.current[m.panelId] === undefined,
        );
        if (fresh.length > 0) {
          setPanelColorsState((prev) => {
            const merged = { ...prev };
            for (const m of fresh) {
              const hex = linearRgbaToHex(m.baseColorLinear);
              merged[m.panelId] = hex;
              defaultsRef.current[m.panelId] = hex;
            }
            return merged;
          });
        }
        setParsed(next);
        setBytes(newBytes);
        setVersion((v) => v + 1);
        setError(null);
      } catch (err) {
        if (generation !== regenCounterRef.current) return;
        setError(
          err instanceof Error ? err.message : "Failed to regenerate design",
        );
      }
    },
    [],
  );

  const setDesignParam = useCallback(
    (key: string, value: number, quality: RegenQuality) => {
      const info = designInfoRef.current;
      if (!info || !presetById(info.presetId)) return;
      const next: DesignInfo = {
        presetId: info.presetId,
        params: { ...info.params, [key]: value },
      };
      designInfoRef.current = next;
      setDesignInfo(next);
      // A palette change re-applies template colors: clearing the current
      // ones lets applyGenerated adopt every panel's new default.
      if (presetById(info.presetId)?.recolorParams?.includes(key)) {
        panelColorsRef.current = {};
      }

      if (regenTimerRef.current !== null) {
        window.clearTimeout(regenTimerRef.current);
        regenTimerRef.current = null;
      }
      if (quality === "full" || quality === "play") {
        void applyGenerated(next, TARGET_TOTAL_TRIANGLES);
      } else {
        regenTimerRef.current = window.setTimeout(() => {
          regenTimerRef.current = null;
          void applyGenerated(next, DRAFT_TOTAL_TRIANGLES);
        }, DRAFT_DEBOUNCE_MS);
      }
    },
    [applyGenerated],
  );

  const setLaserSettings = useCallback(
    (partial: Partial<LaserSettings>) => {
      const next: LaserSettings = { ...laserSettingsRef.current, ...partial };
      laserSettingsRef.current = next;
      setLaserSettingsState(next);
      // Mirror onto the live document so serialize() captures it. No
      // regeneration — laser settings only affect the template pane.
      if (parsed) setLaserExtras(parsed.document, next);
    },
    [parsed],
  );

  // Drop any pending draft regen on unmount.
  useEffect(() => {
    return () => {
      if (regenTimerRef.current !== null) {
        window.clearTimeout(regenTimerRef.current);
      }
    };
  }, []);

  const serialize = useCallback(async () => {
    if (!parsed) return null;
    return serializeDocument(parsed.document);
  }, [parsed]);

  const reset = useCallback(() => {
    cancelRegen();
    setBytes(null);
    setParsed(null);
    setPanelColorsState({});
    setDesignInfo(null);
    designInfoRef.current = null;
    const laserDefaults = defaultLaserSettings();
    setLaserSettingsState(laserDefaults);
    laserSettingsRef.current = laserDefaults;
    defaultsRef.current = {};
    setError(null);
  }, [cancelRegen]);

  return {
    bytes,
    topology: parsed?.topology ?? null,
    panelColors,
    designInfo,
    version,
    loading,
    error,
    loadFromUrl,
    loadFromBytes,
    setPanelColors,
    setPanelColor,
    resetPanel,
    setDesignParam,
    laserSettings,
    setLaserSettings,
    serialize,
    reset,
  };
}
