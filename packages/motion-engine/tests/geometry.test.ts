import { describe, expect, it } from "vitest";
import { distance, jointAngle, subtract, dot, norm } from "../src/geometry";

describe("geometry", () => {
  it("computes 0, 90 and 180 degree angles", () => {
    expect(jointAngle({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(0, 5);
    expect(jointAngle({ x: 0, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(90, 5);
    expect(jointAngle({ x: -1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeCloseTo(180, 5);
  });

  it("returns null for degenerate vectors", () => {
    expect(jointAngle({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeNull();
    expect(jointAngle({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0 })).toBeNull();
  });

  it("returns null for NaN and Infinity", () => {
    expect(jointAngle({ x: Number.NaN, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeNull();
    expect(jointAngle({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: Infinity, y: 1 })).toBeNull();
  });

  it("clamps floating point cosine drift beyond +/-1", () => {
    const value = jointAngle(
      { x: 1, y: 0 },
      { x: 0, y: 0 },
      { x: 1 + 1e-12, y: 0 },
    );
    expect(value).not.toBeNull();
    expect(value!).toBeGreaterThanOrEqual(0);
    expect(value!).toBeLessThanOrEqual(180);
  });

  it("preserves pixel-space angles when using source dimensions", () => {
    // In normalized space this looks skewed; after scaling by 640x480 it is 90 degrees.
    const width = 640;
    const height = 480;
    const a = { x: 0.5 * width, y: 0.25 * height };
    const b = { x: 0.5 * width, y: 0.5 * height };
    const c = { x: 0.75 * width, y: 0.5 * height };
    expect(jointAngle(a, b, c)).toBeCloseTo(90, 5);
  });

  it("vector helpers are consistent", () => {
    const u = subtract({ x: 3, y: 2 }, { x: 0, y: 0 });
    expect(dot(u, { x: 1, y: 1 })).toBe(5);
    expect(norm(u)).toBeCloseTo(Math.sqrt(13), 5);
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
  });
});
