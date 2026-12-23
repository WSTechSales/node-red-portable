# Developer catalog for node-red-portable. Run `just` to list recipes by group.
# Every recipe wraps ./runtime/nr, tests/, tools/ or scripts/; keep this file in step with them.

set shell := ["bash", "-euo", "pipefail", "-c"]

nr := "./runtime/nr"

# Print the grouped recipe catalog
default:
    @just --list --unsorted

# ---------------------------------------------------------------- runtime

# File a private diagnostic issue with an optional log and recent verification evidence
[group('runtime')]
[positional-arguments]
report +args:
    {{nr}} report "$@"

# Prepare tools and deploy the demo once (--yes approves installs, --demo redeploys)
[group('runtime')]
setup *args:
    {{nr}} setup {{args}}

# Fast-forward and refresh tools without changing local flows (optional --yes)
[group('runtime')]
update *args:
    {{nr}} update {{args}}

# Check origin/main for newer commits (read-only, silent when offline)
[group('runtime')]
check-update:
    {{nr}} check-update

# Remove Node-RED and setup additions (--yes skips the first prompt, --all also asks to delete data)
[group('runtime')]
uninstall *args:
    {{nr}} uninstall {{args}}

# Build the image if needed, start Node-RED, wait until ready
[group('runtime')]
start:
    {{nr}} start

# Stop the Node-RED container
[group('runtime')]
stop:
    {{nr}} stop

# Stop and start the Node-RED container
[group('runtime')]
restart:
    {{nr}} restart

# Build the container image
[group('runtime')]
build:
    {{nr}} build

# Show engine, image, container and HTTP readiness
[group('runtime')]
status:
    {{nr}} status

# Show container logs (pass -f to follow)
[group('runtime')]
[positional-arguments]
logs *args:
    {{nr}} logs "$@"

# Open the Node-RED editor in the browser
[group('runtime')]
open:
    {{nr}} open

# Export live flows (default: runtime/exports/flows-<timestamp>.json)
[group('runtime')]
export out="":
    {{nr}} export {{ if out == "" { "" } else { quote(out) } }}

# ---------------------------------------------------------------- sim

# List available device simulator profiles
[group('sim')]
sim-profiles:
    {{nr}} sim profiles

# List running device simulators
[group('sim')]
sim-list:
    {{nr}} sim list

