"""Tests for drivers/networkhd/nhd-ctl/generate.py reproducibility and validation."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent.parent
DRIVER_DIR = Path(__file__).resolve().parent
BASE_DRIVER = DRIVER_DIR / "nhd-ctl.json"

sys.path.insert(0, str(DRIVER_DIR))
sys.path.insert(0, str(REPO_ROOT / "tools"))

import generate  # noqa: E402
import validate_flow  # noqa: E402


class GenerateDriverTests(unittest.TestCase):
    def test_reference_driver_jsonata_fits_in_200_characters(self) -> None:
        for node in json.loads(BASE_DRIVER.read_text(encoding="utf-8")):
            if node["type"] not in ("change", "switch"):
                continue
            with self.subTest(node=node.get("name"), id=node["id"]):
                if node.get("propertyType") == "jsonata":
                    self.assertLessEqual(len(node["property"]), 200)
                for index, rule in enumerate(node["rules"], 1):
                    for field in ("to", "from", "v", "v2"):
                        if rule.get(field + "t") == "jsonata" or (
                            field == "v" and rule["t"] == "jsonata_exp"
                        ):
                            self.assertLessEqual(len(rule[field]), 200, f"rule {index} {field}")

    def test_regenerating_baseline_is_byte_identical_and_idempotent(self) -> None:
        committed_bytes = BASE_DRIVER.read_bytes()
        with tempfile.TemporaryDirectory() as tmpdir:
            first = Path(tmpdir) / "run1.json"
            second = Path(tmpdir) / "run2.json"
            subprocess.run(
                [
                    sys.executable,
                    str(DRIVER_DIR / "generate.py"),
                    "--inputs", "2",
                    "--outputs", "2",
                    "--usb", "1",
                    "--out", str(first),
                ],
                check=True,
            )
            self.assertEqual(first.read_bytes(), committed_bytes)

            # Feed run 1's output back into generate.py directly
            run2_flow = generate.generate_driver(2, 2, 1, base_path=first)
            second.write_text(json.dumps(run2_flow, indent=4, ensure_ascii=True) + "\n", encoding="utf-8")
            self.assertEqual(second.read_bytes(), first.read_bytes())

    def test_sized_generation_is_idempotent_and_validator_clean(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            first = Path(tmpdir) / "nhd-2x5.json"
            second = Path(tmpdir) / "nhd-2x5-run2.json"

            run1_flow = generate.generate_driver(2, 5, 0, base_path=BASE_DRIVER)
            first.write_text(json.dumps(run1_flow, indent=4, ensure_ascii=True) + "\n", encoding="utf-8")

            run2_flow = generate.generate_driver(2, 5, 0, base_path=first)
            second.write_text(json.dumps(run2_flow, indent=4, ensure_ascii=True) + "\n", encoding="utf-8")
            self.assertEqual(second.read_bytes(), first.read_bytes())

            findings = validate_flow.validate_flow(run1_flow, driver=True)
            self.assertEqual(findings, [])


if __name__ == "__main__":
    unittest.main()
