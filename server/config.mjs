import { homedir } from "node:os";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(moduleDir, "..");
export const LOCAL_CACHE_ROOT = path.join(PROJECT_ROOT, ".cache", "previews");
export const INDEX_CACHE_ROOT = path.join(PROJECT_ROOT, ".cache", "indexes");

const DEFAULT_SENSITIVE_SEGMENTS = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".config/gcloud",
  ".secrets",
  ".env",
  ".codex-home",
];

function expandHome(value) {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return path.join(homedir(), value.slice(2));
  return value;
}

function normalizeId(value, index) {
  const id = String(value || `source-${index + 1}`).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)) {
    throw new Error(`Invalid profile id: ${id}`);
  }
  return id;
}

function normalizeStringArray(value, fallback = []) {
  if (value == null) return fallback;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error("Connection argument lists must contain strings only");
  }
  return value;
}

function normalizeIndexGroups(groups) {
  const input = Array.isArray(groups) && groups.length
    ? groups
    : [{ id: "root", label: "Top level", path: "." }];
  return input.map((group, index) => ({
    id: normalizeId(group.id || `group-${index + 1}`, index),
    label: String(group.label || group.id || `Group ${index + 1}`),
    path: String(group.path || "."),
  }));
}

function normalizeProfile(profile, index) {
  const type = profile.type || "local";
  if (!["local", "ssh", "rca"].includes(type)) {
    throw new Error(`Unsupported profile type: ${type}`);
  }
  if (!profile.root || typeof profile.root !== "string") {
    throw new Error(`Profile ${profile.id || index + 1} requires an absolute root path`);
  }
  const rootInput = expandHome(profile.root);
  const root = type === "local" ? path.resolve(PROJECT_ROOT, rootInput) : path.posix.normalize(rootInput);
  if (type !== "local" && !root.startsWith("/")) {
    throw new Error(`Remote profile ${profile.id || index + 1} requires an absolute root path`);
  }
  if (type === "ssh" && !profile.host) throw new Error(`SSH profile ${profile.id || index + 1} requires host`);
  if (type === "rca" && !profile.node) throw new Error(`RCA profile ${profile.id || index + 1} requires node`);

  const id = normalizeId(profile.id, index);
  const target = type === "local" ? "This Mac" : type === "ssh" ? profile.host : profile.node;
  return {
    id,
    label: String(profile.label || target),
    type,
    root,
    host: type === "ssh" ? String(profile.host) : undefined,
    node: type === "rca" ? String(profile.node) : undefined,
    python: String(profile.python || "python3"),
    ffmpeg: String(profile.ffmpeg || "ffmpeg"),
    sshArgs: normalizeStringArray(profile.sshArgs, ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"]),
    rcaCommand: String(profile.rcaCommand || "rca"),
    remoteCacheRoot: type === "local"
      ? undefined
      : path.posix.normalize(profile.remoteCacheRoot || `${root}/.remote-data-studio-cache/previews`),
    sensitiveSegments: [...new Set([
      ...DEFAULT_SENSITIVE_SEGMENTS,
      ...normalizeStringArray(profile.sensitiveSegments),
    ])],
    indexGroups: normalizeIndexGroups(profile.indexGroups),
    target,
  };
}

function environmentConfig() {
  const type = process.env.DATA_STUDIO_TYPE || "local";
  const fallbackRoot = type === "local" ? PROJECT_ROOT : "/data";
  return {
    appName: "Remote Data Studio",
    defaultProfile: "default",
    profiles: [{
      id: "default",
      label: process.env.DATA_STUDIO_LABEL || (type === "local" ? "This Mac" : "Remote server"),
      type,
      root: process.env.DATA_STUDIO_ROOT || fallbackRoot,
      host: process.env.DATA_STUDIO_SSH_HOST,
      node: process.env.DATA_STUDIO_RCA_NODE,
      python: process.env.DATA_STUDIO_PYTHON,
      ffmpeg: process.env.DATA_STUDIO_FFMPEG,
    }],
  };
}

export const CONFIG_PATH = path.resolve(
  expandHome(process.env.DATA_STUDIO_CONFIG || path.join(PROJECT_ROOT, "data-studio.config.json")),
);

async function loadRawConfig() {
  try {
    return JSON.parse(await readFile(CONFIG_PATH, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return environmentConfig();
    throw new Error(`Unable to read ${CONFIG_PATH}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const rawConfig = await loadRawConfig();
const profiles = (rawConfig.profiles || []).map(normalizeProfile);
if (!profiles.length) throw new Error("At least one data source profile is required");

const defaultProfile = profiles.some((profile) => profile.id === rawConfig.defaultProfile)
  ? rawConfig.defaultProfile
  : profiles[0].id;

export const studioConfig = {
  appName: String(rawConfig.appName || "Remote Data Studio"),
  defaultProfile,
  profiles,
};

export function getProfile(profileId) {
  const id = profileId || studioConfig.defaultProfile;
  const profile = profiles.find((item) => item.id === id);
  if (!profile) throw new Error(`Unknown data source profile: ${id}`);
  return profile;
}

export function publicConfig() {
  return {
    appName: studioConfig.appName,
    defaultProfile: studioConfig.defaultProfile,
    profiles: profiles.map(({ id, label, type, root, target, indexGroups }) => ({
      id,
      label,
      type,
      root,
      target,
      indexGroups,
    })),
  };
}
