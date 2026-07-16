const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const environment = require("../vscode/environment.cjs");

function requirementNames(filename) {
  return fs.readFileSync(path.join(__dirname, "..", "requirements", filename), "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => line.split(";", 1)[0].trim());
}

test("keeps the installer profiles aligned with the published requirement files", () => {
  assert.deepEqual(requirementNames("recommended.txt"), [...environment.RECOMMENDED_PACKAGES]);
  assert.deepEqual(requirementNames("specialized.txt"), [...environment.SPECIALIZED_PACKAGES]);
});

test("maps data extensions to the smallest adapter set", () => {
  assert.deepEqual(environment.packagesForExtension(".parquet"), ["pyarrow"]);
  assert.deepEqual(environment.packagesForExtension(".MAT"), ["scipy", "h5py"]);
  assert.deepEqual(environment.packagesForExtension(".mp4"), []);
});

test("uses the platform-specific virtual-environment interpreter", () => {
  assert.equal(environment.venvPythonPath("/tmp/env", "linux"), path.join("/tmp/env", "bin", "python"));
  assert.equal(environment.venvPythonPath("C:\\env", "win32"), path.join("C:\\env", "Scripts", "python.exe"));
});

test("enforces Python 3.10 or newer", () => {
  assert.equal(environment.meetsMinimumPython([3, 9, 18]), false);
  assert.equal(environment.meetsMinimumPython([3, 10, 0]), true);
  assert.equal(environment.meetsMinimumPython([3, 13, 2]), true);
});

test("skips tomli when the standard-library tomllib is available", () => {
  assert.deepEqual(environment.importsForPackages(["tomli", "numpy"], [3, 10]), ["tomli", "numpy"]);
  assert.deepEqual(environment.importsForPackages(["tomli", "numpy"], [3, 11]), ["numpy"]);
});

test("builds explicit native package-manager plans", () => {
  assert.deepEqual(
    environment.nativeInstallPlan("ffmpeg", { platform: "darwin", managers: ["brew"] }),
    { executable: "brew", args: ["install", "ffmpeg"], systemLevel: true },
  );
  assert.deepEqual(
    environment.nativeInstallPlan("blender", { platform: "linux", managers: ["apt-get"], isRoot: false }),
    { executable: "sudo", args: ["apt-get", "install", "blender"], systemLevel: true, interactive: true },
  );
  assert.deepEqual(
    environment.nativeInstallPlan("python", { platform: "linux", managers: ["apt-get"], isRoot: true }),
    { executable: "apt-get", args: ["install", "-y", "python3", "python3-venv", "python3-pip"], systemLevel: true },
  );
});
