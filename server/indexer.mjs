import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { INDEX_CACHE_ROOT } from "./config.mjs";
import { duSource, listDirectory, resolveProfilePath } from "./remote.mjs";

function indexPathFor(profile) {
  return path.join(INDEX_CACHE_ROOT, `${profile.id}.json`);
}

function inferCategory(name, topLevelTypes = {}) {
  const value = name.toLowerCase();
  const extensions = Object.keys(topLevelTypes);
  if (/robot|droid|lerobot|embod/.test(value)) return "Robotics / embodied";
  if (/point|mesh|objaverse|modelnet|3d|geometry/.test(value) || extensions.some((ext) => [".glb", ".gltf", ".obj", ".ply", ".pcd", ".stl"].includes(ext))) return "3D / geometry";
  if (/video|movie|clip|frame/.test(value) || extensions.some((ext) => [".mp4", ".mov", ".webm", ".mkv"].includes(ext))) return "Video / media";
  if (/audio|speech|sound/.test(value) || extensions.some((ext) => [".wav", ".mp3", ".flac", ".m4a"].includes(ext))) return "Audio";
  if (extensions.some((ext) => [".csv", ".tsv", ".json", ".jsonl", ".parquet", ".pq"].includes(ext))) return "Structured data";
  if (extensions.some((ext) => [".zip", ".tar", ".gz", ".tgz"].includes(ext))) return "Archives";
  return "General files";
}

