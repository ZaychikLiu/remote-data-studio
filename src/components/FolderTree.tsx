import { ChevronDown, Database, Folder, HardDrive } from "lucide-react";
import type { IndexSnapshot, SourceProfile } from "../types";

interface Props {
  index: IndexSnapshot;
  profile: SourceProfile;
  currentPath: string;
  onNavigate: (path: string) => void;
}

function TreeButton({
  active,
  icon,
  label,
  onClick,
  title,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button className={`tree-row ${active ? "active" : ""}`} onClick={onClick} title={title || label} type="button">
      {icon}
      <span>{label}</span>
    </button>
  );
}

export default function FolderTree({ index, profile, currentPath, onNavigate }: Props) {
  const root = index.root || profile.root;
  const rootParts = root.split("/").filter(Boolean);
  const rootLabel = root === "/" ? "/" : rootParts[rootParts.length - 1] || profile.label;
  const groups = index.groups?.length ? index.groups : profile.indexGroups;

  return (
    <div className="folder-tree">
      <div className="rail-heading">
        <span>数据目录</span>
        <small>{index.rootFolders.length || "-"}</small>
      </div>
      <TreeButton
        active={currentPath === root}
        icon={<HardDrive aria-hidden="true" size={16} />}
        label={rootLabel}
        onClick={() => onNavigate(root)}
        title={root}
      />
      <div className="tree-section root-folders">
        {index.rootFolders.map((entry) => (
          <TreeButton
            active={currentPath === entry.path}
            icon={<Folder aria-hidden="true" size={15} />}
            key={entry.path}
            label={entry.name}
            onClick={() => onNavigate(entry.path)}
            title={entry.path}
          />
        ))}
      </div>

      {groups.map((group, groupIndex) => {
        const assets = index.assets.filter((asset) => asset.group === group.id);
        return (
          <details className="tree-group" key={group.id} open={groupIndex === 0}>
            <summary title={group.error || group.path}>
              <ChevronDown size={14} /><span>{group.label}</span><small>{assets.length}</small>
            </summary>
            <div className="tree-section">
              {assets.map((asset) => (
                <TreeButton
                  active={currentPath === asset.path}
                  icon={<Database aria-hidden="true" size={14} />}
                  key={asset.id}
                  label={asset.name}
                  onClick={() => onNavigate(asset.path)}
                  title={asset.path}
                />
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}