# Start a simulator (prompts for the profile when omitted)
[group('sim')]
sim-start profile="" name="" host="":
    #!/usr/bin/env bash
    set -euo pipefail
    profile={{quote(profile)}}
    if [ -z "$profile" ]; then
        choices=$({{nr}} sim profiles | python3 -c 'import json,sys; print("\n".join(p["id"] for p in json.load(sys.stdin)))')
        PS3="Profile #: "
        select profile in $choices; do [ -n "$profile" ] && break; done
        [ -n "$profile" ] || { echo "no profile chosen" >&2; exit 1; }
    fi
    args=("$profile")
    [ -n {{quote(name)}} ] && args+=({{quote(name)}})
    if [ -n {{quote(host)}} ]; then
        [ ${#args[@]} -eq 1 ] && args+=("$profile")
        args+=({{quote(host)}})
    fi
    {{nr}} sim start "${args[@]}"

# Stop a simulator by name or `all` (prompts when omitted)
[group('sim')]
sim-stop name="":
    #!/usr/bin/env bash
    set -euo pipefail
    name={{quote(name)}}
    if [ -z "$name" ]; then
        choices=$({{nr}} sim list | python3 -c 'import json,sys; print("\n".join(s["name"] for s in json.load(sys.stdin)))')
        [ -n "$choices" ] || { echo "no simulators running"; exit 0; }
        PS3="Simulator #: "
        select name in $choices all; do [ -n "$name" ] && break; done
        [ -n "$name" ] || { echo "no simulator chosen" >&2; exit 1; }
    fi
    {{nr}} sim stop "$name"

# Start the simulator if stopped, stop it if running (name defaults to profile)
[group('sim')]
sim-toggle profile name="" host="":
    #!/usr/bin/env bash
    set -euo pipefail
    profile={{quote(profile)}}
    name={{quote(name)}}
    host={{quote(host)}}
    [ -n "$name" ] || name="$profile"
    if {{nr}} sim list | python3 -c 'import json,sys; sys.exit(0 if sys.argv[1] in [s["name"] for s in json.load(sys.stdin)] else 1)' "$name"; then
        {{nr}} sim stop "$name"
    elif [ -n "$host" ]; then
        {{nr}} sim start "$profile" "$name" "$host"
    else
        {{nr}} sim start "$profile" "$name"
    fi

# Show a simulator's state and recent log (prompts when omitted)
[group('sim')]
sim-show name="":
    #!/usr/bin/env bash
    set -euo pipefail
    name={{quote(name)}}
    if [ -z "$name" ]; then
        choices=$({{nr}} sim list | python3 -c 'import json,sys; print("\n".join(s["name"] for s in json.load(sys.stdin)))')
        [ -n "$choices" ] || { echo "no simulators running" >&2; exit 1; }
        PS3="Simulator #: "
        select name in $choices; do [ -n "$name" ] && break; done
        [ -n "$name" ] || { echo "no simulator chosen" >&2; exit 1; }
    fi
    {{nr}} sim show "$name"

# Replace one top-level simulator state key with a JSON value
[group('sim')]
sim-set name key json_val:
    {{nr}} sim set {{quote(name)}} {{quote(key)}} {{quote(json_val)}}

# Send unsolicited line(s) to a simulator's connected clients
[group('sim')]
[positional-arguments]
sim-send name +lines:
    {{nr}} sim send "$@"

# Reset a simulator's state and clear its log
[group('sim')]
sim-reset name:
    {{nr}} sim reset {{quote(name)}}

# Ensure the E4 Boston sims run (nhd-ctl .11, apo-vx20 .12, kodi .13) and seed NHD aliases
[group('sim')]
sim-e4:
    #!/usr/bin/env bash
    set -euo pipefail
    running=$({{nr}} sim list | python3 -c 'import json,sys; print(" ".join(s["name"] for s in json.load(sys.stdin)))')
    for spec in nhd-ctl:127.0.0.11 apo-vx20:127.0.0.12 kodi:127.0.0.13; do
        sim="${spec%%:*}"
        case " $running " in
            *" $sim "*) echo "$sim already running" ;;
            *) {{nr}} sim start "$sim" "$sim" "${spec#*:}" ;;
        esac
    done
    {{nr}} sim set nhd-ctl aliases '{"NHD-510-TX-E4A000000001":"IN1-PRESENT","NHD-500-TXv2-E4A000000002":"IN2-COLLAB","NHD-500-RXv2-E4A000000003":"OUT1-MAIN","NHD-500-RXv2-E4A000000004":"OUT2-COLLAB","NHD-USB-TRX-E4A000000005":"USB1-Camera"}' >/dev/null
    echo "E4 Boston NHD aliases seeded"

# ---------------------------------------------------------------- vendor

# Fetch and verify private assets, then unpack the WyreStorm plugin and this host's touch-ctl-cli into vendor/unpacked/ (idempotent)
[group('vendor')]
vendor:
    {{nr}} vendor

# ---------------------------------------------------------------- synctl

# Create a site, prompt for controller and panel details, and check SYN-CTL status
[group('synctl')]
site-new site:
    {{nr}} site new {{quote(site)}}

# Show a real SYN-CTL's runtime, projects and live tabs vs the site flow with env.json tabEnv applied (read-only; needs a web interface account in sites/<site>/env.json)
[group('synctl')]
synctl-status site:
    {{nr}} synctl status {{quote(site)}}

# Save a real SYN-CTL's live flows into sites/<site>/backups/ (read-only)
[group('synctl')]
synctl-export site:
    {{nr}} synctl export {{quote(site)}}

# Check, validate, inject env.json tabEnv in memory, validate patched copy, back up, deploy, verify and commit the site flow (args: --new-project [NAME] or --force, --yes)
[group('synctl')]
synctl-deploy site *args:
    {{nr}} synctl deploy {{quote(site)}} {{args}}

