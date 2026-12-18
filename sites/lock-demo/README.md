# lock-demo

Back to [README](../../README.md). See also [Site template](../_template/README.md).

A demo Site for the touch panel stand-in. The panel opens on Home (P1). Open lock goes to the PIN keypad (P2), and PIN `1234` opens the Routing page (P3), which switches a NetworkHD system with 2 inputs and 5 outputs. Three wrong PINs return to Home.

- `flows/lock-demo.json`: the `NHD-CTL-PROv2 Control` tab (generated, 2 inputs, 5 outputs, no USB) and the `Lock Demo Room` tab.
- `panels/lock-demo.panel.json`: the panel source. `panels/lock-demo.json` is the generated manifest.
- `notes.md`: devices, commands and assumptions.

`env.json` and the `.wtp` files are gitignored. See `sites/_template/README.md` for the build steps.
