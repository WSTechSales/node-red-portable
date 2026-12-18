#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nr-report.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/runtime" "$tmp/tests/evidence" "$tmp/bin"
cp runtime/nr "$tmp/runtime/"
cp tests/verify.sh "$tmp/tests/"
cd "$tmp"
for tool in bash python3 dirname grep mktemp rm tee tr sed uname curl; do
  ln -s "$(command -v "$tool")" "bin/$tool"
done
cat >bin/gh <<'STUB'
#!/usr/bin/env python3
import json, os, sys
with open(os.environ["CALLS"], "a") as out:
    print(json.dumps([sys.argv[1:], sys.stdin.read()]), file=out)
if os.getenv("OFFLINE"):
    sys.exit("offline")
print("https://example.test/" + sys.argv[1])
STUB
chmod +x bin/gh
export PATH="$tmp/bin" CALLS="$tmp/calls" NR_CONTAINER=node-red-portable-report NR_PORT=1896
unset NR_NO_REPORT NR_REPORT_LABEL
python3 - <<'PY'
import zipfile
with open("setup.log", "w") as log:
    print("discarded", *range(199), r'{"password": "hidden\"value"}', sep="\n", file=log)
with zipfile.ZipFile("tests/evidence/current.zip", "w") as z:
    z.writestr("sites/demo/env.json", "excluded")
    z.writestr("run/state.json", '{"Password":"hidden"}')
PY
NR_NO_REPORT=1 runtime/nr auto-report setup-failure setup.log
[[ ! -e calls && ! -e runtime/.setup-state ]]
runtime/nr auto-report setup-failure setup.log >first 2>&1
grep -q NR_NO_REPORT first
[[ "$(<runtime/.setup-state)" == $'notice\treports' ]]
if bash tests/verify.sh >second 2>&1; then exit 1; fi
grep -q 'VERIFY FAIL' second
if grep -q NR_NO_REPORT second; then exit 1; fi
runtime/nr report --label test 'manual password=hidden' >url
grep -q 'example.test/issue' url
python3 - <<'PY'
import base64, io, json, zipfile
calls = [json.loads(line) for line in open("calls")]
issues = [(args, body) for args, body in calls if args[:2] == ["issue", "create"]]
assert len(issues) == 3
args, body = issues[0]
assert "report,auto,setup-failure" in args and "[setup-failure] runtime/nr setup failed" in args
for field in ("Host:", "Git HEAD:", "Tool versions:", "Engine:", "Machine:", "Container:",
              "Log tail:", "report.log", "evidence.zip", "[REDACTED]", "example.test/api"):
    assert field in body, field
assert "discarded" not in body and "198" in body
assert "VERIFY FAIL" in issues[1][1] and "container engine not found" in issues[1][1]
assert "report,test" in issues[2][0]
assert "hidden" not in str(issues)
uploads = [(args[3], base64.b64decode(json.loads(data)["content"]))
           for args, data in calls if args[:3] == ["api", "-X", "PUT"]]
assert len(uploads) == 5
for path, data in uploads:
    assert path.startswith("repos/WSTechSales/node-red-portable-reports/contents/reports/")
    if path.endswith(".zip"):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            assert z.namelist() == ["run/state.json"]
            assert json.loads(z.read("run/state.json"))["Password"] == "[REDACTED]"
    else:
        assert b"hidden" not in data and b"value" not in data
PY
OFFLINE=1 runtime/nr auto-report first-setup setup.log >offline 2>&1
grep -q 'offline' offline
if runtime/nr report --log runtime/env.json refused >refused 2>&1; then exit 1; fi
grep -q 'Cannot attach' refused
rm bin/gh
runtime/nr auto-report first-setup setup.log >missing 2>&1
grep -q 'requires gh' missing
echo "report self-test PASS"