# Restore the backup or switch back and delete the project created by --new-project (args: --backup FILE, --yes)
[group('synctl')]
synctl-rollback site *args:
    {{nr}} synctl rollback {{quote(site)}} {{args}}

# Switch the SYN-CTL's active project and verify the active name (args: --yes)
[group('synctl')]
synctl-activate site project *args:
    {{nr}} synctl activate {{quote(site)}} {{quote(project)}} {{args}}

# Delete one inactive project created by synctl (args: --yes)
[group('synctl')]
synctl-delete-project site project *args:
    {{nr}} synctl delete-project {{quote(site)}} {{quote(project)}} {{args}}

# Remove inactive projects created by synctl (args: --dry-run to preview, --yes to confirm)
[group('synctl')]
synctl-prune site *args:
    {{nr}} synctl prune {{quote(site)}} {{args}}

# Toggle DEBUG_RAW on, record NHD raw replies debug output to FILE, and restore previous flows on exit (args: --node NAME, --all, --duration SECS, --yes)
[group('synctl')]
[positional-arguments]
synctl-watch site out *args:
    {{nr}} synctl watch "$1" --out "$2" "${@:3}"

# ---------------------------------------------------------------- panel

# Load a site's panel manifests into /panel-standin/
[group('panel')]
panel-load site="e4-boston":
    {{nr}} panels {{quote("sites/" + site)}}

# Generate the lock-demo panel source from panel-base.json and the dark background, or compare with --check
[group('panel')]
[positional-arguments]
panel-source-lock *args:
    python3 tools/nhd_panel_layout.py --base sites/lock-demo/panel-base.json --background assets/panel-backgrounds/wyrestorm-dark.jpg --out sites/lock-demo/panels/lock-demo.panel.json "$@"

# Regenerate the lock-demo source, manifest and local panel file (requires vendor and env.json)
[group('panel')]
panel-layout-lock: panel-source-lock
    {{nr}} panel build lock-demo

# Build a site's panel sources into .wtp (needs sites/<site>/env.json and `just vendor`) and regenerate manifests
[group('panel')]
panel-build site:
    {{nr}} panel build {{quote(site)}}

# Import a .wtp into a site's panel source (credentials blanked) and regenerate its manifest (needs `just vendor`)
[group('panel')]
panel-import wtp site:
    {{nr}} panel import {{quote(wtp)}} {{quote(site)}}

# Push a site's built .wtp to its touch panel through Synergy Designer (Bench controller or --yes; Designer running)
[group('panel')]
panel-push site *args:
    {{nr}} panel push {{quote(site)}} {{args}}

# Print recorded panel state
[group('panel')]
panel-state:
    {{nr}} state

# Clear recorded panel feedback
[group('panel')]
panel-reset:
    {{nr}} reset

# Press a panel button (e.g. `just panel-press 1 BTN1-1`)
[group('panel')]
panel-press tpid path hold_ms="100":
    {{nr}} press {{quote(tpid)}} {{quote(path)}} {{quote(hold_ms)}}

# Send a panel event: Push, Release or Slide
[group('panel')]
panel-event tpid path event value="":
    {{nr}} event {{quote(tpid)}} {{quote(path)}} {{quote(event)}} {{ if value == "" { "" } else { quote(value) } }}

# ---------------------------------------------------------------- site

# Validate a flow (auto-adds the matching sites/<site>/panels/<name>.json)
[group('site')]
validate flow panel="":
    #!/usr/bin/env bash
    set -euo pipefail
    flow={{quote(flow)}}
    panel={{quote(panel)}}
    if [ -z "$panel" ]; then
        case "$flow" in
            sites/*/flows/*.json)
                site_dir="${flow%/flows/*}"
                candidate="$site_dir/panels/${flow##*/}"
                [ -f "$candidate" ] && panel="$candidate"
                ;;
        esac
    fi
    if [ -n "$panel" ]; then
        python3 tools/validate_flow.py --panel "$panel" "$flow"
    else
        python3 tools/validate_flow.py "$flow"
    fi

