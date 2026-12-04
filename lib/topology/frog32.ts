import { Matrix4, Vector3 } from "three";
import type { PanelColors, PanelTopology } from "@/lib/types";
import { truncatedIcosahedronFamily } from "./truncationFamily";

/**
 * The Cute Frog: the 32-panel footbag (12 pentagons, 20 truncated hexagons,
 * short hex-hex sides as the proven templates have them) turned into a frog.
 *
 * Tilted 35° forward from a pair of neighbouring pentagons, the pentagons
 * land where a frog has features: two wide-set at the top front (eyes), two
 * low at the front sides (front feet), two under the back (thighs), and one
 * in the middle of the face. Those pentagons rise as domes from their own
 * seams, so each crease is a stitched seam; the rest of the ball is pushed
 * out to a round, chubby body. Coordinates: y up, z toward the face, x to the
 * frog's left.
 */

export interface Frog32Params {
  /** Body width and length against its height, %. */
  chubby: number;
  /** How far the eyes stand out, %. */
  eyes: number;
  /** How far the legs stand out, %. */
  legs: number;
}

export const FROG32_DEFAULTS: Frog32Params = { chubby: 100, eyes: 100, legs: 100 };

/** The 32-panel footbag's hex-hex side, as the Soccer Ball preset's default. */
const SHORT_EDGE = 0.40102;
const TILT = (35 * Math.PI) / 180;

type Role = "eye" | "foot" | "thigh" | "face" | "cheek" | "belly" | "spot" | "body";

/** Where each feature's pentagon sits after the tilt (see the file comment). */
const PENTAGON_ROLES: { role: Role; at: Vector3 }[] = [
  { role: "eye", at: new Vector3(0.526, 0.697, 0.488) },
  { role: "eye", at: new Vector3(-0.526, 0.697, 0.488) },
  { role: "foot", at: new Vector3(0.851, -0.301, 0.43) },
  { role: "foot", at: new Vector3(-0.851, -0.301, 0.43) },
  { role: "thigh", at: new Vector3(0.526, -0.697, -0.488) },
  { role: "thigh", at: new Vector3(-0.526, -0.697, -0.488) },
  { role: "face", at: new Vector3(0, -0.057, 1) },
  { role: "spot", at: new Vector3(0.851, 0.301, -0.43) },
  { role: "spot", at: new Vector3(-0.851, 0.301, -0.43) },
  { role: "spot", at: new Vector3(0, 0.919, -0.4) },
];

const LABELS: Partial<Record<Role, string>> = { eye: "Eye", foot: "Foot", thigh: "Thigh" };

export function frog32Topology(radius = 1): PanelTopology {
  const topo = truncatedIcosahedronFamily(radius, SHORT_EDGE);
  const rotation = tiltFor(topo);
  for (const v of topo.vertices) v.applyMatrix4(rotation);
  const roles = panelRoles(topo);
  topo.panels.forEach((p) => {
    const label = LABELS[roles.get(p.id)!];
    if (label) p.label = label;
  });
  return topo;
}

/**
 * The rotation that puts a pair of neighbouring pentagons at the top front,
 * side by side, with their midpoint tilted TILT forward of straight up.
 */
function tiltFor(topo: PanelTopology): Matrix4 {
  const pentagons = topo.panels.filter((p) => p.id.endsWith("_pentagon")).map((p) => centerOf(topo, p.vertexIndices));
  const p0 = pentagons[0];
  let p1 = pentagons[1];
  for (const p of pentagons.slice(1)) if (p.angleTo(p0) < p1.angleTo(p0)) p1 = p;
  const a = p0.clone().sub(p1).normalize();
  const m = p0.clone().add(p1).normalize();
  const b = new Vector3().crossVectors(a, m);
  const from = new Matrix4().makeBasis(a, m, b);
  const to = new Matrix4().makeBasis(
    new Vector3(1, 0, 0),
    new Vector3(0, Math.cos(TILT), Math.sin(TILT)),
    new Vector3(0, -Math.sin(TILT), Math.cos(TILT)),
  );
  return to.multiply(from.transpose());
}

function centerOf(topo: PanelTopology, loop: number[]): Vector3 {
  const c = new Vector3();
  for (const i of loop) c.add(topo.vertices[i]);
  return c.normalize();
}

