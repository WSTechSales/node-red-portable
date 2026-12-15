"""Unit tests for tools/validate_flow.py (Python 3.9+ stdlib only)."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict, List, Optional

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import validate_flow


def _tab(
    nid: str = "tab1",
    label: str = "Main",
    env: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    node: Dict[str, Any] = {"id": nid, "type": "tab", "label": label}
    if env is not None:
        node["env"] = env
    return node


def _group(
    nid: str,
    z: str = "tab1",
    *,
    x: float = 10,
    y: float = 10,
    w: float = 600,
    h: float = 300,
    nodes: Optional[List[str]] = None,
    name: str = "Group",
    g: Optional[str] = None,
) -> Dict[str, Any]:
    node: Dict[str, Any] = {
        "id": nid,
        "type": "group",
        "z": z,
        "name": name,
        "x": x,
        "y": y,
        "w": w,
        "h": h,
        "nodes": nodes or [],
    }
    if g is not None:
        node["g"] = g
    return node


def _comment(
    nid: str,
    z: str = "tab1",
    g: Optional[str] = "g1",
    *,
    x: float = 20,
    y: float = 20,
    name: str = "Section",
    info: str = "",
) -> Dict[str, Any]:
    node: Dict[str, Any] = {
        "id": nid,
        "type": "comment",
        "z": z,
        "name": name,
        "info": info,
        "x": x,
        "y": y,
        "wires": [],
    }
    if g is not None:
        node["g"] = g
    return node


def _node(
    nid: str,
    ntype: str,
    z: str = "tab1",
    g: Optional[str] = "g1",
    *,
    x: Optional[float] = 100,
    y: Optional[float] = 80,
    wires: Optional[List[List[str]]] = None,
    **extra: Any,
) -> Dict[str, Any]:
    obj: Dict[str, Any] = {
        "id": nid,
        "type": ntype,
        "z": z,
        "name": extra.pop("name", nid),
    }
    if g is not None:
        obj["g"] = g
    if x is not None:
        obj["x"] = x
    if y is not None:
        obj["y"] = y
    if wires is not None:
        obj["wires"] = wires
    obj.update(extra)
    return obj


def _wrap_group(
    *nodes: Dict[str, Any],
    env: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    member_ids = ["c1", *(str(n["id"]) for n in nodes if "id" in n)]
    return [
        _tab("tab1", env=env),
        _group("g1", "tab1", x=10, y=10, w=700, h=400, nodes=member_ids),
        _comment("c1", "tab1", "g1", x=20, y=20),
        *nodes,
    ]


def _make_clean_flow() -> List[Dict[str, Any]]:
    return [
        _tab(
            "tab1",
            label="Main",
            env=[{"name": "DEV_IP", "value": "192.168.1.50", "type": "str"}],
        ),
        _group(
            "g1",
            "tab1",
            x=10,
            y=10,
            w=500,
            h=150,
            nodes=["c1", "inj1", "chg1", "lo1"],
            name="Input",
        ),
        _group(
            "g2",
            "tab1",
            x=10,
            y=200,
            w=500,
            h=200,
            nodes=["c2", "li1", "tcp1", "uic1", "uif1"],
            name="Control",
        ),
        _comment("c1", "tab1", "g1", x=20, y=20, name="Input chain"),
        _node("inj1", "inject", "tab1", "g1", x=100, y=80, wires=[["chg1"]]),
        _node("chg1", "change", "tab1", "g1", x=240, y=80, rules=[], wires=[["lo1"]]),
        _node(
            "lo1",
            "link out",
            "tab1",
            "g1",
            x=380,
            y=80,
            mode="link",
            links=["li1"],
            wires=[],
        ),
        _comment("c2", "tab1", "g2", x=20, y=210, name="Device and UI"),
        _node(
            "li1",
            "link in",
            "tab1",
            "g2",
            x=100,
            y=260,
            links=["lo1"],
            wires=[["tcp1"]],
        ),
        _node(
            "tcp1",
            "tcp request",
            "tab1",
            "g2",
            x=260,
            y=260,
            server="${DEV_IP}",
            port="5000",
            wires=[[]],
        ),
        _node(
            "uic1",
            "ui command",
            "tab1",
            "g2",
            x=100,
            y=330,
            tpId="1",
            path="BTN1-1",
            buttonType="Button",
            eventType="push_release",
            outputs=2,
            wires=[["uif1"], []],
        ),
        _node(
            "uif1",
            "ui feedback",
            "tab1",
            "g2",
            x=280,
            y=330,
            tpId="1",
            path="BTN1-1",
            wires=[],
        ),
    ]


def _codes(findings: List[validate_flow.Finding]) -> List[str]:
    return [f.code for f in findings]


class ValidateFlowTests(unittest.TestCase):
    def test_clean_flow_zero_findings(self) -> None:
        flow = _make_clean_flow()
        panels = {"1": {"BTN1-1": {"type": "Button", "statuses": [1, 2]}}}
        findings = validate_flow.validate_flow(flow, panels=panels, base_flow=flow)
        self.assertEqual(findings, [])

    def test_dup_id(self) -> None:
        flow = _wrap_group(
            _node("n1", "inject", x=100, y=80, wires=[[]]),
            _node("n1", "debug", x=240, y=80, wires=[]),
        )
        self.assertIn("dup-id", _codes(validate_flow.validate_flow(flow)))

    def test_dangling_wire(self) -> None:
        flow = _wrap_group(
            _node("n1", "inject", x=100, y=80, wires=[["does_not_exist"]]),
        )
        self.assertIn("dangling-wire", _codes(validate_flow.validate_flow(flow)))

    def test_dangling_link(self) -> None:
        flow = _wrap_group(
            _node("lo1", "link out", x=100, y=80, mode="link", links=["missing_in"], wires=[]),
        )
        self.assertIn("dangling-link", _codes(validate_flow.validate_flow(flow)))

    def test_unlinked_out(self) -> None:
        flow = _wrap_group(
            _node("lo1", "link out", x=100, y=80, mode="link", links=[], wires=[]),
        )
        self.assertIn("unlinked-out", _codes(validate_flow.validate_flow(flow)))

    def test_orphan_in(self) -> None:
        flow = _wrap_group(
            _node("li1", "link in", x=100, y=80, links=[], wires=[]),
        )
        self.assertIn("orphan-in", _codes(validate_flow.validate_flow(flow)))

    def test_orphan_in_suppressed_by_dynamic_or_empty_link_call(self) -> None:
        dynamic_flow = _wrap_group(
            _node("li1", "link in", x=100, y=80, links=[], wires=[]),
            _node("lc1", "link call", x=240, y=80, linkType="dynamic", links=[], wires=[[]]),
        )
        self.assertNotIn("orphan-in", _codes(validate_flow.validate_flow(dynamic_flow)))

        empty_links_call = _wrap_group(
            _node("li1", "link in", x=100, y=80, links=[], wires=[]),
            _node("lc1", "link call", x=240, y=80, linkType="static", links=[], wires=[[]]),
        )
        self.assertNotIn("orphan-in", _codes(validate_flow.validate_flow(empty_links_call)))

        static_call_other = _wrap_group(
            _node("li1", "link in", x=100, y=80, links=[], wires=[]),
            _node("li2", "link in", x=100, y=140, links=["lc1"], wires=[]),
            _node("lc1", "link call", x=240, y=140, linkType="static", links=["li2"], wires=[[]]),
        )
        self.assertIn("orphan-in", _codes(validate_flow.validate_flow(static_call_other)))

    def test_no_group(self) -> None:
        flow = [
            _tab("tab1"),
            _node("inj1", "inject", "tab1", g=None, x=100, y=80, wires=[[]]),
        ]
        self.assertIn("no-group", _codes(validate_flow.validate_flow(flow)))

    def test_group_overlap(self) -> None:
        flow = [
            _tab("tab1"),
            _group("g1", "tab1", x=10, y=10, w=200, h=200, nodes=["c1"]),
            _comment("c1", "tab1", "g1", x=20, y=20),
            _group("g2", "tab1", x=150, y=150, w=200, h=200, nodes=["c2"]),
            _comment("c2", "tab1", "g2", x=160, y=160),
        ]
        self.assertIn("group-overlap", _codes(validate_flow.validate_flow(flow)))

    def test_group_no_comment(self) -> None:
        flow = [
            _tab("tab1"),
            _group("g1", "tab1", x=10, y=10, w=300, h=200, nodes=["inj1"]),
            _node("inj1", "inject", "tab1", "g1", x=50, y=50, wires=[[]]),
        ]
        self.assertIn("group-no-comment", _codes(validate_flow.validate_flow(flow)))

    def test_comment_not_first(self) -> None:
        flow = [
            _tab("tab1"),
            _group("g1", "tab1", x=10, y=10, w=300, h=200, nodes=["inj1", "c1"]),
            _node("inj1", "inject", "tab1", "g1", x=50, y=40, wires=[[]]),
            _comment("c1", "tab1", "g1", x=50, y=100),
        ]
        self.assertIn("comment-not-first", _codes(validate_flow.validate_flow(flow)))

    def test_stacked_link_out(self) -> None:
        flow = _wrap_group(
            _node("li1", "link in", x=300, y=80, links=["lo1", "lo2"], wires=[]),
            _node("lo1", "link out", x=120, y=80, mode="link", links=["li1"], wires=[]),
            _node("lo2", "link out", x=120, y=80, mode="link", links=["li1"], wires=[]),
        )
        self.assertIn("stacked-link-out", _codes(validate_flow.validate_flow(flow)))

    def test_function_node_and_no_reason(self) -> None:
        with_reason = _wrap_group(
            _node("fn1", "function", x=100, y=80, info="Volume slider scaling", func="return msg;", wires=[[]]),
        )
        codes_with = _codes(validate_flow.validate_flow(with_reason))
        self.assertIn("function-node", codes_with)
        self.assertNotIn("function-no-reason", codes_with)

        without_reason = _wrap_group(
            _node("fn2", "function", x=100, y=80, info="   ", func="return msg;", wires=[[]]),
        )
        codes_without = _codes(validate_flow.validate_flow(without_reason))
        self.assertIn("function-node", codes_without)
        self.assertIn("function-no-reason", codes_without)

    def test_ip_literal_and_allowances(self) -> None:
        bad_flow = _wrap_group(
            _node(
                "chg1",
                "change",
                x=100,
                y=80,
                rules=[{"t": "set", "p": "payload", "pt": "msg", "to": "http://192.168.1.25/api", "tot": "str"}],
                wires=[[]],
            ),
        )
        self.assertIn("ip-literal", _codes(validate_flow.validate_flow(bad_flow)))

        allowed_flow = [
            _tab("tab1", env=[{"name": "DEV_IP", "value": "192.168.1.50", "type": "str"}]),
            _group("g1", "tab1", x=10, y=10, w=500, h=250, nodes=["c1", "inj1"]),
            _comment("c1", "tab1", "g1", x=20, y=20, name="10.0.0.1", info="Device at 10.0.0.2"),
            _node(
                "inj1",
                "inject",
                "tab1",
                "g1",
                x=100,
                y=80,
                info="Fallback 172.16.0.10",
                payload="127.0.0.1",
                wires=[[]],
            ),
        ]
        self.assertNotIn("ip-literal", _codes(validate_flow.validate_flow(allowed_flow)))

    def test_tcp_duplicate_and_allowed_pair(self) -> None:
        allowed_pair = _wrap_group(
            _node("ti1", "tcp in", x=100, y=80, server="client", host="${DEV_IP}", port="5000", wires=[[]]),
            _node("to1", "tcp out", x=260, y=80, beserver="client", host="${DEV_IP}", port="5000", wires=[]),
        )
        codes_pair = _codes(validate_flow.validate_flow(allowed_pair))
        self.assertNotIn("tcp-duplicate", codes_pair)
        self.assertNotIn("tcp-server-not-env", codes_pair)

        allowed_missing_beserver = _wrap_group(
            _node("ti1", "tcp in", x=100, y=80, server="client", host="${DEV_IP}", port="5000", wires=[[]]),
            _node("to1", "tcp out", x=260, y=80, host="${DEV_IP}", port="5000", wires=[]),
        )
        self.assertNotIn("tcp-duplicate", _codes(validate_flow.validate_flow(allowed_missing_beserver)))

        dup_out_empty_beserver = _wrap_group(
            _node("to1", "tcp out", x=100, y=80, beserver="", host="${DEV_IP}", port="5000", wires=[]),
            _node("to2", "tcp out", x=260, y=80, beserver="client", host="${DEV_IP}", port="5000", wires=[]),
        )
        self.assertIn("tcp-duplicate", _codes(validate_flow.validate_flow(dup_out_empty_beserver)))

        dup_requests = _wrap_group(
            _node("tr1", "tcp request", x=100, y=80, server="${DEV_IP}", port="5000", wires=[[]]),
            _node("tr2", "tcp request", x=260, y=80, server="${DEV_IP}", port="5000", wires=[[]]),
        )
        self.assertIn("tcp-duplicate", _codes(validate_flow.validate_flow(dup_requests)))

        dup_req_and_in = _wrap_group(
            _node("tr1", "tcp request", x=100, y=80, server="${DEV_IP}", port="5000", wires=[[]]),
            _node("ti1", "tcp in", x=260, y=80, server="client", host="${DEV_IP}", port="5000", wires=[[]]),
        )
        self.assertIn("tcp-duplicate", _codes(validate_flow.validate_flow(dup_req_and_in)))

        non_client_nodes = _wrap_group(
            _node("ti_srv", "tcp in", x=100, y=80, server="server", host="dsp.local", port="5000", wires=[[]]),
            _node("to_srv", "tcp out", x=260, y=80, beserver="server", host="dsp.local", port="5000", wires=[]),
            _node("to_rep", "tcp out", x=420, y=80, beserver="reply", host="dsp.local", port="5000", wires=[]),
        )
        codes_non_client = _codes(validate_flow.validate_flow(non_client_nodes))
        self.assertNotIn("tcp-duplicate", codes_non_client)
        self.assertNotIn("tcp-server-not-env", codes_non_client)

    def test_tcp_server_not_env(self) -> None:
        cases = [
            _node("tr1", "tcp request", x=100, y=80, server="dsp.local", port="5000", wires=[[]]),
            _node("ti1", "tcp in", x=100, y=80, server="client", host="dsp.local", port="5000", wires=[[]]),
            _node("to1", "tcp out", x=100, y=80, beserver="client", host="dsp.local", port="5000", wires=[]),
            _node("to2", "tcp out", x=100, y=80, host="dsp.local", port="5000", wires=[]),
        ]
        for tcp_node in cases:
            with self.subTest(nid=tcp_node["id"], ntype=tcp_node["type"]):
                flow = _wrap_group(tcp_node)
                self.assertIn("tcp-server-not-env", _codes(validate_flow.validate_flow(flow)))

    def test_tpid_not_string(self) -> None:
        flow = _wrap_group(
            _node(
                "uic1",
                "ui command",
                x=100,
                y=80,
                tpId=1,
                path="BTN1-1",
                buttonType="Button",
                eventType="push",
                outputs=1,
                wires=[[]],
            ),
        )
        self.assertIn("tpid-not-string", _codes(validate_flow.validate_flow(flow)))

    def test_bad_button_type(self) -> None:
        flow = _wrap_group(
            _node(
                "uic1",
                "ui command",
                x=100,
                y=80,
                tpId="1",
                path="BTN1-1",
                buttonType="Toggle",
                eventType="push",
                outputs=1,
                wires=[[]],
            ),
        )
        self.assertIn("bad-button-type", _codes(validate_flow.validate_flow(flow)))

    def test_push_release_outputs(self) -> None:
        flow = _wrap_group(
            _node(
                "uic1",
                "ui command",
                x=100,
                y=80,
                tpId="1",
                path="BTN1-1",
                buttonType="Button",
                eventType="push_release",
                outputs=1,
                wires=[[]],
            ),
        )
        self.assertIn("push-release-outputs", _codes(validate_flow.validate_flow(flow)))

    def test_dup_ui_command(self) -> None:
        flow = _wrap_group(
            _node(
                "uic1",
                "ui command",
                x=100,
                y=80,
                tpId="1",
                path="BTN1-1",
                buttonType="Button",
                eventType="push",
                outputs=1,
                wires=[[]],
            ),
            _node(
                "uic2",
                "ui command",
                x=100,
                y=140,
                tpId="1",
                path="BTN1-1",
                buttonType="Button",
                eventType="push",
                outputs=1,
                wires=[[]],
            ),
        )
        self.assertIn("dup-ui-command", _codes(validate_flow.validate_flow(flow)))

    def test_feedback_no_command(self) -> None:
        flow = _wrap_group(
            _node("uif1", "ui feedback", x=100, y=80, tpId="1", path="BTN1-1", wires=[]),
        )
        self.assertIn("feedback-no-command", _codes(validate_flow.validate_flow(flow)))

    def test_path_not_in_panel(self) -> None:
        flow = _wrap_group(
            _node(
                "uic1",
                "ui command",
                x=100,
                y=80,
                tpId="1",
                path="UNKNOWN",
                buttonType="Button",
                eventType="push",
                outputs=1,
                wires=[[]],
            ),
        )
        panels = {"1": {"BTN1-1": {"type": "Button", "statuses": [1, 2]}}}
        self.assertIn("path-not-in-panel", _codes(validate_flow.validate_flow(flow, panels=panels)))

    def test_panel_path_unused(self) -> None:
        flow = _wrap_group(
            _node(
                "uic1",
                "ui command",
                x=100,
                y=80,
                tpId="1",
                path="BTN1-1",
                buttonType="Button",
                eventType="push",
                outputs=1,
                wires=[[]],
            ),
        )
        panels = {
            "1": {
                "BTN1-1": {"type": "Button", "statuses": [1]},
                "BTN1-2": {"type": "Button", "statuses": [1]},
            }
        }
        self.assertIn("panel-path-unused", _codes(validate_flow.validate_flow(flow, panels=panels)))

    def test_bad_manifest_button_and_non_string_tpid(self) -> None:
        flow = _wrap_group(
            _node(
                "uic1",
                "ui command",
                x=100,
                y=80,
                tpId="1",
                path="BTN1-1",
                buttonType="Button",
                eventType="push",
                outputs=1,
                wires=[[]],
            ),
            _node(
                "chg1",
                "change",
                x=100,
                y=140,
                rules=[{"t": "set", "p": "payload", "pt": "msg", "to": '{"status": 99}', "tot": "json"}],
                wires=[["uif1"]],
            ),
            _node("uif1", "ui feedback", x=280, y=140, tpId="1", path="BTN1-1", wires=[]),
        )
        manifest = {"tpId": 1, "buttons": {"BTN1-1": "not-an-object"}}
        with tempfile.TemporaryDirectory() as tmpdir:
            flow_path = Path(tmpdir) / "flow.json"
            panel_path = Path(tmpdir) / "panel.json"
            flow_path.write_text(json.dumps(flow), encoding="utf-8")
            panel_path.write_text(json.dumps(manifest), encoding="utf-8")

            panels = validate_flow._load_panels([str(panel_path)])
            self.assertIn("1", panels)
            codes = _codes(validate_flow.validate_flow(flow, panels=panels))
            self.assertIn("bad-manifest-button", codes)
            self.assertNotIn("status-not-in-button", codes)
            self.assertNotIn("path-not-in-panel", codes)

            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = validate_flow.main(["--json", "--panel", str(panel_path), str(flow_path)])
            self.assertEqual(code, 0)
            out = json.loads(stdout.getvalue())
            self.assertEqual([w["code"] for w in out["warnings"]], ["bad-manifest-button"])

    def test_status_not_in_button_json_and_jsonata(self) -> None:
        panels = {"1": {"BTN1-1": {"type": "Button", "statuses": [1, 2]}}}

        for tot, expr in (("json", '{"status": 99}'), ("jsonata", '$merge([payload, {"status": 88}])')):
            with self.subTest(tot=tot):
                flow = _wrap_group(
                    _node(
                        "uic1",
                        "ui command",
                        x=100,
                        y=80,
                        tpId="1",
                        path="BTN1-1",
                        buttonType="Button",
                        eventType="push",
                        outputs=1,
                        wires=[[]],
                    ),
                    _node(
                        "chg1",
                        "change",
                        x=100,
                        y=140,
                        rules=[{"t": "set", "p": "payload", "pt": "msg", "to": expr, "tot": tot}],
                        wires=[["uif1"]],
                    ),
                    _node("uif1", "ui feedback", x=280, y=140, tpId="1", path="BTN1-1", wires=[]),
                )
                self.assertIn(
                    "status-not-in-button",
                    _codes(validate_flow.validate_flow(flow, panels=panels)),
                )

    def test_removed_node(self) -> None:
        base = _make_clean_flow()
        new_flow = [n for n in _make_clean_flow() if n["id"] != "uif1"]
        self.assertIn("removed-node", _codes(validate_flow.validate_flow(new_flow, base_flow=base)))

    def test_type_changed(self) -> None:
        base = _make_clean_flow()
        new_flow = _make_clean_flow()
        for n in new_flow:
            if n["id"] == "inj1":
                n["type"] = "debug"
        self.assertIn("type-changed", _codes(validate_flow.validate_flow(new_flow, base_flow=base)))

    def test_cli_clean_file_exit_0(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            flow_path = Path(tmpdir) / "clean.json"
            flow_path.write_text(json.dumps(_make_clean_flow()), encoding="utf-8")
            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = validate_flow.main([str(flow_path)])
        self.assertEqual(code, 0)

    def test_cli_bom_files_exit_0(self) -> None:
        panel = {"tpId": "1", "buttons": {"BTN1-1": {"type": "Button", "statuses": [1, 2]}}}
        with tempfile.TemporaryDirectory() as tmpdir:
            flow_path = Path(tmpdir) / "bom_flow.json"
            panel_path = Path(tmpdir) / "bom_panel.json"
            flow_path.write_text(json.dumps(_make_clean_flow()), encoding="utf-8-sig")
            panel_path.write_text(json.dumps(panel), encoding="utf-8-sig")
            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = validate_flow.main(["--panel", str(panel_path), "--base", str(flow_path), str(flow_path)])
        self.assertEqual(code, 0)

    def test_cli_panel_arg_order_and_multiple(self) -> None:
        flow = _wrap_group(
            _node(
                "uic1",
                "ui command",
                x=100,
                y=80,
                tpId="1",
                path="BTN1-1",
                buttonType="Button",
                eventType="push",
                outputs=1,
                wires=[[]],
            ),
            _node(
                "uic2",
                "ui command",
                x=100,
                y=140,
                tpId="2",
                path="BTN2-1",
                buttonType="Button",
                eventType="push",
                outputs=1,
                wires=[[]],
            ),
        )
        p1 = {"tpId": "1", "buttons": {"BTN1-1": {"type": "Button", "statuses": [1]}}}
        p2 = {"tpId": "2", "buttons": {"BTN2-1": {"type": "Button", "statuses": [1]}}}
        with tempfile.TemporaryDirectory() as tmpdir:
            flow_path = Path(tmpdir) / "flow.json"
            p1_path = Path(tmpdir) / "p1.json"
            p2_path = Path(tmpdir) / "p2.json"
            flow_path.write_text(json.dumps(flow), encoding="utf-8")
            p1_path.write_text(json.dumps(p1), encoding="utf-8")
            p2_path.write_text(json.dumps(p2), encoding="utf-8")

            for argv in (
                ["--panel", str(p1_path), "--panel", str(p2_path), str(flow_path)],
                [str(flow_path), "--panel", str(p1_path), "--panel", str(p2_path)],
                ["--panel", str(p1_path), str(flow_path), "--panel", str(p2_path)],
            ):
                with self.subTest(argv=argv):
                    stdout, stderr = io.StringIO(), io.StringIO()
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        code = validate_flow.main(argv)
                    self.assertEqual(code, 0)
                    self.assertIn("Summary: 0 error(s), 0 warning(s)", stdout.getvalue())

    def test_cli_non_array_file_exit_2(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            bad_path = Path(tmpdir) / "bad.json"
            bad_path.write_text(json.dumps({"not": "an array"}), encoding="utf-8")
            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = validate_flow.main([str(bad_path)])
        self.assertEqual(code, 2)


if __name__ == "__main__":
    unittest.main()
