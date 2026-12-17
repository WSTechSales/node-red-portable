# One paced tcp request per device

Each device has exactly one core `tcp request` node in the whole workspace, fed through its own paced `delay` queue that never drops messages, and reached only through the `<PREFIX> Telnet` link in. One connection per device with paced commands is what keeps real AV hardware responsive. A WebSocket device (Kodi) follows the same rule with one websocket in/out pair.

## Considered Options

- The vendor plugin's `telnet-session` / `telnet in` / `telnet out` nodes with a global `cmd_queue` drained every 0.1 s: rejected in favor of per-device connections and per-device pacing (see [0009](0009-pacing-proven-on-hardware.md) for how pace is set).
