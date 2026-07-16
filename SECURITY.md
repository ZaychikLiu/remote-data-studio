# Security

Remote Data Studio is intended to run on a trusted workstation and binds to
`127.0.0.1` by default. Do not expose its HTTP port to an untrusted network.

- Paths are constrained to each profile's configured root.
- Sensitive directories such as `.ssh`, `.gnupg`, and `.aws` are blocked.
- SSH credentials are never stored by the application; use OpenSSH config,
  an SSH agent, or the macOS keychain.
- Source data is read-only. Large remote media may create derived previews in
  `.remote-data-studio-cache/previews` under the configured root.
- Symlinks cannot be inspected or previewed as regular files.

Please report vulnerabilities privately through GitHub's security advisory
feature instead of opening a public issue.
