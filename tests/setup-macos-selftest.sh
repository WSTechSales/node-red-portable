#!/usr/bin/env bash
# Run the real CLI against a disposable checkout and only the listed commands.
set -euo pipefail
unset CONTAINER_ENGINE NR_DATA NODE_RED_CREDENTIAL_SECRET TZ
export NR_NO_REPORT=1
cd "$(dirname "$0")/.."
root="$(mktemp -d "${TMPDIR:-/tmp}/nr-mac.XXXXXX")"
trap 'rm -rf "$root"' EXIT
root="$(cd "$root" && pwd)"
bin="$root/bin"
mkdir -p "$bin" "$root/runtime" "$root/vendor" "$root/tests"
cp Brewfile "$root/"
sed 's|^APPLICATIONS_DIR=/Applications$|APPLICATIONS_DIR="$TEST_ROOT/Applications"|' runtime/nr > "$root/runtime/nr"
grep -Fq 'APPLICATIONS_DIR="$TEST_ROOT/Applications"' "$root/runtime/nr"
chmod +x "$root/runtime/nr"
for cmd in bash dirname basename awk cat sort mkdir mktemp mv rmdir rm chmod ln grep sed tail tee; do # portable: symlink only
  ln -s "$(command -v "$cmd")" "$bin/$cmd"
done

cd "$root"
export TMPDIR="$root"
app="$root/Applications/WyreStorm Synergy Designer Test.app"
mkdir -p "$app"
for dir in components palette/node-red-device-sim palette/node-red-panel-standin; do
  mkdir -p "$dir"
  touch "$dir/package.json" "$dir/package-lock.json"
done
printf 'SynergyDesigner-test.dmg\thash\tvendor/SynergyDesigner-test.dmg\n' >> vendor/assets.tsv
touch vendor/SynergyDesigner-test.dmg
for asset in wyrestorm-syn-ctl-test.zip touch-ctl-cli-test-all-platforms.zip; do
  printf '%s\thash\tvendor/%s\n' "$asset" "$asset" >> vendor/assets.tsv
  touch "vendor/$asset"
done
mkdir -p vendor/unpacked/{wyrestorm-syn-ctl/scripts,touch-ctl-cli}
touch vendor/unpacked/wyrestorm-syn-ctl/scripts/plugin-root.sh vendor/unpacked/touch-ctl-cli/touch-ctl-cli
chmod +x vendor/unpacked/touch-ctl-cli/touch-ctl-cli
echo 'wyrestorm-syn-ctl-test.zip touch-ctl-cli-test-all-platforms.zip darwin-arm64' > vendor/unpacked/.unpacked

cat > bin/stub <<'STUB'
#!/usr/bin/env bash
set -eu
cmd="${0##*/}"
case "$cmd" in
  sha256sum) cat >/dev/null; echo hash; exit ;;
  python3)
    if [[ "$1" == - ]]; then
      echo "report $5" >> "$TEST_ROOT/log"
      [[ "$4" == --kind && "$6" == --log && "$7" == "$TEST_ROOT/runtime/setup.log" ]]
      cat "$7" > "$TEST_ROOT/reported.log"
      [[ ! -e offline ]] || exit 1
      echo "https://example.test/issues/1"
    fi
    exit 0 ;;
  find|node|uvx|curl) exit 0 ;;
  npm) if [[ "$1" == ci ]]; then mkdir -p node_modules; fi; exit 0 ;;
