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
        findings_with = validate_flow.validate_flow(with_reason)
        self.assertEqual([(f.level, f.code) for f in findings_with], [("ERROR", "function-node")])

        with tempfile.TemporaryDirectory() as tmpdir:
            flow_path = Path(tmpdir) / "fn_tab.json"
            flow_path.write_text(json.dumps(with_reason), encoding="utf-8")
            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = validate_flow.main([str(flow_path)])
        self.assertEqual(code, 1)

        without_reason = _wrap_group(
            _node("fn2", "function", x=100, y=80, info="   ", func="return msg;", wires=[[]]),
        )
        findings_without = validate_flow.validate_flow(without_reason)
        self.assertEqual(
            [(f.level, f.code) for f in findings_without],
            [("ERROR", "function-node"), ("ERROR", "function-no-reason")],
        )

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

    def test_status_in_conditional_jsonata(self) -> None:
        panels = {"1": {"BTN1-1": {"type": "Button", "statuses": [1, 2]}}}

        def _flow_with_expr(expr: str) -> List[Dict[str, Any]]:
            return _wrap_group(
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
                    rules=[{"t": "set", "p": "payload", "pt": "msg", "to": expr, "tot": "jsonata"}],
                    wires=[["uif1"]],
                ),
                _node("uif1", "ui feedback", x=280, y=140, tpId="1", path="BTN1-1", wires=[]),
            )

        for bad_expr in (
            '{"status": payload.value = "presentation" ? "99" : "1"}',
            '{"status": payload.value = "presentation" ? "2" : "88"}',
            '{"status": manualPreset ? "3" : (manualActive ? "2" : "1")}',
            '{"status": awake ? 99 : 1}',
        ):
            with self.subTest(bad_expr=bad_expr):
                findings = validate_flow.validate_flow(_flow_with_expr(bad_expr), panels=panels)
                self.assertIn("status-not-in-button", _codes(findings))

        for good_expr in (
            '{"status": payload.value = "presentation" ? "2" : "1"}',
            '{"status": manualPreset ? "2" : (manualActive ? "2" : "1")}',
            '{"status": payload.count = 99 ? "2" : "1", "label": "88"}',
        ):
            with self.subTest(good_expr=good_expr):
                findings = validate_flow.validate_flow(_flow_with_expr(good_expr), panels=panels)
                self.assertEqual(findings, [])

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

    def test_function_node_inside_library_component_subflow_allowed_but_requires_info(self) -> None:
        sf = {
            "id": "sf1",
            "type": "subflow",
            "name": "hold-press",
            "in": [{"x": 40, "y": 80, "wires": [{"id": "fn1"}]}],
            "out": [{"x": 300, "y": 80, "wires": [{"id": "fn1", "port": 0}]}],
            "env": [],
            "meta": {"version": "1.0.0"},
        }
        fn_ok = {
            "id": "fn1",
            "type": "function",
            "z": "sf1",
            "name": "Pass through",
            "info": "Forwards message inside component subflow",
            "func": "return msg;",
            "outputs": 1,
            "libs": [],
            "x": 160,
            "y": 80,
            "wires": [[]],
        }
        components = {"hold-press": (sf, [fn_ok])}
        inst = _node("inst1", "subflow:sf1", x=200, y=80, wires=[[]])
        flow_ok = [sf, fn_ok, *_wrap_group(inst)]
        self.assertEqual(validate_flow.validate_flow(flow_ok, components=components), [])

        fn_no_info = {**fn_ok, "info": "  "}
        sf_bad = {**sf, "meta": {"version": "0.9.0"}}
        flow_bad = [sf_bad, fn_no_info, *_wrap_group(inst)]
        codes = _codes(validate_flow.validate_flow(flow_bad, components=components))
        self.assertNotIn("function-node", codes)
        self.assertIn("function-no-reason", codes)

    def test_function_node_inside_non_component_subflow_keeps_tab_rule(self) -> None:
        sf = {
            "id": "sf_custom",
            "type": "subflow",
            "name": "custom-helper",
            "in": [{"x": 40, "y": 80, "wires": [{"id": "fn1"}]}],
            "out": [{"x": 300, "y": 80, "wires": [{"id": "fn1", "port": 0}]}],
            "env": [],
            "meta": {"version": "1.0.0"},
        }
        fn_ok = {
            "id": "fn1",
            "type": "function",
            "z": "sf_custom",
            "name": "Pass through",
            "info": "Forwards message inside custom subflow",
            "func": "return msg;",
            "outputs": 1,
            "libs": [],
            "x": 160,
            "y": 80,
            "wires": [[]],
        }
        inst = _node("inst1", "subflow:sf_custom", x=200, y=80, wires=[[]])

        findings_ok = validate_flow.validate_flow([sf, fn_ok, *_wrap_group(inst)], components={})
        self.assertEqual([f.code for f in findings_ok], ["function-node"])
        self.assertEqual(findings_ok[0].level, "ERROR")

        fn_no_info = {**fn_ok, "info": "  "}
        findings_bad = validate_flow.validate_flow([sf, fn_no_info, *_wrap_group(inst)], components={})
        self.assertEqual(
            [(f.level, f.code) for f in findings_bad],
            [("ERROR", "function-node"), ("ERROR", "function-no-reason")],
        )

    def test_component_subflow_matches_ignoring_ids_xy_and_order(self) -> None:
        lib_sf = {
            "id": "lib_sf",
            "type": "subflow",
            "name": "hold-press",
            "info": "Library docs",
            "in": [{"x": 40, "y": 80, "wires": [{"id": "lib_fn"}]}],
            "out": [{"x": 400, "y": 80, "wires": [{"id": "lib_chg", "port": 0}]}],
            "status": {"x": 400, "y": 140, "wires": [{"id": "lib_fn", "port": 1}]},
            "env": [{"name": "HOLD_MS", "type": "num", "value": "600"}],
            "meta": {"version": "1.0.0", "desc": "Library description"},
        }
        lib_fn = {
            "id": "lib_fn",
            "type": "function",
            "z": "lib_sf",
            "name": "State",
            "info": "Tracks press",
            "func": "return [msg, null];",
            "outputs": 2,
            "libs": [],
            "x": 160,
            "y": 80,
            "wires": [["lib_chg"], []],
        }
        lib_chg = {
            "id": "lib_chg",
            "type": "change",
            "z": "lib_sf",
            "name": "Tag",
            "rules": [{"t": "set", "p": "topic", "pt": "msg", "to": "tap", "tot": "str"}],
            "x": 280,
            "y": 80,
            "wires": [[]],
        }
        components = {"hold-press": (lib_sf, [lib_fn, lib_chg])}

        site_sf = {
            "id": "site_sf_99",
            "type": "subflow",
            "name": "hold-press",
            "info": "Site copy",
            "in": [{"x": 10, "y": 20, "wires": [{"id": "site_fn"}]}],
            "out": [{"x": 900, "y": 20, "wires": [{"id": "site_chg", "port": 0}]}],
            "status": {"x": 900, "y": 200, "wires": [{"id": "site_fn", "port": 1}]},
            "env": [{"name": "HOLD_MS", "type": "num", "value": "600"}],
            "meta": {"version": "1.0.0"},
        }
        site_chg = {
            "id": "site_chg",
            "type": "change",
            "z": "site_sf_99",
            "name": "Tag",
            "rules": [{"t": "set", "p": "topic", "pt": "msg", "to": "tap", "tot": "str"}],
            "x": 500,
            "y": 200,
            "wires": [[]],
        }
        site_fn = {
            "id": "site_fn",
            "type": "function",
            "z": "site_sf_99",
            "name": "State",
            "info": "Tracks press",
            "func": "return [msg, null];",
            "outputs": 2,
            "x": 120,
            "y": 200,
            "wires": [["site_chg"], []],
        }
        inst = _node("hp1", "subflow:site_sf_99", x=200, y=80, wires=[[]])
        flow = [site_sf, site_chg, site_fn, *_wrap_group(inst)]
        self.assertEqual(validate_flow.validate_flow(flow, components=components), [])

    def test_component_version_drift_warns_and_content_drift_errors(self) -> None:
        lib_sf = {
            "id": "lib_sf",
            "type": "subflow",
            "name": "hold-press",
            "in": [{"x": 40, "y": 80, "wires": [{"id": "lib_fn"}]}],
            "out": [{"x": 300, "y": 80, "wires": [{"id": "lib_fn", "port": 0}]}],
            "env": [{"name": "HOLD_MS", "type": "num", "value": "600"}],
            "meta": {"version": "1.1.0"},
        }
        lib_fn = {
            "id": "lib_fn",
            "type": "function",
            "z": "lib_sf",
            "name": "State",
            "info": "Tracks press",
            "func": "return msg;",
            "outputs": 1,
            "libs": [],
            "x": 160,
            "y": 80,
            "wires": [[]],
        }
        components = {"hold-press": (lib_sf, [lib_fn])}

        # Different version -> WARN with exact message, no content error
        older_sf = {**lib_sf, "id": "s1", "meta": {"version": "1.0.0"}}
        older_fn = {**lib_fn, "id": "f1", "z": "s1", "func": "return null;"}
        findings_ver = validate_flow.validate_flow(
            [older_sf, older_fn, *_wrap_group(_node("hp1", "subflow:s1", x=200, y=80, wires=[[]]))],
            components=components,
        )
        self.assertEqual([f.level for f in findings_ver], ["WARN"])
        self.assertEqual(findings_ver[0].code, "component-version-drift")
        self.assertEqual(findings_ver[0].message, "site uses hold-press 1.0.0, library has 1.1.0")

        # Same version, different func / env / outputs / wires -> ERROR
        for label, sf_patch, fn_patch in (
            ("func", {}, {"func": "return null;"}),
            ("outputs", {}, {"outputs": 2, "wires": [[], []]}),
            ("libs", {}, {"libs": [{"var": "fs", "module": "fs"}]}),
            ("env", {"env": [{"name": "HOLD_MS", "type": "num", "value": "800"}]}, {}),
            ("wires", {"out": [{"x": 300, "y": 80, "wires": []}]}, {}),
        ):
            with self.subTest(case=label):
                mod_sf = {**lib_sf, "id": "s2", **sf_patch}
                mod_fn = {**lib_fn, "id": "f2", "z": "s2", **fn_patch}
                findings_mod = validate_flow.validate_flow(
                    [mod_sf, mod_fn, *_wrap_group(_node("hp2", "subflow:s2", x=200, y=80, wires=[[]]))],
                    components=components,
                )
                self.assertEqual([f.code for f in findings_mod], ["component-content-drift"])
                self.assertEqual(findings_mod[0].level, "ERROR")

    def test_cli_components_dir_skips_package_json_and_missing_dir_exits_2(self) -> None:
        lib_sf = {
            "id": "lib_sf",
            "type": "subflow",
            "name": "hold-press",
            "in": [{"x": 40, "y": 80, "wires": [{"id": "lib_fn"}]}],
            "out": [{"x": 300, "y": 80, "wires": [{"id": "lib_fn", "port": 0}]}],
            "env": [{"name": "HOLD_MS", "type": "num", "value": "600"}],
            "meta": {"version": "1.0.0"},
        }
        lib_fn = {
            "id": "lib_fn",
            "type": "function",
            "z": "lib_sf",
            "name": "State",
            "info": "Tracks press",
            "func": "return msg;",
            "outputs": 1,
            "libs": [],
            "x": 160,
            "y": 80,
            "wires": [[]],
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            comp_dir = Path(tmpdir) / "components"
            comp_dir.mkdir()
            (comp_dir / "package.json").write_text('{"name": "components", "private": true}', encoding="utf-8")
            (comp_dir / "hold-press.json").write_text(json.dumps([lib_sf, lib_fn]), encoding="utf-8")
            flow_path = Path(tmpdir) / "flow.json"
            flow_path.write_text(
                json.dumps([lib_sf, lib_fn, *_wrap_group(_node("hp1", "subflow:lib_sf", x=200, y=80, wires=[[]]))]),
                encoding="utf-8",
            )
            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = validate_flow.main(["--components", str(comp_dir), str(flow_path)])
            self.assertEqual(code, 0)
            self.assertIn("Summary: 0 error(s), 0 warning(s)", stdout.getvalue())

            stdout2, stderr2 = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout2), contextlib.redirect_stderr(stderr2):
                code2 = validate_flow.main(["--components", str(Path(tmpdir) / "missing"), str(flow_path)])
            self.assertEqual(code2, 2)

    def test_large_component_function_requires_spec_file(self) -> None:
        lib_sf = {
            "id": "big_sf",
            "type": "subflow",
            "name": "big-ui",
            "in": [{"x": 40, "y": 80, "wires": [{"id": "big_fn"}]}],
            "out": [{"x": 300, "y": 80, "wires": [{"id": "big_fn", "port": 0}]}],
            "env": [],
            "meta": {"version": "1.0.0"},
        }
        large_func = "\n".join(["// line"] * (validate_flow.LARGE_COMPONENT_FUNCTION_LINES + 1) + ["return msg;"])
        lib_fn = {
            "id": "big_fn",
            "type": "function",
            "z": "big_sf",
            "name": "Big UI state machine",
            "info": "Handles state",
            "func": large_func,
            "outputs": 1,
            "libs": [],
            "x": 160,
            "y": 80,
            "wires": [[]],
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            comp_dir = Path(tmpdir) / "components"
            comp_dir.mkdir()
            comp_path = comp_dir / "big-ui.json"
            comp_path.write_text(json.dumps([lib_sf, lib_fn]), encoding="utf-8")

            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = validate_flow.main(["--json", "--components", str(comp_dir), str(comp_path)])
            self.assertEqual(code, 1)
            payload = json.loads(stdout.getvalue())
            self.assertEqual([e["code"] for e in payload["errors"]], ["component-missing-spec"])

            # A matching site flow outside components/ does not trigger component-missing-spec.
            site_path = Path(tmpdir) / "site.json"
            site_path.write_text(
                json.dumps([lib_sf, lib_fn, *_wrap_group(_node("ui1", "subflow:big_sf", x=200, y=80, wires=[[]]))]),
                encoding="utf-8",
            )
            stdout_site, stderr_site = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout_site), contextlib.redirect_stderr(stderr_site):
                code_site = validate_flow.main(["--json", "--components", str(comp_dir), str(site_path)])
            self.assertEqual(code_site, 0)
            self.assertEqual(json.loads(stdout_site.getvalue())["errors"], [])

            # Adding test/<name>_spec.js clears the error.
            test_dir = comp_dir / "test"
            test_dir.mkdir()
            (test_dir / "big-ui_spec.js").write_text("", encoding="utf-8")
            stdout_ok, stderr_ok = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout_ok), contextlib.redirect_stderr(stderr_ok):
                code_ok = validate_flow.main(["--components", str(comp_dir), str(comp_path)])
            self.assertEqual(code_ok, 0)
            self.assertIn("Summary: 0 error(s), 0 warning(s)", stdout_ok.getvalue())

            # At or below the threshold, no spec file is required.
            small_fn = {**lib_fn, "func": "\n".join(["// line"] * validate_flow.LARGE_COMPONENT_FUNCTION_LINES)}
            comp_path.write_text(json.dumps([lib_sf, small_fn]), encoding="utf-8")
            (test_dir / "big-ui_spec.js").unlink()
            stdout_small, stderr_small = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout_small), contextlib.redirect_stderr(stderr_small):
                code_small = validate_flow.main(["--json", "--components", str(comp_dir), str(comp_path)])
            self.assertEqual(code_small, 0)
            self.assertEqual(json.loads(stdout_small.getvalue())["errors"], [])

    def test_driver_mode_boundary_links_and_rules(self) -> None:
        link_in = _node("lin1", "link in", name="APO Telnet", links=[], wires=[[]])
        state_out = _node("lout_state", "link out", name="APO State Changed", mode="link", links=[], x=200, y=80)
        flow = _wrap_group(link_in, state_out)
        # Without --driver: unlinked-out error + orphan-in warning
        normal = validate_flow.validate_flow(flow, components={})
        self.assertIn("unlinked-out", {f.code for f in normal})
        self.assertIn("orphan-in", {f.code for f in normal})
        # With --driver: clean
        drv = validate_flow.validate_flow(flow, components={}, driver=True)
        self.assertEqual(drv, [])

        # Non-State Changed unwired link out is still an error in --driver mode
        bad_out = _node("lout_bad", "link out", name="-> APO Poll Now", mode="link", links=[], x=300, y=80)
        drv_bad = validate_flow.validate_flow(_wrap_group(link_in, state_out, bad_out), components={}, driver=True)
        self.assertIn("unlinked-out", {f.code for f in drv_bad})

        # Touch panel node is forbidden in --driver mode
        ui_cmd = _node(
            "ui1",
            "ui command",
            name="Power TP",
            tpId="1",
            path="P1B1",
            buttonType="Button",
            x=300,
            y=80,
            wires=[[]],
        )
        drv_ui = validate_flow.validate_flow(_wrap_group(link_in, state_out, ui_cmd), components={}, driver=True)
        self.assertIn("driver-ui-node", {f.code for f in drv_ui})

        # Multiple tabs forbidden in --driver mode
        two_tabs = [*_wrap_group(link_in, state_out), _tab("tab2", "Extra")]
        drv_tabs = validate_flow.validate_flow(two_tabs, components={}, driver=True)
        self.assertIn("driver-tab-count", {f.code for f in drv_tabs})



