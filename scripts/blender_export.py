"""Safely export a Blender-readable scene to a temporary GLB preview."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import bpy


def script_args() -> list[str]:
    return sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def import_scene(path: Path) -> None:
    extension = path.suffix.lower()
    if extension == ".blend":
        return
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if extension in {".usd", ".usda", ".usdc", ".usdz"}:
        bpy.ops.wm.usd_import(filepath=str(path))
    elif extension in {".abc", ".alembic"}:
        bpy.ops.wm.alembic_import(filepath=str(path))
    elif extension == ".fbx":
        bpy.ops.import_scene.fbx(filepath=str(path))
    elif extension == ".dae":
        bpy.ops.wm.collada_import(filepath=str(path))
    else:
        raise ValueError(f"Blender conversion is not configured for {extension}")


def scene_manifest(source: Path) -> dict[str, object]:
    objects = list(bpy.data.objects)
    meshes = list(bpy.data.meshes)
    return {
        "source": str(source),
        "objects": len(objects),
        "meshes": len(meshes),
        "vertices": sum(len(mesh.vertices) for mesh in meshes),
        "faces": sum(len(mesh.polygons) for mesh in meshes),
        "materials": len(bpy.data.materials),
        "images": len(bpy.data.images),
        "cameras": len(bpy.data.cameras),
        "lights": len(bpy.data.lights),
        "armatures": len(bpy.data.armatures),
        "actions": len(bpy.data.actions),
        "collections": len(bpy.data.collections),
        "frame_start": bpy.context.scene.frame_start,
        "frame_end": bpy.context.scene.frame_end,
        "fps": bpy.context.scene.render.fps / max(bpy.context.scene.render.fps_base, 1e-9),
        "object_sample": [
            {"name": item.name, "type": item.type, "visible": not item.hide_viewport}
            for item in objects[:100]
        ],
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--manifest", required=True, type=Path)
    args = parser.parse_args(script_args())

    import_scene(args.input)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(args.output),
        export_format="GLB",
        export_animations=True,
        export_cameras=True,
        export_lights=True,
    )
    args.manifest.write_text(json.dumps(scene_manifest(args.input), ensure_ascii=True), encoding="utf-8")


if __name__ == "__main__":
    main()
