# Security

Data Studio Visualizer is a read-only VS Code custom editor. It does not start
an HTTP server, listen on a port, maintain a data index, or store SSH
credentials.

## File inspection

- The extension probes only the file selected in VS Code and a bounded list of
  conventional annotation companions beside it (`images/labels`,
  `JPEGImages/Annotations`, KITTI, or MOT layouts).
- The Python probe receives paths as process arguments rather than through a
  shell. Results are capped at 12 MiB and probes have a configurable timeout.
- Table rows, archive members, tensors, records, and array slices are bounded.
- Pickle and model-checkpoint files are never deserialized because loading them
  may execute untrusted code.
- SQLite databases are opened with `mode=ro`.
- LMDB is opened read-only with locking and readahead disabled.
- Media and 3D assets are exposed only to that editor's isolated webview. The
  webview's local resource roots are limited to the current workspace, the
  selected file directory, packaged renderer assets, and extension preview
  storage.

## Blender scene conversion

BLEND, unpacked USD, and Alembic previews are optional. Blender is launched as
a child process without a shell, with factory startup and automatic Python
execution disabled. The only Python file passed to Blender is the exporter
packaged with this extension. It writes a GLB and JSON manifest to VS Code's
extension storage; the selected scene is never overwritten.

Conversion has configurable source-size and timeout limits. Disable
`remoteDataStudio.enableBlenderConversion` when inspecting scenes from an
untrusted source or when Blender is not part of the workspace runtime.

## Local and Remote SSH execution

The extension declares `extensionKind: workspace`. In a local window its probe
runs locally; in a Remote SSH window it runs on the selected server. It has the
same file permissions as the VS Code extension host, so use VS Code Workspace
Trust and normal operating-system permissions for untrusted repositories.

The optional **Probe File in Terminal** command shell-quotes the executable,
script, and selected path before writing the command to the integrated terminal.

## Dependency setup

Opening a file never downloads or installs software by itself. The automatic
setup prompt requires an explicit action and is disabled until the workspace is
trusted. Python adapters are installed into the selected workspace's isolated
`.data-studio/venv` and are never added to the system Python environment.

The base Python runtime, FFmpeg, and Blender are native applications. Their
installer requires a second modal confirmation that names the exact
package-manager command and host. A sudo command is sent to a visible integrated
terminal so VS Code does not capture an administrator password. Users can
disable setup offers with
`remoteDataStudio.autoOfferSetup` and configure preinstalled executables with
`remoteDataStudio.ffprobePath` or `remoteDataStudio.blenderPath`.

Please report vulnerabilities privately through GitHub's security advisory
feature instead of opening a public issue.