REPO_ROOT = TOOLS_DIR.parent
LOCK_EXAMPLE_FLOW = REPO_ROOT / "components" / "examples" / "lock-screen-example.json"
LOCK_EXAMPLE_PANEL = REPO_ROOT / "components" / "examples" / "lock-screen.panel.json"


def _page_buttons(panel: Dict[str, Any], page_id: str) -> List[Dict[str, Any]]:
    page = next(p for p in panel["pages"] if p["tab"]["componentID"] == page_id)
    return [el["button"] for el in page["layout"]["elements"] if el.get("button")]


def _add_flip(panel: Dict[str, Any], page_id: str, target: str, path: str = "") -> None:
    page = next(p for p in panel["pages"] if p["tab"]["componentID"] == page_id)
    page["layout"]["elements"].append({"button": {"path": path, "pageFlipEnabled": True, "pageFlipToId": target}})


class LockGateTests(unittest.TestCase):
    """ADR 0015: a Lock screen's UNLOCK_PAGE opens only with its own PIN."""

    def setUp(self) -> None:
        self.flow = json.loads(LOCK_EXAMPLE_FLOW.read_text(encoding="utf-8"))
        self.panel = json.loads(LOCK_EXAMPLE_PANEL.read_text(encoding="utf-8"))

    def _gate_findings(self) -> List[validate_flow.Finding]:
        tabs = validate_flow._tab_map(self.flow)
        return validate_flow.check_lock_gates(self.flow, [("lock-screen.panel.json", self.panel)], tabs)

    def _env(self, lock_id: str, name: str, value: str) -> None:
        node = next(n for n in self.flow if n.get("id") == lock_id)
        next(e for e in node["env"] if e["name"] == name)["value"] = value

    def test_example_panel_has_no_bypass(self) -> None:
        self.assertEqual(self._gate_findings(), [])

    def test_direct_local_flip_into_protected_page(self) -> None:
        _add_flip(self.panel, "P1", "P2")
        findings = self._gate_findings()
        self.assertEqual([(f.code, f.id) for f in findings], [("lock-page-bypass", "ex_ls_1_lock")])
        self.assertIn("P1 (start page) -> P2 (local flip blank path)", findings[0].message)

    def test_back_on_a_reachable_called_keypad_bypasses_the_outer_lock(self) -> None:
        # Home can now reach keypad 2 (P3); its Back flips to P2, LOCK1's protected Menu.
        _add_flip(self.panel, "P1", "P3")
        findings = self._gate_findings()
        self.assertEqual([(f.code, f.id) for f in findings], [("lock-page-bypass", "ex_ls_1_lock")])
        self.assertIn("P2 (local flip LOCK2_BACK)", findings[0].message)

    def test_another_keypads_pin_must_not_open_this_page(self) -> None:
        # Keypad 2 reachable from Home, and its protected page flips into LOCK1's page.
        _add_flip(self.panel, "P1", "P3")
        for button in _page_buttons(self.panel, "P3"):
            if button.get("path") == "LOCK2_BACK":
                button["pageFlipToId"] = "P3"
        self._env("ex_ls_2_lock", "RETURN_PAGE", "P1")
        for button in _page_buttons(self.panel, "P4"):
            if button.get("path") == "LOCK2_RELOCK":
                button["pageFlipToId"] = "P2"
        findings = self._gate_findings()
        self.assertEqual([f.id for f in findings if f.code == "lock-page-bypass"], ["ex_ls_1_lock"])
        self.assertIn("P4 (LOCK2_PIN unlock)", findings[0].message)

    def test_component_page_change_into_protected_page_counts(self) -> None:
        # A called keypad returns to its caller on Back and on lockout, so it must sit behind that page.
        _add_flip(self.panel, "P1", "P3")
        for button in _page_buttons(self.panel, "P3"):
            if button.get("path") == "LOCK2_BACK":
                button["pageFlipEnabled"] = False
        findings = self._gate_findings()
        self.assertEqual([f.id for f in findings if f.code == "lock-page-bypass"], ["ex_ls_1_lock"])
        # Three wrong PINs on a called keypad also return to its caller.
        self.assertIn("P3 (local flip blank path) -> P2 (LOCK2_PIN lockout)", findings[0].message)

    def test_start_page_is_the_protected_page(self) -> None:
        self._env("ex_ls_1_lock", "UNLOCK_PAGE", "P1")
        findings = self._gate_findings()
        self.assertIn(("lock-page-bypass", "ex_ls_1_lock"), [(f.code, f.id) for f in findings])

    def test_missing_page_and_unresolved_env_warn(self) -> None:
        self._env("ex_ls_1_lock", "UNLOCK_PAGE", "P9")
        self._env("ex_ls_2_lock", "UNLOCK_PAGE", "${NOPE}")
        found = {(f.level, f.code, f.id) for f in self._gate_findings()}
        self.assertEqual(
            found,
            {("WARN", "lock-page-missing", "ex_ls_1_lock"), ("WARN", "lock-env-unresolved", "ex_ls_2_lock")},
        )

    def test_tab_env_reference_is_resolved(self) -> None:
        self._env("ex_ls_1_lock", "UNLOCK_PAGE", "${MENU_PAGE}")
        tab = next(n for n in self.flow if n.get("id") == next(x for x in self.flow if x.get("id") == "ex_ls_1_lock")["z"])
        tab.setdefault("env", []).append({"name": "MENU_PAGE", "value": "P2", "type": "str"})
        _add_flip(self.panel, "P1", "P2")
        self.assertEqual([f.code for f in self._gate_findings()], ["lock-page-bypass"])

    def test_cli_loads_panel_source_beside_manifest(self) -> None:
        _add_flip(self.panel, "P1", "P2")
        with tempfile.TemporaryDirectory() as tmpdir:
            flow_path = Path(tmpdir) / "flow.json"
            manifest = Path(tmpdir) / "lock.json"
            flow_path.write_text(json.dumps(self.flow), encoding="utf-8")
            manifest.write_text((REPO_ROOT / "components" / "examples" / "lock-screen.json").read_text(encoding="utf-8"), encoding="utf-8")
            (Path(tmpdir) / "lock.panel.json").write_text(json.dumps(self.panel), encoding="utf-8")
            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = validate_flow.main([str(flow_path), "--panel", str(manifest)])
            self.assertEqual(code, 1, stdout.getvalue())
            self.assertIn("lock-page-bypass", validate_flow.format_json(
                validate_flow.check_lock_gates(self.flow, [("lock.panel.json", self.panel)], validate_flow._tab_map(self.flow))
            ))
            self.assertIn("opens without this keypad's PIN", stdout.getvalue())


