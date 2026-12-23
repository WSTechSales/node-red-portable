# Control Driver Tests and Panel Build

## Sub-features
- Per-driver simulator harness: `just driver-test <driver>` (runs `drivers/*/<driver>/test.sh`), and `just driver-test-all`
- Panel build: `runtime/nr panel build <site>` encrypts `sites/<site>/panels/*.panel.json` to a `.wtp`, or to `.preview.wtp` while the SYN-CTL address is the placeholder `192.0.2.1` (`docs/agents/panel-design.md`, "Panel source and manifests")

## How to get to it (user POV)
A driver author runs `just driver-test nhd-ctl` to prove the stored driver against its simulator. A panel designer edits a panel source, runs `runtime/nr panel build <site>`, and takes the `.preview.wtp` into Synergy Designer until the real SYN-CTL address is known.

## Driving the driver test
`test.sh` starts its own container, but its defaults (`nrp-drv-nhd-test`, port 18893) are not yours, so override them.
```bash
NR_CONTAINER=nrp-verify-driver NR_PORT=18902 just driver-test nhd-ctl
podman ps --format '{{.Names}}'     # only containers that were already there; the harness removes its own
```
Observable end state: a PASS line per check and the last line `DRIVER TEST PASS: nhd-ctl` (exit 0). An unknown driver prints `No driver test found for '<name>'` and exits 1.

## Driving panel build
No container is needed. It needs `runtime/nr vendor` (zips in `vendor/`; a git checkout or worktree does not carry them, so copy them in from a packaged copy, they are gitignored). Use a throwaway site outside the repo:
```bash
./runtime/nr vendor
S="$(mktemp -d /tmp/nr-site.XXXXXX)"; mkdir "$S/panels"
cp components/examples/lock-screen.panel.json "$S/panels/"
cp sites/_template/env.example.json "$S/env.json"       # host stays 192.0.2.1
./runtime/nr panel build "$S"
ls "$S/panels"; rm -rf "$S"
```
Observable end state: `Panel config PASSED`, a `WARNING ... is the placeholder 192.0.2.1 ... preview only and must not be pushed to a panel`, and `panels/` holds `lock-screen.preview.wtp`, `lock-screen.json` (generated manifest) and the source, with no `lock-screen.wtp`. The validator also warns that P4 and P5 are not reachable by a pageFlip button; that is expected for this example.

## Gotchas
- Without `runtime/nr vendor` the build stops with `vendor tools are not unpacked`; that is a missing prerequisite, not a build bug.
- Never invent a SYN-CTL address to get a real `.wtp`; the placeholder and preview are the intended result. Pushing a `.wtp` to a panel is the user's step.
- `just driver-test-all` runs every harness (three drivers today) and is slow; run one driver unless the change is shared.