esac
echo "$cmd${*:+ $*}" >> "$TEST_ROOT/log"
case "$cmd $*" in
  'verify.sh ')
    [[ "$NR_PORT" != 1897 && "$NR_NO_REPORT" == 1 ]]
    echo "Verifying simulators"
    if [[ -e fail-verify ]]; then
      echo "Verification broke" >&2
      runtime/nr auto-report verify-failure "$TEST_ROOT/runtime/setup.log"
      exit 1
    fi ;;
  'just dev-lock'|'open http://127.0.0.1:1897/panel-standin/') ;;
  'uname -s') if [[ -e linux ]]; then echo Linux; else echo Darwin; fi ;;
  'uname -m') echo arm64 ;;
  'brew list '*) [[ -f "installed-$3" ]] ;;
  'brew install '*)
    name="${!#}"
    > "installed-$name"
    case "$name" in
      node) ln -s stub bin/npm ;;
      python) name=python3 ;;
      uv) name=uvx ;;
      claude-code) name=claude ;;
    esac
    ln -s stub "bin/$name"
    ;;
  'podman machine list '*) if [[ -f machine ]]; then cat machine; fi ;;
  'podman machine init') echo 'podman-machine-default* false' > machine ;;
  'podman machine start '*) echo "$3* true" > machine ;;
  'podman machine rm '*) [[ ! -e "$TEST_ROOT/Applications/WyreStorm Synergy Designer Test.app" ]] ;;
  'podman ps -a --format '*)
    echo 'node-red-portable-test old-image'
    echo 'custom-name localhost/node-red-portable:4.0.9'
    echo 'other unrelated:latest'
    ;;
  'podman ps -a --filter '*) echo custom-old ;;
  'podman images '*)
    echo localhost/node-red-portable:4.0.9
    echo node-red-portable-sim:latest
    echo unrelated:latest
    ;;
  'podman stop '*|'podman rm '*|'podman rmi '*|'brew uninstall '*) ;;
  'git pull --ff-only') [[ ! -e fail-pull ]] ;;
  'podman info') grep -q true machine ;;
  'podman image inspect '*) echo hash ;;
  'podman inspect -f {{.State.Status}} '*) echo running ;;
  'podman inspect -f {{index '*) echo hash ;;
  'gh release download '*) > "$9/$7" ;;
  'hdiutil attach '*)
    [[ $# == 6 && "$5" == "$TEST_ROOT"/nr-designer.* ]]
    mkdir "$5/WyreStorm Synergy Designer Test.app"
    echo "$5" > mount
    ;;
  'ditto '*)
    [[ $# == 2 && "$1" == "$(cat mount)/WyreStorm Synergy Designer Test.app" ]]
    [[ ! -e fail-copy ]] || exit 1
    mkdir "$2"
    ;;
  'hdiutil detach '*)
    [[ $# == 2 && "$2" == "$(cat mount)" ]]
    rmdir "$2/WyreStorm Synergy Designer Test.app"
    ;;
  *) echo "Unexpected call: $cmd $*" >&2; exit 1 ;;
esac
STUB
chmod +x bin/stub
for cmd in uname find sha256sum curl hdiutil ditto git open; do ln -s stub "bin/$cmd"; done
ln -s ../bin/stub tests/verify.sh

run_nr() {
  : > log
  TEST_ROOT="$root" PATH="$bin" NR_CONTAINER=nr-macos-test NR_PORT=1897 \
    runtime/nr "$@" </dev/null > out 2>&1 || { cat out; return 1; }
}

# Give read -p a terminal on stdin and capture the prompt on stderr.
interactive() {
  : > log
  python3 - "$@" > out 2>&1 <<'PY' || { cat out; return 1; }
import os, pty, subprocess, sys
master, slave = pty.openpty()
os.write(master, (sys.argv[1] + "\n").encode())
env = dict(os.environ, TEST_ROOT=os.getcwd(), PATH=os.path.abspath("bin"),
           NR_CONTAINER="nr-macos-test", NR_PORT="1897")
sys.exit(subprocess.call(["runtime/nr", *sys.argv[2:]], stdin=slave, env=env, timeout=15))
PY
}

checks='uname -s
brew list --formula podman
brew list --formula python
brew list --formula node
brew list --formula uv
brew list --formula gh
brew list --formula just
brew list --cask claude-code'
machines='podman machine list --format {{.Name}} {{.Running}}'
image='podman image inspect -f {{index .Config.Labels "org.wyrestorm.nrp.build-hash"}} node-red-portable:4.0.9'
ready="podman info
uname -s
uname -m
$image"
demo="verify.sh
just dev-lock
open http://127.0.0.1:1897/panel-standin/"
state=runtime/.setup-state
trap 'cat out >&2; echo "Failed at line $LINENO" >&2' ERR

if run_nr setup --yes >/dev/null; then exit 1; fi
grep -q 'Homebrew/install/HEAD/install.sh' out
diff -u <(echo 'uname -s') log
ln -s stub bin/brew
ln -s stub bin/claude
ln -s stub bin/podman
echo 'work* true' > machine
for name in python3 npm node uvx gh; do ln -s stub "bin/$name"; done
ln -s stub bin/just

# Packages omit the demo site. Restoring it later must not change deployed flows.
run_nr setup --yes
grep -Fq 'Skipping demo: sites/lock-demo is missing' out
diff -u <(echo "$checks
$machines
$ready") log
mkdir -p sites/lock-demo
run_nr setup
diff -u <(echo "$checks
$machines
$ready") log
rm "$state"

# Update must also protect work from before the demo marker existed.
run_nr update
diff -u <(echo "git pull --ff-only
$checks
$machines
$ready") log
rm "$state"

# Linux without just still completes setup and can opt into the demo later.
touch linux
rm bin/just
echo 'wyrestorm-syn-ctl-test.zip touch-ctl-cli-test-all-platforms.zip linux-arm64' > vendor/unpacked/.unpacked
run_nr setup
grep -Fq 'install just to run the demo' out
diff -u <(echo "uname -s
$ready") log
ln -s stub bin/just
run_nr setup --demo
diff -u <(echo "uname -s
$ready
verify.sh
just dev-lock") log
rm linux "$state"
echo 'wyrestorm-syn-ctl-test.zip touch-ctl-cli-test-all-platforms.zip darwin-arm64' > vendor/unpacked/.unpacked

run_nr setup
diff -u <(echo "$checks
$machines
$ready
$demo") log
diff -u <(printf 'demo\tdone\n') "$state"
rm "$state"

rm bin/just
if run_nr setup >/dev/null; then exit 1; fi
grep -q 'brew just' out
grep -q 'pass --yes' out
if interactive n setup >/dev/null; then exit 1; fi
grep -Fq 'Install these? [Y/n]' out
diff -u <(echo "$checks
$machines") log
[[ ! -e "$state" ]]
interactive y setup
[[ "$(grep -Fc 'Install these? [Y/n]' out)" == 1 ]]
diff -u <(echo "$checks
$machines
brew install just
$ready
$demo") log
diff -u <(printf 'brew\tjust\ndemo\tdone\n') "$state"
run_nr setup
diff -u <(echo "$checks
$machines
$ready") log
diff -u <(printf 'brew\tjust\ndemo\tdone\n') "$state"

# An offline first run must not consume the one-time success report.
touch offline
NR_NO_REPORT=0 run_nr setup
grep -Fxq 'report first-setup' log
diff -u <(printf 'brew\tjust\ndemo\tdone\nnotice\treports\n') "$state"
rm offline

rmdir "$app"
touch fail-copy
if NR_NO_REPORT=0 run_nr setup --yes >/dev/null; then exit 1; fi
grep -Fxq "hdiutil detach $(cat mount)" log
diff -u <(echo 'report setup-failure') <(grep '^report ' log)
[[ ! -e "$app" && ! -e "$(cat mount)" ]]
diff -u <(printf 'brew\tjust\ndemo\tdone\nnotice\treports\n') "$state"
rm bin/{python3,npm,node,uvx,gh,claude,podman,just} installed-just machine "$state" fail-copy vendor/SynergyDesigner-test.dmg
unset NR_NO_REPORT
run_nr setup --yes
sed -E 's/(tmp|nr-designer)\.[a-zA-Z0-9]{6}/\1.XXXXXX/g' log > normalized
diff -u <(echo "$checks
brew install podman
brew install python
brew install node
brew install uv
brew install gh
brew install just
brew install --cask claude-code
$machines
podman machine init
$machines
podman machine start podman-machine-default
podman info
gh release download v1 --repo WSTechSales/node-red-portable-vendor --pattern SynergyDesigner-test.dmg --dir $root/vendor/tmp.XXXXXX
uname -s
uname -m
hdiutil attach -nobrowse -readonly -mountpoint $root/nr-designer.XXXXXX $root/vendor/SynergyDesigner-test.dmg
ditto $root/nr-designer.XXXXXX/${app##*/} $root/Applications/.nr-designer.XXXXXX/${app##*/}
hdiutil detach $root/nr-designer.XXXXXX
$image
$demo
report first-setup") normalized
diff -u <(printf 'brew\t%s\n' podman python node uv gh just
          printf 'cask\tclaude-code\npodman-machine\tpodman-machine-default\napp\t%s\n' "$app"
          printf 'demo\tdone\nnotice\treports\nreport\tfirst-setup\n') "$state"
grep -Fxq 'Verifying simulators' reported.log
cp "$state" expected
run_nr setup
diff -u <(echo "$checks
$machines
$ready") log
diff -u expected "$state"
run_nr setup --demo --yes
diff -u <(echo "$checks
$machines
$ready
$demo") log
diff -u expected "$state"

touch fail-verify
if run_nr setup --yes --demo >/dev/null; then exit 1; fi
diff -u <(echo "$checks
$machines
$ready
verify.sh
report setup-failure") log
diff -u runtime/setup.log reported.log
grep -Fxq 'Verification broke' reported.log
grep -Fxq 'Vendor tools already unpacked.' reported.log
rm reported.log
if NR_NO_REPORT=1 run_nr setup --demo >/dev/null; then exit 1; fi
[[ ! -e reported.log ]]
rm fail-verify

echo 'other false
work* false' > machine
run_nr start
diff -u <(echo "uname -s
$machines
podman machine start work
$image
podman inspect -f {{.State.Status}} nr-macos-test
podman inspect -f {{index .Config.Labels \"org.wyrestorm.nrp.build-hash\"}} nr-macos-test") log
touch fail-pull
if run_nr update >/dev/null; then exit 1; fi
diff -u <(echo "git pull --ff-only") log
rm fail-pull
echo 'podman-machine-default* true' > machine
rmdir "$app"
run_nr update --yes
sed -E 's/nr-designer\.[a-zA-Z0-9]{6}/nr-designer.XXXXXX/g' log > normalized
diff -u <(echo "git pull --ff-only
$checks
$machines
podman info
uname -s
uname -m
hdiutil attach -nobrowse -readonly -mountpoint $root/nr-designer.XXXXXX $root/vendor/SynergyDesigner-test.dmg
ditto $root/nr-designer.XXXXXX/${app##*/} $root/Applications/.nr-designer.XXXXXX/${app##*/}
hdiutil detach $root/nr-designer.XXXXXX
$image") normalized
printf 'app\t%s\n' "$app" >> expected
diff -u expected "$state"

cleanup="uname -s
$machines
podman ps -a --format {{.Names}} {{.Image}}
podman stop node-red-portable-test
podman rm node-red-portable-test
podman stop custom-name
podman rm custom-name
podman ps -a --filter label=org.wyrestorm.nrp.build-hash --format {{.Names}}
podman stop custom-old
podman rm custom-old
podman images --format {{.Repository}}:{{.Tag}}
podman rmi localhost/node-red-portable:4.0.9
podman rmi node-red-portable-sim:latest"
mkdir -p runtime/data runtime/exports sites/example Applications/Unrelated.app
touch sites/example/keep runtime/data/keep runtime/exports/keep
run_nr uninstall --yes
diff -u <(echo "$cleanup
podman machine rm -f podman-machine-default
brew uninstall --cask claude-code
brew uninstall just
brew uninstall gh
brew uninstall uv
brew uninstall node
brew uninstall python
brew uninstall podman") log
[[ ! -e "$state" && ! -e "$app" && -d Applications/Unrelated.app ]]
[[ -f runtime/data/keep && -f runtime/exports/keep && -d runtime/data-nr-macos-test ]]
[[ ! -e vendor/unpacked && ! -e vendor/SynergyDesigner-test.dmg && -e vendor/assets.tsv ]]
[[ ! -e components/node_modules && ! -e palette/node-red-device-sim/node_modules && ! -e palette/node-red-panel-standin/node_modules ]]

mkdir -p "$app" vendor/unpacked components/node_modules
touch vendor/SynergyDesigner-test.dmg
run_nr uninstall --yes
diff -u <(echo "$cleanup") log
[[ -d "$app" && ! -e components/node_modules && ! -e vendor/unpacked && ! -e vendor/SynergyDesigner-test.dmg ]]
if interactive $'y\nno' uninstall --all >/dev/null; then exit 1; fi
[[ ! -s log && -f runtime/data/keep ]]
interactive $'y\nyes' uninstall --all
[[ ! -e runtime/data && ! -e runtime/data-nr-macos-test && ! -e runtime/exports && -f sites/example/keep ]]
echo "PASS macOS setup, start, update and uninstall"
