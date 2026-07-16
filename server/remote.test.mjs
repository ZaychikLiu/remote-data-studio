import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listDirectory, previewKindForPath, validateSourcePath } from "./remote.mjs";

const temporaryRoots = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((item) => rm(item, { recursive: true, force: true })));
});

const profile = {
  id: "test",
  type: "local",
  root: "/tmp/data-studio-root",
  python: "python3",
  sensitiveSegments: [".ssh", ".secrets"],
};

describe("source boundary", () => {
  it("accepts the configured data root", () => {
    expect(validateSourcePath(profile, `${profile.root}/datasets`)).toBe(`${profile.root}/datasets`);
  });

  it("rejects traversal and sensitive directories", () => {
    expect(() => validateSourcePath(profile, `${profile.root}/../other`)).toThrow(/configured root/);
    expect(() => validateSourcePath(profile, `${profile.root}/.ssh`)).toThrow(/security policy/);
  });

  it("routes common preview formats", () => {
    expect(previewKindForPath("/tmp/frame.png")).toBe("image");
    expect(previewKindForPath("/tmp/episode.mp4")).toBe("video");
    expect(previewKindForPath("/tmp/model.glb")).toBe("3d");
    expect(previewKindForPath("/tmp/data.parquet")).toBe("unsupported");
  });

  it("rejects a directory symlink that resolves outside the configured root", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "remote-data-studio-test-"));
    temporaryRoots.push(base);
    const root = path.join(base, "root");
    const outside = path.join(base, "outside");
    await mkdir(root);
    await mkdir(outside);
    await symlink(outside, path.join(root, "escape"));
    const localProfile = { ...profile, root };
    await expect(listDirectory(localProfile, path.join(root, "escape"))).rejects.toThrow(/escapes configured root/);
  });
});
