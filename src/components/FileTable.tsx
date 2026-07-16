import { EyeOff, LoaderCircle, Search, SlidersHorizontal } from "lucide-react";
import { entryFamily, extensionOf, formatBytes, formatDate } from "../lib/format";
import type { RemoteEntry } from "../types";
import EntryIcon from "./EntryIcon";

interface Props {
  currentPath: string;
  entries: RemoteEntry[];
  error: string | null;
  family: string;
  loading: boolean;
  query: string;
  selectedPath: string;
  showHidden: boolean;
  totalCount: number;
  onFamilyChange: (family: string) => void;
  onNavigate: (path: string) => void;
  onQueryChange: (value: string) => void;
  onSelect: (entry: RemoteEntry) => void;
  onShowHiddenChange: (value: boolean) => void;
}

function typeLabel(entry: RemoteEntry) {
  if (entry.kind === "directory") return "文件夹";
  const ext = extensionOf(entry.name);
  if (entry.name.toLowerCase().includes("tfrecord")) return "TFRecord";
  if (ext) return ext.toUpperCase();
  return entry.kind === "symlink" ? "链接" : "文件";
}

export default function FileTable({
  currentPath,
  entries,
  error,
  family,
  loading,
  query,
  selectedPath,
  showHidden,
  totalCount,
  onFamilyChange,
  onNavigate,
  onQueryChange,
  onSelect,
  onShowHiddenChange,
}: Props) {
  return (
    <div className="file-browser">
      <div className="content-toolbar">
        <div className="content-title">
          <strong>{currentPath.split("/").pop()}</strong>
          <span>{entries.length === totalCount ? `${totalCount} 项` : `${entries.length} / ${totalCount} 项`}</span>
        </div>
        <label className="search-control">
          <Search aria-hidden="true" size={16} />
          <input
            aria-label="筛选当前目录"
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="筛选当前目录"
            value={query}
          />
        </label>
        <label className="select-control">
          <SlidersHorizontal aria-hidden="true" size={15} />
          <select aria-label="文件类型" onChange={(event) => onFamilyChange(event.target.value)} value={family}>
            <option value="all">全部类型</option>
            <option value="directory">文件夹</option>
            <option value="media">媒体</option>
            <option value="data">结构化数据</option>
            <option value="3d">3D / 点云</option>
            <option value="archive">归档</option>
            <option value="other">其他</option>
          </select>
        </label>
        <label className="check-control" title="显示隐藏文件">
          <input checked={showHidden} onChange={(event) => onShowHiddenChange(event.target.checked)} type="checkbox" />
          <EyeOff aria-hidden="true" size={15} />
          <span>隐藏项</span>
        </label>
      </div>

      <div className="file-table-wrap">
        <table className="file-table">
          <thead>
            <tr>
              <th>名称</th>
              <th>类型</th>
              <th className="numeric">大小</th>
              <th>修改时间</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr
                className={selectedPath === entry.path ? "selected" : ""}
                data-family={entryFamily(entry)}
                data-path={entry.path}
                key={entry.path}
                onClick={() => onSelect(entry)}
                onDoubleClick={() => entry.kind === "directory" && onNavigate(entry.path)}
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    if (entry.kind === "directory") onNavigate(entry.path);
                    else onSelect(entry);
                  }
                }}
              >
                <td>
                  <span className="file-name" title={entry.name}>
                    <EntryIcon entry={entry} />
                    <span>{entry.name}</span>
                  </span>
                </td>
                <td>{typeLabel(entry)}</td>
                <td className="numeric">{entry.kind === "directory" ? "-" : formatBytes(entry.size)}</td>
                <td>{formatDate(entry.modifiedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {loading && (
          <div className="table-state"><LoaderCircle className="spinning" size={20} /><span>正在读取目录</span></div>
        )}
        {!loading && error && <div className="table-state error"><span>{error}</span></div>}
        {!loading && !error && entries.length === 0 && <div className="table-state"><span>当前筛选无结果</span></div>}
      </div>
    </div>
  );
}
