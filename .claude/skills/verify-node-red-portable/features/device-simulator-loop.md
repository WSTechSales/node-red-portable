# Device Simulator Loop

## Sub-features
- Listing and starting simulator profiles (`runtime/nr sim profiles`, `runtime/nr sim start`)
- Inspecting simulator protocol logs and state (`runtime/nr sim show`)
- Injecting unsolicited device messages (`runtime/nr sim send`, `runtime/nr sim set`)

## How to get to it (user POV)
Without physical WyreStorm hardware on the LAN, a user starts an in-container simulator matching their device model, deploys their flow pointing at the simulator host, and verifies commands and feedback round-trip.

## Driving it with runtime/nr sim
```bash
./runtime/nr sim profiles
./runtime/nr sim start <profile> <sim-name>
# Drive flow via runtime/nr press ...
./runtime/nr sim show <sim-name>
./runtime/nr state
```
Observable end state: `runtime/nr sim show <sim-name>` logs the expected protocol command from Node-RED, and `runtime/nr state` reflects the simulator's reply.

## Gotchas
- Device simulators are reachable only inside the Node-RED container network, not from the host LAN.
- Simulators model documented replies and selected quirks, not hardware timing; timing changes still require physical hardware testing.
