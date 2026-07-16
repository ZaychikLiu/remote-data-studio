import {
  Archive,
  Box,
  File,
  FileJson,
  FileSpreadsheet,
  Film,
  Folder,
  Image,
  Music,
} from "lucide-react";
import { extensionOf } from "../lib/format";
import type { RemoteEntry } from "../types";

interface Props {
  entry: Pick<RemoteEntry, "name" | "kind">;
  size?: number;
}

export default function EntryIcon({ entry, size = 17 }: Props) {
  if (entry.kind === "directory") return <Folder aria-hidden="true" className="entry-icon folder" size={size} />;
  const ext = extensionOf(entry.name);
  if (["mp4", "mov", "m4v", "webm", "mkv", "avi"].includes(ext)) return <Film aria-hidden="true" className="entry-icon video" size={size} />;
  if (["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"].includes(ext)) return <Image aria-hidden="true" className="entry-icon image" size={size} />;
  if (["mp3", "wav", "flac", "m4a", "ogg"].includes(ext)) return <Music aria-hidden="true" className="entry-icon audio" size={size} />;
  if (["csv", "tsv", "parquet", "pq", "npy", "npz"].includes(ext) || entry.name.toLowerCase().includes("tfrecord")) return <FileSpreadsheet aria-hidden="true" className="entry-icon table" size={size} />;
  if (["json", "jsonl"].includes(ext)) return <FileJson aria-hidden="true" className="entry-icon json" size={size} />;
  if (["glb", "gltf", "obj", "ply", "stl", "pcd"].includes(ext)) return <Box aria-hidden="true" className="entry-icon model" size={size} />;
  if (["zip", "tar", "tar.gz", "tgz", "split"].includes(ext)) return <Archive aria-hidden="true" className="entry-icon archive" size={size} />;
  return <File aria-hidden="true" className="entry-icon file" size={size} />;
}
