import type {
  BrowseResponse,
  HealthResponse,
  IndexSnapshot,
  InspectResponse,
  PreviewResponse,
  StudioConfig,
} from "../types";

async function request<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, init);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((payload as { error?: string }).error || `HTTP ${response.status}`);
  }
  return payload as T;
}

export function getConfig(signal?: AbortSignal) {
  return request<StudioConfig>("/api/config", { signal });
}

export function getHealth(profile: string, signal?: AbortSignal) {
  return request<HealthResponse>(`/api/health?${new URLSearchParams({ profile })}`, { signal });
}

export function browse(profile: string, path: string, showHidden: boolean, signal?: AbortSignal) {
  const query = new URLSearchParams({ profile, path, hidden: showHidden ? "1" : "0" });
  return request<BrowseResponse>(`/api/browse?${query}`, { signal });
}

export function getIndex(profile: string, signal?: AbortSignal) {
  return request<IndexSnapshot>(`/api/index?${new URLSearchParams({ profile })}`, { signal });
}

export async function refreshIndex(profile: string) {
  const result = await request<{ index: IndexSnapshot }>(`/api/index/refresh?${new URLSearchParams({ profile })}`, { method: "POST" });
  return result.index;
}

export function inspect(profile: string, path: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ profile, path });
  return request<InspectResponse>(`/api/inspect?${query}`, { signal });
}

export function preparePreview(profile: string, path: string, signal?: AbortSignal) {
  return request<PreviewResponse>(`/api/preview?${new URLSearchParams({ profile })}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path }),
    signal,
  });
}
