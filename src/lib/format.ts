import type { RemoteEntry } from "../types";

const units = ["B", "KB", "MB", "GB", "TB", "PB"];

export function formatBytes(bytes: number | null | undefined): string {
  if (!Number.isFinite(bytes)) return "待扫描";
  let value = Number(bytes);
  let index = 0;
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000;
    index += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[index]}`;
}

export function formatDate(seconds: number | null | undefined): string {
  if (!Number.isFinite(seconds) || seconds === 0) return "-";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(Number(seconds) * 1000));
}

export function formatIndexDate(value?: string): string {
  if (!value) return "尚未生成";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

export function extensionOf(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes(".tar.split.")) return "split";
  if (/\.tar\.gz\.\d+$/.test(lower)) return "split";
  if (lower.endsWith(".tar.gz")) return "tar.gz";
  const dot = lower.lastIndexOf(".");
  return dot > 0 ? lower.slice(dot + 1) : "";
}

export function entryFamily(entry: Pick<RemoteEntry, "kind" | "name">): string {
  if (entry.kind === "directory") return "directory";
  const ext = extensionOf(entry.name);
  if (["mp4", "mov", "m4v", "webm", "mkv", "avi", "png", "jpg", "jpeg", "webp", "gif", "wav", "mp3", "m4a", "flac"].includes(ext)) return "media";
  if (["csv", "tsv", "json", "jsonl", "parquet", "pq", "npy", "npz", "tfrecord"].includes(ext) || entry.name.toLowerCase().includes(".tfrecord")) return "data";
  if (["glb", "gltf", "obj", "ply", "stl", "pcd"].includes(ext)) return "3d";
  if (["zip", "tar", "tar.gz", "tgz", "split"].includes(ext)) return "archive";
  return "other";
}

export function compactValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const encoded = JSON.stringify(value);
  return encoded.length > 180 ? `${encoded.slice(0, 177)}...` : encoded;
}