function previewKinds(name, topLevelTypes = {}) {
  const extensions = new Set(Object.keys(topLevelTypes));
  const kinds = new Set(["file-browser"]);
  if ([...extensions].some((ext) => [".mp4", ".mov", ".webm", ".mkv", ".png", ".jpg", ".jpeg", ".webp", ".wav", ".mp3", ".m4a"].includes(ext))) kinds.add("media");
  if ([...extensions].some((ext) => [".csv", ".tsv", ".json", ".jsonl", ".parquet", ".pq"].includes(ext))) kinds.add("table");
  if ([...extensions].some((ext) => [".glb", ".gltf", ".obj", ".ply", ".stl", ".pcd"].includes(ext))) kinds.add("3d");
  if ([...extensions].some((ext) => [".zip", ".tar", ".gz", ".tgz"].includes(ext))) kinds.add("archive");
  if (/minerl/i.test(name)) kinds.add("timeline");
  return [...kinds];
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function readIndex(profile) {
  try {
    return JSON.parse(await readFile(indexPathFor(profile), "utf8"));
  } catch {
    // A missing index is a valid first-run state.
  }
  return {
    schemaVersion: 2,
    profileId: profile.id,
    sourceType: profile.type,
    node: profile.target,
    root: profile.root,
    status: "missing",
    summary: {},
    groups: profile.indexGroups,
    rootFolders: [],
    assets: [],
  };
}

async function inspectAsset(profile, entry, group, previousByPath) {
  const previous = previousByPath.get(entry.path);
  let bytes = null;
  let sizeSource = "unknown";
  let scanError = null;
  try {
    bytes = entry.kind === "directory" ? await duSource(profile, entry.path) : entry.size;
    sizeSource = entry.kind === "directory" ? "live-scan" : "live-stat";
  } catch (error) {
    bytes = previous?.bytes ?? null;
    sizeSource = previous?.bytes != null ? "previous-index" : "unknown";
    scanError = error instanceof Error ? error.message : String(error);
  }
  const listing = entry.kind === "directory"
    ? await listDirectory(profile, entry.path).catch(() => ({ entries: [] }))
    : { entries: [] };
  const topLevelTypes = {};
  if (entry.kind !== "directory") {
    const ownExtension = path.posix.extname(entry.name).toLowerCase() || "other";
    topLevelTypes[ownExtension] = 1;
  }
  for (const child of listing.entries) {
    const ext = child.kind === "directory" ? "folder" : path.posix.extname(child.name).toLowerCase() || "other";
    topLevelTypes[ext] = (topLevelTypes[ext] || 0) + 1;
  }
  return {
    id: `${group.id}:${entry.name}`,
    group: group.id,
    groupLabel: group.label,
    name: entry.name,
    directoryName: entry.name,
    path: entry.path,
    kind: entry.kind,
    bytes,
    sizeSource,
    modifiedAt: entry.modifiedAt,
    category: inferCategory(entry.name, topLevelTypes),
    availability: sizeSource.startsWith("live") ? "indexed" : bytes != null ? "stale" : "unknown",
    targetBytes: null,
    previewKinds: previewKinds(entry.name, topLevelTypes),
    topLevelTypes,
    topLevelItemCount: listing.entries.length,
    scanError,
  };
}

export async function buildIndex(profile) {
  const generatedAt = new Date().toISOString();
  const previous = await readIndex(profile);
  const rootListing = await listDirectory(profile, profile.root);
  const groupResults = await Promise.all(profile.indexGroups.map(async (group) => {
    const groupPath = resolveProfilePath(profile, group.path);
    try {
      const listing = await listDirectory(profile, groupPath);
      return { ...group, path: groupPath, entries: listing.entries, error: null };
    } catch (error) {
      return { ...group, path: groupPath, entries: [], error: error instanceof Error ? error.message : String(error) };
    }
  }));
  const previousByPath = new Map((previous.assets || []).map((asset) => [asset.path, asset]));
  const candidates = groupResults.flatMap((group) => group.entries.map((entry) => ({ entry, group })));
  const assets = await mapLimit(candidates, 3, ({ entry, group }) => inspectAsset(profile, entry, group, previousByPath));
  const knownBytes = assets.reduce((sum, asset) => sum + (Number.isFinite(asset.bytes) ? asset.bytes : 0), 0);
  const liveSizedCount = assets.filter((asset) => asset.sizeSource.startsWith("live")).length;
  const groupCounts = Object.fromEntries(groupResults.map((group) => [group.id, group.entries.length]));
  return {
    schemaVersion: 2,
    generatedAt,
    profileId: profile.id,
    sourceType: profile.type,
    node: profile.target,
    root: profile.root,
    status: liveSizedCount === assets.length ? "live" : liveSizedCount > 0 ? "partial" : "stale",
    summary: {
      assetCount: assets.length,
      knownBytes,
      liveSizedCount,
      groupCounts,
    },
    groups: groupResults.map(({ id, label, path: groupPath, error }) => ({ id, label, path: groupPath, error })),
    rootFolders: rootListing.entries.map((entry) => ({
      name: entry.name,
      path: entry.path,
      kind: entry.kind,
      modifiedAt: entry.modifiedAt,
    })),
    assets,
  };
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "unknown";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = bytes;
  let index = 0;
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000;
    index += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[index]}`;
}

export function renderIndexMarkdown(index) {
  const rows = [...index.assets]
    .sort((a, b) => (b.bytes || 0) - (a.bytes || 0))
    .map((asset, i) => `| ${i + 1} | ${asset.name} | ${asset.groupLabel || asset.group} | ${formatBytes(asset.bytes)} | ${asset.availability} | ${asset.sizeSource} | \`${asset.path}\` | ${asset.previewKinds.join(" / ")} |`)
    .join("\n");
  return `# Remote Data Studio index\n\nGenerated: ${index.generatedAt}\n\nSource: \`${index.node}\`  \nType: \`${index.sourceType}\`  \nRoot: \`${index.root}\`  \nScan status: **${index.status}** (${index.summary.liveSizedCount}/${index.summary.assetCount} live sizes)\n\n> Directory presence is not treated as proof of dataset completeness. Size evidence remains explicit.\n\n## Summary\n\n- Indexed assets: **${index.summary.assetCount}**\n- Known size: **${formatBytes(index.summary.knownBytes)}**\n\n## Assets\n\n| # | Asset | Group | Size | Status | Evidence | Path | Preview routes |\n| ---: | --- | --- | ---: | --- | --- | --- | --- |\n${rows}\n\n## Preview support\n\n| Data shape | Behavior |\n| --- | --- |\n| Images / video / audio | Small files are cached on demand; large media receives a short FFmpeg preview |\n| CSV / JSON / JSONL / Parquet | Schema, sample rows, numeric series, and lightweight charts |\n| GLB / GLTF / OBJ / PLY / STL / PCD | Interactive Three.js preview |\n| ZIP / TAR / split archives | Read-only member or segment inspection |\n| NPY / NPZ | Shape, dtype, and sampled numeric statistics |\n| TFRecord | Shard metadata; schema-specific episode decoding needs an adapter |\n`;
}

export async function writeIndexArtifacts(profile, index, { markdownPath } = {}) {
  await mkdir(INDEX_CACHE_ROOT, { recursive: true });
  const indexPath = indexPathFor(profile);
  const tempPath = `${indexPath}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(index, null, 2)}\n`, "utf8");
  await rename(tempPath, indexPath);
  const targetMarkdown = markdownPath || path.join(INDEX_CACHE_ROOT, `${profile.id}.md`);
  await writeFile(targetMarkdown, renderIndexMarkdown(index), "utf8");
  return { indexPath, markdownPath: targetMarkdown };
}
