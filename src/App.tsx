import { useCallback, useEffect, useMemo, useState } from "react";
import { browse, getConfig, getHealth, getIndex, refreshIndex } from "./lib/api";
import { matchesEntry, normalizeSourcePath } from "./lib/view-state";
import type {
  HealthResponse,
  IndexSnapshot,
  MobilePane,
  RemoteEntry,
  SourceProfile,
  StudioConfig,
  WorkspaceView,
} from "./types";
import FileTable from "./components/FileTable";
import FolderTree from "./components/FolderTree";
import IndexOverview from "./components/IndexOverview";
import PreviewPanel from "./components/PreviewPanel";
import StatusBar from "./components/StatusBar";
import TopBar from "./components/TopBar";

function initialQuery() {
  const query = new URLSearchParams(window.location.search);
  return {
    profileId: query.get("profile") || "",
    path: query.get("path") || "",
    selectedPath: query.get("selected") || "",
    view: query.get("view") === "index" ? "index" as const : "browse" as const,
  };
}

function emptyIndex(profile?: SourceProfile): IndexSnapshot {
  return {
    schemaVersion: 2,
    profileId: profile?.id,
    sourceType: profile?.type,
    node: profile?.target,
    root: profile?.root,
    status: "missing",
    summary: {},
    groups: profile?.indexGroups || [],
    rootFolders: [],
    assets: [],
  };
}

