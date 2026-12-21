"""Compare generated NHD device tabs with the current Control driver (ADR 0023)."""

import json
import re
import unittest
from pathlib import Path

from generate import generate_driver

SITES = Path(__file__).resolve().parents[3] / "sites"
LOCK_DEMO = SITES / "lock-demo/flows/lock-demo.json"
TAB = "drv_nhd_tab"


def tab_nodes(flow):
    return [n for n in flow if n["id"] == TAB or n.get("z") == TAB]


def comparable(node, external_links):
    if node["id"] == TAB and "env" in node:
        env = [dict(e, value=None) if "value" in e else e for e in node["env"]]
        node = dict(node, env=env)
    elif node["type"] in ("link in", "link out") and "links" in node:
        opposite = "link in" if node["type"] == "link out" else "link out"
        links = [ref for ref in node["links"] if external_links.get(ref) != opposite]
        node = dict(node, links=links)
    # JSON distinguishes boolean flags from numeric settings (True == 1 in Python).
    return json.dumps(node, sort_keys=True)


def drift(flow):
    nodes = tab_nodes(flow)
    if not nodes and not any(n["id"].startswith("drv_nhd_") for n in flow):
        return ""
    tab = next((n for n in nodes if n["id"] == TAB and n["type"] == "tab"), None)
    if not tab:
        return f"Missing generated tab {TAB}"
    env = {e["name"]: e.get("value") for e in tab.get("env", [])}
    try:
        inputs = int(str(env["NHD_INPUTS"]))
        outputs = int(str(env["NHD_OUTPUTS"]))
    except (KeyError, ValueError):
        return f"{TAB} needs integer NHD_INPUTS and NHD_OUTPUTS"
    usb = 0
    for node in nodes:
        if node["type"] == "group":
            match = re.fullmatch(r"NHD USB Routing \(USB1\.\.USB(\d+)\)", node.get("name", ""))
            if match:
                usb = int(match[1])
    # Each route has an inject. Reject impossible sizes before allocating a matrix.
    if min(inputs, outputs) < 1 or inputs * (outputs + usb) > len(nodes):
        return f"{TAB} cannot contain a {inputs}x{outputs} matrix with {usb} USB endpoints"

    expected = {n["id"]: n for n in tab_nodes(generate_driver(inputs, outputs, usb))}
    other_tabs = {n["id"] for n in flow if n["type"] == "tab" and n["id"] != TAB}
    external = {n["id"]: n["type"] for n in flow if n.get("z") in other_tabs}
    command = (f"python3 drivers/networkhd/nhd-ctl/generate.py --inputs {inputs} "
               f"--outputs {outputs} --usb {usb} --out /tmp/nhd-{inputs}x{outputs}.json")

    def report(problem, node):
        name = node.get("name") or node.get("label") or node["type"]
        return f"{problem} node {name} ({node['id']}). Regenerate with {command}"

    for node in nodes:
        original = expected.pop(node["id"], None)
        if original is None:
            return report("Unexpected", node)
        if comparable(node, external) != comparable(original, {}):
            return report("Changed", original)
    if expected:
        return report("Missing", next(iter(expected.values())))
    return ""


class SiteTabs(unittest.TestCase):
    def test_sites_match_driver(self):
        for path in sorted(SITES.glob("*/flows/*.json")):
            with self.subTest(flow=path):
                error = drift(json.loads(path.read_text(encoding="utf-8")))
                if error:
                    self.fail(f"{path}: {error}")

    @unittest.skipUnless(LOCK_DEMO.exists(), "release packages omit example sites")
    def test_lock_demo_edits(self):
        flow = json.loads(LOCK_DEMO.read_text(encoding="utf-8"))
        if drift(flow):
            self.skipTest("Fix the site drift reported by test_sites_match_driver first")
        node, rule = next(
            (n, r) for n in tab_nodes(flow) if n["type"] == "change"
            for r in n["rules"] if r.get("tot") == "jsonata"
        )
        for target, key, change in [(rule, "to", rule["to"] + " & 1"), (node, "x", node["x"] + 10)]:
            with self.subTest(field=key):
                original = target[key]
                target[key] = change
                error = drift(flow)
                target[key] = original
                self.assertIn(node["name"], error)
                self.assertIn(node["id"], error)
                self.assertIn("generate.py --inputs 2 --outputs 5 --usb 0 --out ", error)

        tab = next(n for n in flow if n["id"] == TAB)
        ip = next(e for e in tab["env"] if e["name"] == "NHD_IP")
        ip["value"] = "NHD-IP-NOT-SET"
        self.assertEqual(drift(flow), "")
        ip["type"] = "num"
        self.assertIn(TAB, drift(flow))

    def test_only_cross_tab_links_are_ignored(self):
        flow = generate_driver(3, 2, 4)
        flow.extend([{"id": "room", "type": "tab"},
                     {"id": "send", "type": "link out", "z": "room"},
                     {"id": "receive", "type": "link in", "z": "room"}])
        incoming = next(n for n in tab_nodes(flow) if n["type"] == "link in" and n["links"])
        outgoing = next(n for n in tab_nodes(flow) if n["type"] == "link out" and n["links"])
        incoming["links"].append("send")
        outgoing["links"].append("receive")
        self.assertEqual(drift(flow), "")
        outgoing["links"].pop(0)
        self.assertIn(outgoing["id"], drift(flow))


if __name__ == "__main__":
    unittest.main()