# Validate, then full-deploy a flow to local Node-RED
[group('site')]
deploy flow:
    just validate {{quote(flow)}}
    {{nr}} deploy {{quote(flow)}}

# Run lock-demo locally with its panel and a dedicated NetworkHD simulator
[group('site')]
dev-lock:
    #!/usr/bin/env bash
    set -euo pipefail
    if ! {{nr}} status | grep -q '^HTTP: *ready'; then
        {{nr}} start
    fi
    {{nr}} panels sites/lock-demo
    host=127.0.0.14
    running=$({{nr}} sim list | python3 -c 'import json,sys; print(next((s["host"] for s in json.load(sys.stdin) if s["name"] == "lock-nhd"), ""))')
    if [ -z "$running" ]; then
        {{nr}} sim start nhd-ctl lock-nhd "$host"
    elif [ "$running" != "$host" ]; then
        echo "lock-nhd is on $running. Run runtime/nr sim stop lock-nhd and retry." >&2
        exit 1
    else
        echo "lock-nhd already running"
    fi
    {{nr}} sim set lock-nhd aliases '{
        "NHD-500-TX-000000000001":"IN1-Media",
        "NHD-500-TX-000000000002":"IN2-BYOD",
        "NHD-500-RX-000000000001":"OUT1-TL",
        "NHD-500-RX-000000000002":"OUT2-TR",
        "NHD-500-RX-000000000003":"OUT3-BL",
        "NHD-500-RX-000000000004":"OUT4-BR",
        "NHD-500-RX-000000000005":"OUT5"
    }' >/dev/null
    tmp=$(mktemp "${TMPDIR:-/tmp}/lock-demo-dev.XXXXXX")
    trap 'rm -f "$tmp"' EXIT
    python3 - "$tmp" "$host" <<'PY'
    import json, sys
    with open("sites/lock-demo/flows/lock-demo.json") as f:
        flow = json.load(f)
    for node in flow:
        for env in node.get("env") or []:
            if env.get("name") == "NHD_IP":
                env["value"] = sys.argv[2]
    with open(sys.argv[1], "w") as f:
        json.dump(flow, f)
    PY
    {{nr}} deploy "$tmp"
    {{nr}} reset
    echo "Panel stand-in: http://127.0.0.1:${NR_PORT:-1880}/panel-standin/"

# Bring up E4 Boston locally: Node-RED, panels, sims, sim-patched flow (git file untouched)
[group('site')]
dev-e4 debug_raw="false":
    #!/usr/bin/env bash
    set -euo pipefail
    if ! {{nr}} status | grep -q '^HTTP: *ready'; then
        {{nr}} start
    fi
    just panel-load e4-boston
    just sim-e4
    tmp=$(mktemp "${TMPDIR:-/tmp}/e4-boston-dev.XXXXXX")
    trap 'rm -f "$tmp"' EXIT
    python3 - sites/e4-boston/flows/e4-boston.json "$tmp" {{quote(debug_raw)}} <<'PY'
    import json, sys
    src, dst, debug_raw = sys.argv[1:4]
    values = {
        "NHD_IP": "127.0.0.11",
        "APO_IP": "127.0.0.12",
        "KODI_URL": "ws://127.0.0.13:9090/jsonrpc",
        "DEBUG_RAW": debug_raw,
    }
    with open(src) as f:
        flow = json.load(f)
    for node in flow:
        for env in node.get("env") or []:
            if env.get("name") in values:
                env["value"] = values[env["name"]]
    with open(dst, "w") as f:
        json.dump(flow, f, indent=4)
    PY
    {{nr}} deploy "$tmp"
    {{nr}} reset

# ---------------------------------------------------------------- test

# Run container-free checks including lock-demo panel regeneration, installing missing npm test dependencies
[group('test')]
check:
    bash tests/check.sh

# Test site creation and terminal prompts with a stub SYN-CTL
[group('test')]
test-site-new:
    bash tests/site-new-selftest.sh

