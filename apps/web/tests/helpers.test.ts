import { describe, expect, it } from "vitest";
import { mapCameraError } from "@/features/camera/useCamera";
import { formatTimer, formatStopwatch, formatDuration, localDateKey } from "@/lib/utils";

describe("camera error mapping", () => {
  it("maps permission errors to denied", () => {
    expect(mapCameraError(new DOMException("no", "NotAllowedError"))).toBe("denied");
    expect(mapCameraError(new DOMException("no", "SecurityError"))).toBe("denied");
  });

  it("maps missing and busy device errors", () => {
    expect(mapCameraError(new DOMException("no", "NotFoundError"))).toBe("missing");
    expect(mapCameraError(new DOMException("no", "NotReadableError"))).toBe("in_use");
    expect(mapCameraError(new DOMException("no", "OverconstrainedError"))).toBe("constraints");
  });

  it("maps unknown errors", () => {
    expect(mapCameraError(new Error("boom"))).toBe("unknown");
    expect(mapCameraError(null)).toBe("unknown");
  });
});

describe("formatting helpers", () => {
  it("formats timers and durations", () => {
    expect(formatTimer(0)).toBe("0:00");
    expect(formatTimer(61_000)).toBe("1:01");
    expect(formatTimer(-50)).toBe("0:00");
    expect(formatStopwatch(6350)).toBe("0:06");
    expect(formatStopwatch(61_900)).toBe("1:01");
    expect(formatStopwatch(-5)).toBe("0:00");
    expect(formatDuration(45_000)).toBe("45s");
    expect(formatDuration(125_000)).toBe("2m 05s");
  });

  it("formats workout date using configured IANA timezone", () => {
    expect(localDateKey("2026-01-02T01:00:00Z", "America/Sao_Paulo")).toBe("2026-01-01");
    expect(localDateKey("2026-01-02T12:00:00Z", "America/Sao_Paulo")).toBe("2026-01-02");
  });
});
