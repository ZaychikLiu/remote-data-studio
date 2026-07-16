const path = require("node:path");

const MINIMUM_PYTHON = Object.freeze([3, 10]);

const RECOMMENDED_PACKAGES = Object.freeze([
  "numpy",
  "pyarrow",
  "h5py",
  "openpyxl",
  "Pillow",
  "imageio",
  "scipy",
  "PyYAML",
  "ijson",
  "tomli",
]);

const SPECIALIZED_PACKAGES = Object.freeze([
  "laspy[lazrs]",
  "lmdb",
  "mcap",
  "zstandard",
  "py7zr",
  "rarfile",
  "ezc3d",
]);

const PACKAGE_IMPORTS = Object.freeze({
  numpy: "numpy",
  pyarrow: "pyarrow",
  h5py: "h5py",
  openpyxl: "openpyxl",
  Pillow: "PIL",
  imageio: "imageio",
  scipy: "scipy",
  PyYAML: "yaml",
  ijson: "ijson",
  tomli: "tomli",
  "laspy[lazrs]": "laspy",
  lmdb: "lmdb",
  mcap: "mcap",
  zstandard: "zstandard",
  py7zr: "py7zr",
  rarfile: "rarfile",
  ezc3d: "ezc3d",
});

const EXTENSION_PACKAGES = Object.freeze({
  ".json": ["ijson"],
  ".geojson": ["ijson"],
  ".yaml": ["PyYAML"],
  ".yml": ["PyYAML"],
  ".toml": ["tomli"],
  ".parquet": ["pyarrow"],
  ".pq": ["pyarrow"],
  ".arrow": ["pyarrow"],
  ".feather": ["pyarrow"],
  ".xlsx": ["openpyxl"],
  ".xlsm": ["openpyxl"],
  ".npy": ["numpy"],
  ".npz": ["numpy"],
  ".mat": ["scipy", "h5py"],
  ".h5": ["h5py"],
  ".hdf5": ["h5py"],
  ".png": ["Pillow"],
  ".jpg": ["Pillow"],
  ".jpeg": ["Pillow"],
  ".gif": ["Pillow"],
  ".webp": ["Pillow"],
  ".bmp": ["Pillow"],
  ".tif": ["Pillow"],
  ".tiff": ["Pillow"],
  ".avif": ["Pillow"],
  ".heic": ["Pillow"],
  ".heif": ["Pillow"],
  ".exr": ["imageio", "numpy"],
  ".hdr": ["imageio", "numpy"],
  ".flo": ["numpy"],
  ".pfm": ["numpy"],
  ".las": ["laspy[lazrs]"],
  ".laz": ["laspy[lazrs]"],
  ".c3d": ["ezc3d"],
  ".lmdb": ["lmdb"],
  ".mdb": ["lmdb"],
  ".mcap": ["mcap"],
  ".tar.zst": ["zstandard"],
  ".7z": ["py7zr"],
  ".rar": ["rarfile"],
});

const NATIVE_DOWNLOAD_PAGES = Object.freeze({
  python: "https://www.python.org/downloads/",
  ffmpeg: "https://ffmpeg.org/download.html",
  blender: "https://www.blender.org/download/",
});

function unique(values) {
  return [...new Set(values)];
}

function packagesForExtension(extension) {
  return [...(EXTENSION_PACKAGES[String(extension || "").toLowerCase()] || [])];
}

function packageImport(packageName) {
  return PACKAGE_IMPORTS[packageName];
}

function importsForPackages(packages, pythonVersion) {
  const skipTomli = pythonVersion && (pythonVersion[0] > 3 || (pythonVersion[0] === 3 && pythonVersion[1] >= 11));
  return unique(packages
    .filter((packageName) => !(packageName === "tomli" && skipTomli))
    .map(packageImport)
    .filter(Boolean));
}

function venvPythonPath(environmentDirectory, platform = process.platform) {
  return platform === "win32"
    ? path.join(environmentDirectory, "Scripts", "python.exe")
    : path.join(environmentDirectory, "bin", "python");
}

function meetsMinimumPython(version) {
  if (!Array.isArray(version) || version.length < 2) return false;
  return version[0] > MINIMUM_PYTHON[0]
    || (version[0] === MINIMUM_PYTHON[0] && version[1] >= MINIMUM_PYTHON[1]);
}

function nativeInstallPlan(tool, { platform = process.platform, managers = [], isRoot = false } = {}) {
  if (platform === "darwin" && managers.includes("brew")) {
    return {
      executable: "brew",
      args: tool === "blender" ? ["install", "--cask", "blender"] : ["install", tool === "python" ? "python" : "ffmpeg"],
      systemLevel: true,
    };
  }
  if (platform !== "linux") return undefined;
  const packageNames = tool === "python"
    ? {
        "apt-get": ["python3", "python3-venv", "python3-pip"],
        dnf: ["python3", "python3-pip"],
        pacman: ["python", "python-pip"],
      }
    : { "apt-get": [tool], dnf: [tool], pacman: [tool] };
  if (managers.includes("apt-get")) {
    return isRoot
      ? { executable: "apt-get", args: ["install", "-y", ...packageNames["apt-get"]], systemLevel: true }
      : { executable: "sudo", args: ["apt-get", "install", ...packageNames["apt-get"]], systemLevel: true, interactive: true };
  }
  if (managers.includes("dnf")) {
    return isRoot
      ? { executable: "dnf", args: ["install", "-y", ...packageNames.dnf], systemLevel: true }
      : { executable: "sudo", args: ["dnf", "install", "-y", ...packageNames.dnf], systemLevel: true, interactive: true };
  }
  if (managers.includes("pacman")) {
    const args = ["pacman", "-S", "--needed", "--noconfirm", ...packageNames.pacman];
    return isRoot
      ? { executable: args[0], args: args.slice(1), systemLevel: true }
      : { executable: "sudo", args, systemLevel: true, interactive: true };
  }
  return undefined;
}

module.exports = {
  MINIMUM_PYTHON,
  NATIVE_DOWNLOAD_PAGES,
  PACKAGE_IMPORTS,
  RECOMMENDED_PACKAGES,
  SPECIALIZED_PACKAGES,
  importsForPackages,
  meetsMinimumPython,
  nativeInstallPlan,
  packageImport,
  packagesForExtension,
  venvPythonPath,
};
