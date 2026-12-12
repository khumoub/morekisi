import { describe, expect, it } from "vitest";
import { installMode } from "@/components/install-app";

describe("installMode", () => {
  it("hides once opened from the home screen", () => {
    expect(installMode("Mozilla/5.0 (Linux; Android 14) Chrome/120", 5, true)).toBe("hidden");
  });
  it("gives iPhone and iPad instructions", () => {
    expect(installMode("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari", 5, false)).toBe("ios");
    expect(installMode("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari", 5, false)).toBe("ios"); // iPadOS
  });
  it("gives Android menu instructions", () => {
    expect(installMode("Mozilla/5.0 (Linux; Android 13; SM-A145F) Chrome/120 Mobile", 5, false)).toBe("android");
  });
  it("treats a computer as desktop", () => {
    expect(installMode("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120", 0, false)).toBe("desktop");
    expect(installMode("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120", 0, false)).toBe("desktop");
  });
});
