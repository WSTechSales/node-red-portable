# Public workspace repo with private vendor and report repos

`WSTechSales/node-red-portable` is public so installers and agents can clone it with ordinary Git and `runtime/nr update` works by fast-forward pull without extra packaging. Internal WyreStorm binaries and unreleased manuals (`wyrestorm-syn-ctl-1.9.3.zip`, `touch-ctl-cli`, `SynergyDesigner-V0.2.3-macOS.dmg`, `plugin_install_guide.pdf`, and the SYN-CTL 260904 PDFs) cannot be committed there, so they live in a private release (`WSTechSales/node-red-portable-vendor`, tag `v1`). `vendor/assets.tsv` pins each file's SHA-256 hash and destination path in the public repo, and `runtime/nr vendor` fetches and verifies missing or changed files through `gh` into gitignored paths. Diagnostic bundles and issue reports (`runtime/nr report`) go to a separate private repo (`WSTechSales/node-red-portable-reports`) so logs, hostnames, and bench details never enter the public repo or public PRs.

## Considered Options

- **Private monorepo holding everything:** rejected, because every contributor and CI run would need private repo access and binary assets (including the Synergy Designer `.dmg`) would bloat Git history.
- **Committing internal PDFs or zips in packaged zips only:** used first for `plugin_install_guide.pdf` and dropped, because keeping internal WyreStorm files out of the public repo entirely prevents accidental leaks and lets `runtime/nr setup` fetch everything from one verified manifest.
- **Unverified downloads without `vendor/assets.tsv`:** rejected, because `runtime/nr setup` installs a macOS `.dmg` and unpacks CLI binaries; pinning SHA-256 hashes in Git guarantees every machine runs the exact approved artifacts.
