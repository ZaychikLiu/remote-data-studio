# Security

Data Studio Visualizer is a read-only VS Code custom editor. It does not start
an HTTP server, listen on a port, maintain a data index, or store SSH
credentials.

## File inspection

- The extension probes only the file selected in VS Code and, for video, an
  optional same-stem JSONL companion.
- The Python probe receives paths as process arguments rather than through a
  shell. Results are capped at 12 MiB and probes have a configurable timeout.
- Table rows, archive members, tensors, records, and array slices are bounded.
- Pickle and model-checkpoint files are never deserialized because loading them
  may execute untrusted code.
- SQLite databases are opened with `mode=ro`.
- Media and 3D assets are exposed only to that editor's isolated webview. The
  webview's local resource roots are limited to the selected file directory and
  packaged renderer assets.

## Local and Remote SSH execution

The extension declares `extensionKind: workspace`. In a local window its probe
runs locally; in a Remote SSH window it runs on the selected server. It has the
same file permissions as the VS Code extension host, so use VS Code Workspace
Trust and normal operating-system permissions for untrusted repositories.

The optional **Probe File in Terminal** command shell-quotes the executable,
script, and selected path before writing the command to the integrated terminal.

Please report vulnerabilities privately through GitHub's security advisory
feature instead of opening a public issue.
