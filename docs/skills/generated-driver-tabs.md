# Check a generated NHD tab

Run `just test-generated-tabs` from the repository root. The `generated-tabs` suite in `tests/check.sh` uses the same command. It reads every `sites/*/flows/*.json` and compares the generated tab and its nodes by ID. It needs no container.

Keep the driver's `drv_nhd_tab` ID when embedding the tab. E4 Boston's hand-built tab has the same label and sizing variables but its own IDs. The checker reads `NHD_INPUTS` and `NHD_OUTPUTS` from the tab and the last USB number from the `NHD USB Routing (USB1..USBn)` group. No routing group means zero USB endpoints. Public USB link ins exist even at zero.

For lock-demo, generate a separate file with the command from the failure.

```bash
python3 drivers/networkhd/nhd-ctl/generate.py --inputs 2 --outputs 5 --usb 0 --out /tmp/nhd-2x5.json
```

Replace only the tab and the nodes whose `z` is `drv_nhd_tab` in the site flow. Keep the site's tab env values by name and restore the room's link references on both `link in` and `link out` nodes. Keep the driver's internal links even when a link out also feeds the room. Preserve the room tab and shared subflow definitions. Run `just check` to verify the result.