def _panel_source_with_buttons(tp_id: str, *pages: List[Dict[str, Any]]) -> Tuple[str, Dict[str, Any]]:
    return (
        "test.panel.json",
        {
            "device": {"tpID": tp_id},
            "pages": [
                {
                    "tab": {"componentID": f"P{idx}"},
                    "layout": {"elements": [{"button": b} for b in buttons]},
                }
                for idx, buttons in enumerate(pages, 1)
            ],
        },
    )


class PanelRoleAndDriverLinkTests(unittest.TestCase):
    def test_display_only_feedback_no_command_allowed_but_interactive_still_warns(self) -> None:
        flow = _wrap_group(
            _node("fb_disp", "ui feedback", x=100, y=80, tpId="1", path="LOCK1_PIN", wires=[]),
            _node("fb_flip", "ui feedback", x=100, y=130, tpId="1", path="NAV_FLIP", wires=[]),
            _node("fb_btn", "ui feedback", x=100, y=180, tpId="1", path="REAL_BTN", wires=[]),
        )
        source = _panel_source_with_buttons(
            "1",
            [
                {"path": "LOCK1_PIN", "showPressedState": False, "pageFlipEnabled": False, "pageFlipToId": ""},
                {"path": "NAV_FLIP", "showPressedState": True, "pageFlipEnabled": True, "pageFlipToId": "P2"},
                {"path": "REAL_BTN", "showPressedState": True, "pageFlipEnabled": False, "pageFlipToId": ""},
            ],
        )
        findings = validate_flow.validate_flow(flow, components={}, panel_sources=[source])
        warned = {f.id for f in findings if f.code == "feedback-no-command"}
        self.assertEqual(warned, {"fb_flip", "fb_btn"})

    def test_decorative_and_local_flip_unused_allowed_but_interactive_and_mixed_still_warn(self) -> None:
        flow = _wrap_group(
            _node("uic_ok", "ui command", x=100, y=80, tpId="1", path="USED_BTN", buttonType="Button", eventType="push", outputs=1, wires=[[]]),
        )
        panels = {
            "1": {
                "USED_BTN": {"type": "Button", "statuses": [1]},
                "DECOR": {"type": "Button", "statuses": [1]},
                "FLIP": {"type": "Button", "statuses": [1]},
                "MISSING_CMD": {"type": "Button", "statuses": [1]},
                "MIXED": {"type": "Button", "statuses": [1]},
                "MANIFEST_ONLY": {"type": "Button", "statuses": [1]},
            }
        }
        source = _panel_source_with_buttons(
            "1",
            [
                {"path": "USED_BTN", "showPressedState": True, "pageFlipEnabled": False, "pageFlipToId": ""},
                {"path": "DECOR", "showPressedState": False, "pageFlipEnabled": False, "pageFlipToId": ""},
                {"path": "FLIP", "showPressedState": True, "pageFlipEnabled": True, "pageFlipToId": "P2"},
                {"path": "MISSING_CMD", "showPressedState": True, "pageFlipEnabled": False, "pageFlipToId": ""},
                {"path": "MIXED", "showPressedState": False, "pageFlipEnabled": False, "pageFlipToId": ""},
            ],
            [
                {"path": "MIXED", "showPressedState": True, "pageFlipEnabled": False, "pageFlipToId": ""},
            ],
        )
        findings = validate_flow.validate_flow(flow, panels=panels, components={}, panel_sources=[source])
        unused = {f.id for f in findings if f.code == "panel-path-unused"}
        self.assertEqual(unused, {"MISSING_CMD", "MIXED", "MANIFEST_ONLY"})

    def test_flip_without_target_or_missing_flags_still_warns(self) -> None:
        flow = _wrap_group()
        panels = {
            "1": {
                "EMPTY_TARGET": {"type": "Button", "statuses": [1]},
                "NO_FLAGS": {"type": "Button", "statuses": [1]},
            }
        }
        source = _panel_source_with_buttons(
            "1",
            [
                {"path": "EMPTY_TARGET", "showPressedState": True, "pageFlipEnabled": True, "pageFlipToId": ""},
                {"path": "NO_FLAGS"},
            ],
        )
        findings = validate_flow.validate_flow(flow, panels=panels, components={}, panel_sources=[source])
        unused = {f.id for f in findings if f.code == "panel-path-unused"}
        self.assertEqual(unused, {"EMPTY_TARGET", "NO_FLAGS"})

    def test_documented_driver_link_in_allowed_but_undocumented_and_room_still_warn(self) -> None:
        drv_info = (
            "Driver version: 1.0.0\n\n"
            "**Link contract**\n"
            "- **Link in `NHD: USB n -> input`:** `msg.usb`, `msg.input`.\n"
            "- **Link out `-> NHD State Changed`:** emits state updates.\n\n"
            "**State (`global.nhd`):** `{ online }`.\n"
            "- Link in `NOT IN CONTRACT` should not be allowed after another section."
        )
        room_info = (
            "Room tab.\n\n"
            "**Link contract**\n"
            "- **Link in `ROOM_ORPHAN`:** mentioned here without Driver version."
        )
        flow = [
            {"id": "t_drv", "type": "tab", "label": "NHD Driver", "info": drv_info},
            {"id": "g_drv", "type": "group", "z": "t_drv", "name": "Driver", "x": 10, "y": 10, "w": 300, "h": 200},
            {"id": "c_drv", "type": "comment", "z": "t_drv", "g": "g_drv", "name": "Driver links", "x": 120, "y": 40, "wires": []},
            {"id": "li_doc", "type": "link in", "z": "t_drv", "g": "g_drv", "name": "NHD: USB n -> input", "x": 80, "y": 100, "links": [], "wires": [[]]},
            {"id": "li_undoc", "type": "link in", "z": "t_drv", "g": "g_drv", "name": "Internal Orphan", "x": 80, "y": 140, "links": [], "wires": [[]]},
            {"id": "li_after", "type": "link in", "z": "t_drv", "g": "g_drv", "name": "NOT IN CONTRACT", "x": 80, "y": 180, "links": [], "wires": [[]]},
            {"id": "t_room", "type": "tab", "label": "Room", "info": room_info},
            {"id": "g_room", "type": "group", "z": "t_room", "name": "Room", "x": 10, "y": 10, "w": 300, "h": 140},
            {"id": "c_room", "type": "comment", "z": "t_room", "g": "g_room", "name": "Room links", "x": 120, "y": 40, "wires": []},
            {"id": "li_room", "type": "link in", "z": "t_room", "g": "g_room", "name": "ROOM_ORPHAN", "x": 80, "y": 100, "links": [], "wires": [[]]},
        ]
        findings = validate_flow.validate_flow(flow, components={})
        orphans = {f.id for f in findings if f.code == "orphan-in"}
        self.assertEqual(orphans, {"li_undoc", "li_after", "li_room"})


if __name__ == "__main__":
    unittest.main()
