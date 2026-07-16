import { describe, expect, it } from "vitest";
import {
  canPrepareBinaryPreview,
  matchesEntry,
  normalizeSourcePath,
  parentSourcePath,
  pathSegments,
} from "./view-state";

const ROOT = "/srv/datasets";

describe("remote view state", () => {
  it("keeps navigation inside the configured root", () => {
    expect(normalizeSourcePath(`${ROOT}/videos/`, ROOT)).toBe(`${ROOT}/videos`);
    expect(normalizeSourcePath("/etc/passwd", ROOT)).toBe(ROOT);
    expect(parentSourcePath(`${ROOT}/videos/demo`, ROOT)).toBe(`${ROOT}/videos`);
    expect(parentSourcePath(ROOT, ROOT)).toBe(ROOT);
  });

  it("creates clickable path segments", () => {
    expect(pathSegments(`${ROOT}/videos/demo`, ROOT)).toEqual([
      { name: "datasets", path: ROOT },
      { name: "videos", path: `${ROOT}/videos` },
      { name: "demo", path: `${ROOT}/videos/demo` },
    ]);
  });

  it("filters entries by name and visualization family", () => {
    const video = { name: "episode_001.mp4", path: "/tmp/episode_001.mp4", kind: "file" as const, size: 12, modifiedAt: 0 };
    expect(matchesEntry(video, "episode", "media")).toBe(true);
    expect(matchesEntry(video, "other", "media")).toBe(false);
    expect(matchesEntry(video, "episode", "data")).toBe(false);
  });

  it("recognizes binary preview formats", () => {
    expect(canPrepareBinaryPreview("sample.glb")).toBe(true);
    expect(canPrepareBinaryPreview("sample.mp4")).toBe(true);
    expect(canPrepareBinaryPreview("sample.parquet")).toBe(false);
  });
});
