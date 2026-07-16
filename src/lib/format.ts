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

export function extensionOf(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes(".tar.split.")) return "split";
  if (/\.tar\.gz\.\d+$/.test(lower)) return "split";
  if (lower.endsWith(".tar.gz")) return "tar.gz";
  const dot = lower.lastIndexOf(".");
  return dot > 0 ? lower.slice(dot + 1) : "";
}

export function compactValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const encoded = JSON.stringify(value) ?? String(value);
  return encoded.length > 180 ? `${encoded.slice(0, 177)}...` : encoded;
}