# Run checks for staged files, installing missing npm dependencies for selected tests
[group('test')]
check-staged:
    bash tests/check.sh --staged

# Full end-to-end verify against a container
[group('test')]
[positional-arguments]
test-verify *args:
    bash tests/verify.sh "$@"

# Check generated NHD tabs in site flows against the current driver without a container
[group('test')]
test-generated-tabs:
    python3 drivers/networkhd/nhd-ctl/test_site_tabs.py

# E4 Boston end-to-end test (restarts its sims; checks NHD problems status via /comms)
[group('test')]
test-e4:
    bash sites/e4-boston/test.sh

# Test lock-demo P1–P9 in isolation, including source-first routes, holds and every routing exit
[group('test')]
test-lock *args:
    bash sites/lock-demo/test.sh {{args}}

# Check NHD driver JSONata length, generator reproducibility and flow validation
[group('test')]
test-nhd-generate:
    python3 -m unittest drivers/networkhd/nhd-ctl/test_generate.py

# Verify source-first P6 routing and P4 and P5 gestures (pass --self-test to check deliberate breaks)
[group('test')]
[positional-arguments]
test-videowall-ui-formal *args:
    node .claude/skills/verify-nhd-videowall-ui-formal/scripts/verify_nhd_videowall_ui.mjs "$@"

# Verify source-first P3 and P9 routing, holds and power (pass --self-test to check deliberate breaks)
[group('test')]
[positional-arguments]
test-zones-ui-formal *args:
    node .claude/skills/verify-nhd-zones-ui-formal/scripts/verify_nhd_zones_ui.mjs "$@"

# Run the nhd-service-ui formal verifier (pass --self-test to prove mutations are caught)
[group('test')]
[positional-arguments]
test-service-ui-formal *args:
    node .claude/skills/verify-nhd-service-ui-formal/scripts/verify_nhd_service_ui.mjs "$@"

# Run the nhd-home-ui formal verifier (pass --self-test to prove mutations are caught)
[group('test')]
[positional-arguments]
test-home-ui-formal *args:
    node .claude/skills/verify-nhd-home-ui-formal/scripts/verify_nhd_home_ui.mjs "$@"

