# Per-output `displayPowerAt` acknowledgement times in `nhd-ctl`

Lessons from Q50 (`drivers/networkhd/nhd-ctl/nhd-ctl.json`, 2.5.1).

## What to keep in mind

1. **Capture `$millis()` before `Only real changes` (`rbe`).** `rbe` suppresses duplicate `nhd.displayPower.out<n>` events on a repeated `on -> on` or `standby -> standby` CEC echo. Store `msg.at = $millis()` and merge `{key: at}` into `global.nhd.displayPowerAt` directly inside `Store nhd.displayPower` (`drv_nhd_046`), which runs before `Known endpoint?` and `rbe`.

2. **Share one `msg.at` value between global state and `-> NHD State Changed`.** Clone `drv_nhd_046`'s output into `Emit nhd.displayPowerAt` (`drv_nhd_dpa_emit`), setting `msg.payload = msg.at` and `msg.topic = "nhd.displayPowerAt." & key` and routing into `Known endpoint?` (`drv_nhd_107`). Both `global.nhd.displayPowerAt["out<n>"]` and the emitted event carry the exact same ms epoch, and unknown aliases still drop cleanly at `Known endpoint?`.

3. **Keep `link in` nodes in `NHD Commands (by number)` free of stale `links` IDs.** `drv_nhd_064` (`NHD: Video source switch input`) carried a dangling `drv_nhd_074` reference while every sibling `link in` in `drv_nhd_002` uses `links: []`. When regenerating a site tab from `generate.py`, filter preserved external links to node IDs that actually exist on other tabs so dangling IDs cannot leak back in.
