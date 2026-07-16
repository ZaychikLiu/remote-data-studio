import { AlertTriangle, Database, FolderOpen, RadioTower } from "lucide-react";
import { useMemo, useState } from "react";
import { formatBytes, formatIndexDate } from "../lib/format";
import type { IndexAsset, IndexSnapshot } from "../types";

interface Props {
  index: IndexSnapshot;
  onOpen: (path: string) => void;
}

const availabilityLabels: Record<string, string> = {
  "target-met": "目标已达",
  "partial-target": "目标部分",
  landed: "已落盘",
  substantial: "主要资产",
  snapshot: "快照",
  subset: "子集",
  "core-archives": "核心归档",
  "source-only": "仅源码",
  "metadata-only": "仅元数据",
  "index-sample": "索引样本",
  indexed: "已索引",
  stale: "历史索引",
  unknown: "待确认",
};

function assetColor(asset: IndexAsset) {
  if (/机器人|具身|robot|embodied/i.test(asset.category)) return "green";
  if (/3D|Object|Procedural/i.test(asset.category)) return "magenta";
  if (/游戏|交互|audio|archive/i.test(asset.category)) return "amber";
  if (/Segmentation|分割/i.test(asset.category)) return "red";
  return "blue";
}

export default function IndexOverview({ index, onOpen }: Props) {
  const [group, setGroup] = useState("all");
  const assets = useMemo(
    () => index.assets.filter((asset) => group === "all" || asset.group === group),
    [group, index.assets],
  );
  const ranked = useMemo(
    () => [...assets].filter((asset) => Number.isFinite(asset.bytes)).sort((a, b) => (b.bytes || 0) - (a.bytes || 0)),
    [assets],
  );
  const maxBytes = Math.max(...ranked.map((asset) => asset.bytes || 0), 1);
  const liveCount = index.summary.liveSizedCount || 0;
  const assetCount = index.summary.assetCount || index.assets.length;
  const groups = index.groups?.length
    ? index.groups
    : [...new Set(index.assets.map((asset) => asset.group))].map((id) => ({ id, label: id, path: "" }));

  return (
    <div className="index-overview">
      <div className="index-heading">
        <div>
          <strong>数据源索引</strong>
          <span>{formatIndexDate(index.generatedAt)}</span>
        </div>
        <label className="select-control compact">
          <Database size={15} />
          <select aria-label="索引分组" onChange={(event) => setGroup(event.target.value)} value={group}>
            <option value="all">全部资产</option>
            {groups.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
      </div>

      <div className="metric-band">
        <div><span>可索引资产</span><strong>{assetCount}</strong></div>
        <div><span>已知落盘体量</span><strong>{formatBytes(index.summary.knownBytes)}</strong></div>
        <div><span>实时体量证据</span><strong>{liveCount} / {assetCount}</strong></div>
        <div><span>扫描状态</span><strong className={`scan-state ${index.status}`}><RadioTower size={15} />{index.status}</strong></div>
      </div>

      <section className="capacity-section" aria-labelledby="capacity-title">
        <div className="section-heading">
          <h2 id="capacity-title">资产体量</h2>
          <span>按当前落盘字节排序</span>
        </div>
        <div className="capacity-chart">
          {ranked.slice(0, 14).map((asset) => (
            <button key={asset.id} onClick={() => onOpen(asset.path)} title={asset.path} type="button">
              <span className="capacity-label">{asset.name}</span>
              <span className="capacity-track">
                <span className={`capacity-fill ${assetColor(asset)}`} style={{ width: `${Math.max(((asset.bytes || 0) / maxBytes) * 100, 1.5)}%` }} />
              </span>
              <strong>{formatBytes(asset.bytes)}</strong>
            </button>
          ))}
          {ranked.length === 0 && <div className="empty-index">索引尚未生成</div>}
        </div>
      </section>

      <section className="asset-table-section" aria-labelledby="assets-title">
        <div className="section-heading">
          <h2 id="assets-title">资产明细</h2>
          <span>{assets.length} 项</span>
        </div>
        <div className="asset-table-wrap">
          <table className="asset-table">
            <thead>
              <tr>
                <th>资产</th>
                <th>分类</th>
                <th>当前体量</th>
                <th>完整性口径</th>
                <th>体量证据</th>
                <th>顶层项</th>
              </tr>
            </thead>
            <tbody>
              {assets.map((asset) => (
                <tr key={asset.id}>
                  <td>
                    <button className="asset-link" onClick={() => onOpen(asset.path)} title={asset.path} type="button">
                      <FolderOpen size={15} /><span>{asset.name}</span>
                    </button>
                  </td>
                  <td><span className={`category-marker ${assetColor(asset)}`} />{asset.category}</td>
                  <td>{formatBytes(asset.bytes)}</td>
                  <td><span className={`availability ${asset.availability}`}>{availabilityLabels[asset.availability] || asset.availability}</span></td>
                  <td>
                    <span className={`evidence ${asset.sizeSource.startsWith("live") ? "live" : "stale"}`}>{asset.sizeSource}</span>
                    {asset.scanError && <span title={asset.scanError}><AlertTriangle className="scan-warning" size={14} /></span>}
                  </td>
                  <td>{asset.topLevelItemCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