/** Each panel's part of the frog, from where its centre points. */
function panelRoles(topo: PanelTopology): Map<string, Role> {
  const roles = new Map<string, Role>();
  const centers = new Map(topo.panels.map((p) => [p.id, centerOf(topo, p.vertexIndices)]));
  const pentagons = topo.panels.filter((p) => p.id.endsWith("_pentagon"));
  for (const { role, at } of PENTAGON_ROLES) {
    const target = at.clone().normalize();
    let best = pentagons[0];
    for (const p of pentagons) if (centers.get(p.id)!.angleTo(target) < centers.get(best.id)!.angleTo(target)) best = p;
    roles.set(best.id, role);
  }
  // Cheeks: the hexagon under each eye, beside the face.
  const hexagons = topo.panels.filter((p) => p.id.endsWith("_hexagon"));
  for (const side of [1, -1]) {
    const target = new Vector3(side * 0.55, 0.1, 0.83).normalize();
    let best = hexagons[0];
    for (const h of hexagons) if (centers.get(h.id)!.angleTo(target) < centers.get(best.id)!.angleTo(target)) best = h;
    roles.set(best.id, "cheek");
  }
  for (const p of topo.panels) {
    if (roles.has(p.id)) continue;
    // The pale belly reaches up the front to just under the face, so its
    // edge reads as a wide smile.
    const c = centers.get(p.id)!;
    roles.set(p.id, c.y < -0.45 || (c.y < -0.2 && c.z > 0.45) ? "belly" : "body");
  }
  return roles;
}

interface Dome {
  center: Vector3;
  /** Gnomonic corners about the centre: edges are straight there. */
  corners: { x: number; y: number }[];
  u: Vector3;
  v: Vector3;
  height: number;
}

/**
 * The frog's shape: every point pushed out to a round, chubby body, and the
 * feature pentagons raised as domes. A dome rises as (1 − t²)^0.6, where t
 * runs from 0 at the pentagon's centre to 1 on its outline (measured along
 * the ray from the centre), so it meets the body in a crease on its seams.
 */
export function frog32Displace(params: Partial<Frog32Params> = {}): (v: Vector3) => void {
  const p = { ...FROG32_DEFAULTS, ...params };
  const topo = frog32Topology(1);
  const roles = panelRoles(topo);
  const heights: Partial<Record<Role, number>> = {
    eye: 0.2 * (p.eyes / 100),
    thigh: 0.14 * (p.legs / 100),
    foot: 0.08 * (p.legs / 100),
    face: 0.03,
  };
  const domes: Dome[] = [];
  for (const panel of topo.panels) {
    const height = heights[roles.get(panel.id)!];
    if (!height) continue;
    const center = centerOf(topo, panel.vertexIndices);
    const helper = Math.abs(center.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    const u = new Vector3().crossVectors(helper, center).normalize();
    const v = new Vector3().crossVectors(center, u);
    const corners = panel.vertexIndices.map((i) => {
      const q = topo.vertices[i].clone().normalize();
      const k = 1 / q.dot(center);
      return { x: q.dot(u) * k, y: q.dot(v) * k };
    });
    domes.push({ center, corners, u, v, height });
  }
  const chub = p.chubby / 100;
  const ax = 1 + 0.1 * chub;
  const az = 1 + 0.03 * chub;
  const ayTop = 0.92;
  const ayBottom = 0.82;
  return (vtx) => {
    const dir = vtx.clone().normalize();
    const ay = dir.y > 0 ? ayTop : ayBottom;
    let r = 1 / Math.sqrt((dir.x / ax) ** 2 + (dir.y / ay) ** 2 + (dir.z / az) ** 2);
    for (const d of domes) {
      const cos = dir.dot(d.center);
      if (cos <= 0) continue;
      const x = dir.dot(d.u) / cos;
      const y = dir.dot(d.v) / cos;
      const t = rayFraction(d.corners, x, y);
      if (t < 1) r += d.height * (1 - t * t) ** 0.6;
    }
    vtx.copy(dir.multiplyScalar(r));
  };
}

/**
 * How far (x, y) lies from the origin toward a convex polygon's edge, along
 * its own ray: 0 at the origin, 1 on the edge, over 1 outside.
 */
function rayFraction(corners: { x: number; y: number }[], x: number, y: number): number {
  const r = Math.hypot(x, y);
  if (r === 0) return 0;
  const dx = x / r;
  const dy = y / r;
  let reach = Infinity;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    // Ray (dx, dy)·s meets segment a + (b − a)·w.
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const s = (a.x * ey - a.y * ex) / den;
    const w = (a.x * dy - a.y * dx) / den;
    if (s > 0 && w >= -1e-9 && w <= 1 + 1e-9) reach = Math.min(reach, s);
  }
  return r / reach;
}

const COLORS: Record<Role, string> = {
  body: "#4a8c1c",
  spot: "#1a5c28",
  eye: "#1c1c1c",
  face: "#f5ddc0",
  cheek: "#e88a9a",
  belly: "#f5ddc0",
  foot: "#4a8c1c",
  thigh: "#4a8c1c",
};

export function frog32Colors(topo: PanelTopology): PanelColors {
  const roles = panelRoles(topo);
  const out: PanelColors = {};
  for (const p of topo.panels) out[p.id] = COLORS[roles.get(p.id)!];
  return out;
}