export default function App() {
  const initial = useMemo(initialQuery, []);
  const [config, setConfig] = useState<StudioConfig | null>(null);
  const [profileId, setProfileId] = useState(initial.profileId);
  const [currentPath, setCurrentPath] = useState(initial.path);
  const [selectedPath, setSelectedPath] = useState(initial.selectedPath);
  const [view, setView] = useState<WorkspaceView>(initial.view);
  const [mobilePane, setMobilePane] = useState<MobilePane>("files");
  const [entries, setEntries] = useState<RemoteEntry[]>([]);
  const [health, setHealth] = useState<HealthResponse>({ status: "offline" });
  const [index, setIndex] = useState<IndexSnapshot>(() => emptyIndex());
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState("all");
  const [showHidden, setShowHidden] = useState(() => localStorage.getItem("rds-show-hidden") === "1");
  const [loadingFolder, setLoadingFolder] = useState(false);
  const [refreshingIndex, setRefreshingIndex] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeProfile = useMemo(
    () => config?.profiles.find((profile) => profile.id === profileId) || null,
    [config, profileId],
  );
  const selected = useMemo(
    () => entries.find((entry) => entry.path === selectedPath) || null,
    [entries, selectedPath],
  );
  const visibleEntries = useMemo(
    () => entries.filter((entry) => matchesEntry(entry, query, family)),
    [entries, family, query],
  );

  useEffect(() => {
    const controller = new AbortController();
    getConfig(controller.signal)
      .then((nextConfig) => {
        setConfig(nextConfig);
        const remembered = localStorage.getItem("rds-profile") || "";
        const chosen = nextConfig.profiles.find((profile) => profile.id === initial.profileId)
          || nextConfig.profiles.find((profile) => profile.id === remembered)
          || nextConfig.profiles.find((profile) => profile.id === nextConfig.defaultProfile)
          || nextConfig.profiles[0];
        setProfileId(chosen.id);
        const requestedPath = initial.profileId === chosen.id ? initial.path : "";
        const nextPath = normalizeSourcePath(requestedPath || chosen.root, chosen.root);
        setCurrentPath(nextPath);
        setSelectedPath(
          initial.profileId === chosen.id && initial.selectedPath.startsWith(nextPath)
            ? initial.selectedPath
            : "",
        );
        setIndex(emptyIndex(chosen));
      })
      .catch((requestError) => {
        if (!controller.signal.aborted) setError(requestError instanceof Error ? requestError.message : String(requestError));
      });
    return () => controller.abort();
  }, [initial]);

  const loadHealth = useCallback(async (signal?: AbortSignal) => {
    if (!profileId) return;
    try {
      setHealth(await getHealth(profileId, signal));
    } catch (requestError) {
      if (!signal?.aborted) setHealth({ status: "offline", error: String(requestError) });
    }
  }, [profileId]);

  useEffect(() => {
    if (!activeProfile) return undefined;
    const controller = new AbortController();
    loadHealth(controller.signal);
    const timer = window.setInterval(() => loadHealth(), 15_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [activeProfile, loadHealth]);

  useEffect(() => {
    if (!activeProfile) return undefined;
    const controller = new AbortController();
    getIndex(activeProfile.id, controller.signal).then(setIndex).catch(() => undefined);
    return () => controller.abort();
  }, [activeProfile]);

  useEffect(() => {
    if (!activeProfile || !currentPath || view !== "browse") return undefined;
    const controller = new AbortController();
    setLoadingFolder(true);
    setError(null);
    browse(activeProfile.id, currentPath, showHidden, controller.signal)
      .then((result) => {
        setEntries(result.entries);
        if (selectedPath && !result.entries.some((entry) => entry.path === selectedPath)) {
          setSelectedPath("");
        }
      })
      .catch((requestError) => {
        if (!controller.signal.aborted) {
          setEntries([]);
          setError(requestError instanceof Error ? requestError.message : String(requestError));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingFolder(false);
      });
    return () => controller.abort();
  }, [activeProfile, currentPath, selectedPath, showHidden, view]);

  useEffect(() => {
    localStorage.setItem("rds-show-hidden", showHidden ? "1" : "0");
  }, [showHidden]);

  useEffect(() => {
    if (!activeProfile || !currentPath) return;
    const params = new URLSearchParams({ profile: activeProfile.id, path: currentPath });
    if (selectedPath) params.set("selected", selectedPath);
    if (view === "index") params.set("view", "index");
    window.history.replaceState(null, "", `?${params}`);
  }, [activeProfile, currentPath, selectedPath, view]);

  function navigate(nextPath: string) {
    if (!activeProfile) return;
    setCurrentPath(normalizeSourcePath(nextPath, activeProfile.root));
    setSelectedPath("");
    setView("browse");
    setMobilePane("files");
  }

  function selectEntry(entry: RemoteEntry) {
    setSelectedPath(entry.path);
    if (window.matchMedia("(max-width: 820px)").matches) setMobilePane("preview");
  }

  async function handleRefreshIndex() {
    if (!activeProfile) return;
    setRefreshingIndex(true);
    setError(null);
    try {
      setIndex(await refreshIndex(activeProfile.id));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : String(requestError));
    } finally {
      setRefreshingIndex(false);
    }
  }

  function changeProfile(nextId: string) {
    const profile = config?.profiles.find((item) => item.id === nextId);
    if (!profile) return;
    localStorage.setItem("rds-profile", nextId);
    setProfileId(nextId);
    setCurrentPath(profile.root);
    setSelectedPath("");
    setEntries([]);
    setIndex(emptyIndex(profile));
    setHealth({ status: "offline", node: profile.target, sourceType: profile.type });
    setView("browse");
    setMobilePane("files");
    setError(null);
  }

  function changeView(next: WorkspaceView) {
    setView(next);
    setMobilePane("files");
  }

  if (!config || !activeProfile) {
    return <div className="app-boot-state">{error || "正在载入数据源配置"}</div>;
  }

  return (
    <div className="app-shell">
      <TopBar
        activeProfile={activeProfile}
        appName={config.appName}
        currentPath={currentPath}
        health={health}
        index={index}
        profiles={config.profiles}
        refreshingIndex={refreshingIndex}
        view={view}
        onNavigate={navigate}
        onProfileChange={changeProfile}
        onRefreshIndex={handleRefreshIndex}
        onViewChange={changeView}
      />

      <nav className="mobile-pane-tabs" aria-label="工作区面板">
        {(["folders", "files", "preview"] as MobilePane[]).map((pane) => (
          <button
            className={mobilePane === pane ? "active" : ""}
            key={pane}
            onClick={() => setMobilePane(pane)}
            type="button"
          >
            {pane === "folders" ? "目录" : pane === "files" ? (view === "index" ? "索引" : "文件") : "预览"}
          </button>
        ))}
      </nav>

      <main className="workspace-grid">
        <aside className={`folder-rail mobile-${mobilePane === "folders" ? "active" : "hidden"}`}>
          <FolderTree index={index} profile={activeProfile} currentPath={currentPath} onNavigate={navigate} />
        </aside>

        <section className={`content-pane mobile-${mobilePane === "files" ? "active" : "hidden"}`}>
          {view === "browse" ? (
            <FileTable
              currentPath={currentPath}
              entries={visibleEntries}
              error={error}
              family={family}
              loading={loadingFolder}
              query={query}
              selectedPath={selectedPath}
              showHidden={showHidden}
              totalCount={entries.length}
              onFamilyChange={setFamily}
              onNavigate={navigate}
              onQueryChange={setQuery}
              onSelect={selectEntry}
              onShowHiddenChange={setShowHidden}
            />
          ) : (
            <IndexOverview index={index} key={activeProfile.id} onOpen={navigate} />
          )}
        </section>

        <aside className={`preview-rail mobile-${mobilePane === "preview" ? "active" : "hidden"}`}>
          <PreviewPanel
            entry={selected}
            profileId={activeProfile.id}
            onOpenFolder={navigate}
            onSelectRelated={(relatedPath) => {
              if (entries.some((entry) => entry.path === relatedPath)) setSelectedPath(relatedPath);
            }}
          />
        </aside>
      </main>

      <StatusBar
        currentPath={currentPath}
        health={health}
        index={index}
        profile={activeProfile}
        selected={selected}
        visibleCount={visibleEntries.length}
      />
    </div>
  );
}
