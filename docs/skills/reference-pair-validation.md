# Reference Pair Validation and Reproducible Generation

Lessons from making `drivers/networkhd/nhd-ctl` and `sites/lock-demo` pass `tools/validate_flow.py` with zero warnings and reproducible generation.

## Panel-source roles instead of name patterns

`tools/validate_flow.py` already loads `<panel>.panel.json` beside each manifest passed to `--panel`. Use explicit Synergy Designer button properties rather than guessing from button IDs:

- **Display-only / decorative (`showPressedState is False`):** exempts `feedback-no-command` (for example `LOCK1_PIN`) and `panel-path-unused` (for example `P1_TITLE`, active/disabled mode tabs).
- **Local page flip (`pageFlipEnabled is True` and non-empty `pageFlipToId`):** exempts `panel-path-unused` (for example `P3_MODE_VW`). It does not exempt `feedback-no-command` unless `showPressedState` is also `False`.
- Use strict boolean checks (`is False`, `is True`) so minimal synthetic panels missing those keys still warn. If the same `path` appears on multiple pages, every occurrence must qualify before suppressing a warning.

## Embedded driver link-in contracts

In standalone `--driver` mode, every `link in` is public API and skips `orphan-in`. Inside a Site flow, a copied driver tab can still have unused documented public `link in`s (for example `NHD: USB n → input` and `NHD: Clear USB n` on a `--usb 0` site).

`check_links` suppresses `orphan-in` only for a `link in` whose tab `info` has both a `Driver version:` line and a `Link contract` section listing that exact link-in name in backticks on a `Link in` / `link ins` line. Undocumented `link in`s and room-tab `link in`s still warn.

## `generate.py` byte-identical baseline

Two details caused `drivers/networkhd/nhd-ctl/generate.py` to differ from the committed `nhd-ctl.json`:

1. **Array position:** core nodes added after the `drv_nhd_gen_*` block jumped ahead of generated nodes when `generate_driver` returned `flow + gen_nodes`. `_strip_generated_and_old_injects` now returns `insert_at` (the index of the first removed node in `kept`) and reinserts `gen_nodes` there.
2. **ASCII escaping:** `nhd-ctl.json` (and `sites/lock-demo/flows/lock-demo.json`) use Python's default `json.dumps(..., indent=4, ensure_ascii=True)`. Writing with `ensure_ascii=False` caused diffs on Unicode arrows and quotes even when the parsed JSON was identical.

Verify both with `drivers/networkhd/nhd-ctl/test_generate.py` (run in `tests/check.sh`).

## Reproduce the CI behaviour tests

The [ARM64 job](../../.github/workflows/ci.yml) installs `just` and runs the existing recipes so new driver tests join CI automatically. Run these commands from the repository root. Use `CONTAINER_ENGINE=podman` on a Podman host.

```bash
export CONTAINER_ENGINE=docker
NR_PORT=1897 bash tests/verify.sh
NR_PORT=1898 just driver-test-all
NR_PORT=1899 just test-lock
```

`driver-test-all` runs each `drivers/*/*/test.sh` in sequence. Each script removes its container before the next one binds the same port. Keep these slow tests in the `tests/check.sh --list` output only. The pre-commit hook and factory ship both depend on container-free checks.

## Splitting NetworkHD JSONata rules

Use named `msg` fields in the same Change node. This keeps the wiring and message order intact. `just test-nhd-generate` counts characters in decoded expressions, including whitespace. It checks Change rules, Switch properties, typed Switch operands and `jsonata_exp` conditions.

- In **Find gaps in the numbering**, assign the range to `$all` before filtering and formatting it. With only `USB2` present, `[1..$max($used)][$not($ in $used)].($prefix & $string($))` returned no result. Using `$all[$not($ in $used)].($prefix & $string($))` returns `USB1`. The driver simulator checks this case.
- In **Build the alias → number lookup**, merge output IDs before input IDs. A combined TRX alias needs the input ID on its bare name and the output ID on its name with the ` rx` suffix.
- For lock-demo, run `just nhd-generate 2 5 0 /tmp/nhd-sized.json` and replace the generated tab and its members by ID. Preserve the site's tab environment and cross-tab links. For a rules-only change, compare the two site exports by ID and verify that every field except `rules` is identical.