# Run a driver simulator test (e.g. `just driver-test nhd-ctl` checks discovery, routing, video walls, zones, onlineSince, IR/serial/CEC send/listen and reboot)
[group('test')]
driver-test model:
    #!/usr/bin/env bash
    set -euo pipefail
    matches=(drivers/*/{{quote(model)}}/test.sh)
    if [ ! -e "${matches[0]}" ]; then
        echo "No driver test found for '{{model}}' under drivers/*/{{model}}/test.sh" >&2
        exit 1
    fi
    bash "${matches[0]}"

# Run every control driver's simulator test harness
[group('test')]
driver-test-all:
    #!/usr/bin/env bash
    set -euo pipefail
    found=0
    for t in drivers/*/*/test.sh; do
        [ -e "$t" ] || continue
        found=1
        echo "=== $t ==="
        bash "$t"
    done
    [ "$found" -eq 1 ] || { echo "No driver tests found under drivers/*/*/test.sh" >&2; exit 1; }

# Generate a single-tab NHD-CTL-PROv2 flow sized to <inputs> x <outputs> (and <usb> USB endpoints)
[group('site')]
nhd-generate inputs outputs usb="0" out="":
    #!/usr/bin/env bash
    set -euo pipefail
    target={{quote(out)}}
    [ -n "$target" ] || target="drivers/networkhd/nhd-ctl/nhd-ctl.json"
    python3 drivers/networkhd/nhd-ctl/generate.py --inputs {{quote(inputs)}} --outputs {{quote(outputs)}} --usb {{quote(usb)}} --out "$target"
    python3 tools/validate_flow.py --driver "$target"

# Generate a sized single-tab NHD-CTL-PROv2 flow in a temporary file and deploy it to local Node-RED (git untouched)
[group('site')]
nhd-deploy inputs outputs usb="0" ip="NHD-IP-NOT-SET" debug_raw="false":
    #!/usr/bin/env bash
    set -euo pipefail
    if ! {{nr}} status | grep -q '^HTTP: *ready'; then
        {{nr}} start
    fi
    tmp=$(mktemp "${TMPDIR:-/tmp}/nhd-ctl-sized.XXXXXX")
    trap 'rm -f "$tmp"' EXIT
    args=(--inputs {{quote(inputs)}} --outputs {{quote(outputs)}} --usb {{quote(usb)}} --ip {{quote(ip)}} --out "$tmp")
    if [ {{quote(debug_raw)}} = "true" ]; then
        args+=(--debug-raw)
    fi
    python3 drivers/networkhd/nhd-ctl/generate.py "${args[@]}"
    python3 tools/validate_flow.py --driver "$tmp"
    {{nr}} deploy "$tmp"

# Use the repo's git hooks (.githooks)
[group('test')]
enable-hooks:
    git config core.hooksPath .githooks

# ---------------------------------------------------------------- release

# Build the workspace release zip
[group('release')]
package-workspace:
    bash scripts/package.sh

# Build the claude.ai skill package
[group('release')]
package-skill:
    bash scripts/package-skill.sh

# ---------------------------------------------------------------- maintenance

# Maintainer only: show whether maintenance grilling is due (counts PRs on main, not .grilling/ or QUEUE.md-only commits; requires the grill-maintenance skill for follow-up)
[group('maintenance')]
grill-due:
    #!/usr/bin/env bash
    set -euo pipefail
    read -r every branch last < <(python3 -c 'import json; c=json.load(open(".grilling/config.json")); print(c["every"], c.get("branch","main"), c.get("last",{}).get("commit") or "-")')
    if [ "$last" = "-" ]; then echo "grill: DUE (no session recorded)"; exit 0; fi
    landed=$(git rev-list --count --first-parent "$last..$branch" -- . ':(exclude).grilling' ':(exclude)QUEUE.md')
    if [ "$landed" -ge "$every" ]; then
        echo "grill: DUE ($landed of every $every PRs on $branch since ${last:0:7})"
    else
        echo "grill: not due ($landed of every $every PRs on $branch since ${last:0:7})"
    fi

# Maintainer only: set how many PRs on the main branch between maintenance grilling sessions
[group('maintenance')]
grill-every n:
    @python3 -c 'import json,sys; p=".grilling/config.json"; c=json.load(open(p)); c["every"]=int(sys.argv[1]); assert c["every"]>0, "must be at least 1"; json.dump(c,open(p,"w"),indent=2); open(p,"a").write("\n"); print("grill cadence: every", c["every"], "PRs")' {{quote(n)}}

# ---------------------------------------------------------------- factory
# Maintainer-only: these use the factory in Ryan's AI-Engineering workspace and are not
# part of the shared kit. Without it they say so and exit.

factory := env("HOME", "") / "AI-Engineering/Projects/factory"

# Land a branch on main: check, other-family review, merge, push (maintainer only; args: --item Q3, --author codex)
[group('factory')]
[positional-arguments]
ship branch *args:
    #!/usr/bin/env bash
    set -euo pipefail
    f={{quote(factory)}}
    [ -f "$f/ship/ship.py" ] || { echo "ship needs the maintainer's factory at $f; not part of the shared kit"; exit 0; }
    python3 -I "$f/ship/ship.py" "$1" --repo {{quote(justfile_directory())}} "${@:2}"

# Show this project's open queue items (maintainer only; read from the main checkout in any worktree)
[group('factory')]
queue:
    #!/usr/bin/env bash
    set -euo pipefail
    f={{quote(factory)}}
    [ -f "$f/queue/queuefile.py" ] || { echo "queue needs the maintainer's factory at $f; not part of the shared kit"; exit 0; }
    main=$(git -C {{quote(justfile_directory())}} worktree list --porcelain | head -1 | cut -d' ' -f2-)
    python3 -I "$f/queue/queuefile.py" list "$main"
