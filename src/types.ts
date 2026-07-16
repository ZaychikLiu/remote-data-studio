export type RemoteEntryKind = "directory" | "file" | "symlink" | "unknown";
export type SourceType = "local" | "ssh" | "rca";

export interface IndexGroup {
  id: string;
  label: string;
  path: string;
  error?: string | null;
}

export interface SourceProfile {
  id: string;
  label: string;
  type: SourceType;
  root: string;
  target: string;
  indexGroups: IndexGroup[];
}

export interface StudioConfig {
  appName: string;
  defaultProfile: string;
  profiles: SourceProfile[];
}

export interface RemoteEntry {
  name: string;
  path: string;
  kind: RemoteEntryKind;
  size: number;
  modifiedAt: number;
  mode?: string;
  error?: string;
}

export interface BrowseResponse {
  path: string;
  entries: RemoteEntry[];
}

export interface HealthResponse {
  profileId?: string;
  node?: string;
  sourceType?: SourceType;
  status: "live" | "partial" | "offline";
  latencyMs?: number;
  error?: string;
}

export interface IndexAsset {
  id: string;
  group: string;
  groupLabel?: string;
  name: string;
  directoryName: string;
  path: string;
  kind: RemoteEntryKind;
  bytes: number | null;
  sizeSource: string;
  modifiedAt: number;
  category: string;
  availability: string;
  targetBytes: number | null;
  previewKinds: string[];
  topLevelTypes: Record<string, number>;
  topLevelItemCount: number;
  scanError?: string | null;
}

export interface IndexSnapshot {
  schemaVersion: number;
  generatedAt?: string;
  profileId?: string;
  sourceType?: SourceType;
  node?: string;
  root?: string;
  status: "live" | "partial" | "stale" | "missing";
  summary: {
    assetCount?: number;
    currentDatasetCount?: number;
    sourceLibraryCount?: number;
    knownBytes?: number;
    liveSizedCount?: number;
    groupCounts?: Record<string, number>;
  };
  groups?: IndexGroup[];
  rootFolders: Array<Pick<RemoteEntry, "name" | "path" | "kind" | "modifiedAt">>;
  assets: IndexAsset[];
}

export interface InspectResponse {
  path: string;
  name: string;
  kind: string;
  columns?: string[];
  records?: unknown[];
  summary?: Record<string, unknown>;
  text?: string;
  json?: unknown;
  related?: RemoteEntry[];
  error?: string;
}

export interface PreviewResponse {
  kind: "image" | "video" | "audio" | "3d";
  url: string;
  generated: boolean;
  cached: boolean;
  source: RemoteEntry;
}

export type WorkspaceView = "browse" | "index";
export type MobilePane = "folders" | "files" | "preview";
