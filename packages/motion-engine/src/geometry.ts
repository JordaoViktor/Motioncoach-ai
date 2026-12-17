export interface Vec2 {
  x: number;
  y: number;
}

export function subtract(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function scale(v: Vec2, factor: number): Vec2 {
  return { x: v.x * factor, y: v.y * factor };
}

export function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

export function norm(v: Vec2): number {
  return Math.hypot(v.x, v.y);
}

/**
 * Angle at B formed by vectors A-B and C-B, in degrees [0, 180].
 * Returns null for non-finite inputs or degenerate vectors.
 */
export function jointAngle(a: Vec2, b: Vec2, c: Vec2): number | null {
  if (
    !Number.isFinite(a.x) ||
    !Number.isFinite(a.y) ||
    !Number.isFinite(b.x) ||
    !Number.isFinite(b.y) ||
    !Number.isFinite(c.x) ||
    !Number.isFinite(c.y)
  ) {
    return null;
  }
  const u = subtract(a, b);
  const v = subtract(c, b);
  const denom = norm(u) * norm(v);
  if (!Number.isFinite(denom) || denom < 1e-8) return null;
  const cos = Math.max(-1, Math.min(1, dot(u, v) / denom));
  return (Math.acos(cos) * 180) / Math.PI;
}

export function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
