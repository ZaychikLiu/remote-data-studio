import type { RemoteEntry } from "../types";
import { entryFamily } from "./format";

function trimTrailingSlash(value: string): string {
  return value === "/" ? value : value.replace(/\/+$/, "");
}

export function normalizeSourcePath(value: string, root: string): string {
  const safeRoot = trimTrailingSlash(root.trim());
  const trimmed = trimTrailingSlash(value.trim());
  const prefix = safeRoot === "/" ? "/" : `${safeRoot}/`;
  if (trimmed === safeRoot || trimmed.startsWith(prefix)) return trimmed;
  return safeRoot;
}

export function parentSourcePath(value: string, root: string): string {
  const safeRoot = trimTrailingSlash(root);
  const safe = normalizeSourcePath(value, safeRoot);
  if (safe === safeRoot) return safeRoot;
  const parent = safe.slice(0, safe.lastIndexOf("/"));
  return parent.length >= safeRoot.length ? parent : safeRoot;
}

export function pathSegments(value: string, root: string): Array<{ name: string; path: string }> {
  const safeRoot = trimTrailingSlash(root);
  const safe = normalizeSourcePath(value, safeRoot);
  const rootParts = safeRoot.split("/").filter(Boolean);
  const rootName = safeRoot === "/" ? "/" : rootParts[rootParts.length - 1] || safeRoot;
  if (safe === safeRoot) return [{ name: rootName, path: safeRoot }];
  const relative = safe.slice(safeRoot === "/" ? 1 : safeRoot.length + 1).split("/");
  return [
    { name: rootName, path: safeRoot },
    ...relative.map((name, index) => ({
      name,
      path: safeRoot === "/"
        ? `/${relative.slice(0, index + 1).join("/")}`
        : `${safeRoot}/${relative.slice(0, index + 1).join("/")}`,
    })),
  ];
}

export function matchesEntry(entry: RemoteEntry, query: string, family: string): boolean {
  const queryMatch = !query || entry.name.toLocaleLowerCase("zh-CN").includes(query.toLocaleLowerCase("zh-CN"));
  const familyMatch = family === "all" || entryFamily(entry) === family;
  return queryMatch && familyMatch;
}

export function canPrepareBinaryPreview(name: string): boolean {
  const family = entryFamily({ name, kind: "file" });
  return family === "media" || family === "3d";
}
