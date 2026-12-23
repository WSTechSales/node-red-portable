# AV room control on SYN-CTL

Node-RED flows that control WyreStorm AV devices from a Synergy touch panel, built and tested locally, then imported into a SYN-CTL controller.

## Hardware and runtime

**SYN-CTL**:
The WyreStorm controller that runs Node-RED in production and receives each **Site flow** by `Import > Replace`.

**Project**:
A Node-RED project on a **SYN-CTL**: a named set of flows with its own history, one of which is active and running.
_Avoid_: workspace

**Bench controller**:
A **SYN-CTL** and its touch panel, used for testing, not a room in use, which its **Site** marks as ones an agent may deploy to (flows) and push to (the `.wtp`) without asking.
_Avoid_: test controller, lab unit

**Touch panel**:
The Synergy touch panel (for example SYN-TP10-B) whose `.wtp` design defines the **Panel paths** a flow drives.
_Avoid_: Synergy (on its own; it also names Synergy Designer)

**Synergy Designer**:
WyreStorm's desktop app for designing and previewing `.wtp` panel files; a **Panel push** goes through its local HTTP API.
_Avoid_: TouchApp, TP-DESIGNER (names the plugin and `touch-ctl-cli` use, and "TouchApp" also names the app on the panel)

**Panel push**:
Sending a site's built `.wtp` to its **Touch panel** through **Synergy Designer** (`runtime/nr panel push`).
_Avoid_: deploy (reserved for flows), upload

**Stand-in**:
The local palette and `/panel-standin/` page that fake the **Touch panel** for development, registering the vendor's `ui command` and `ui feedback` node types.
_Avoid_: mock panel, fake panel

**Vendor tools**:
WyreStorm's plugin, `touch-ctl-cli`, **Synergy Designer** installer, and internal manuals, fetched from the private vendor release against `vendor/assets.tsv` and read or run from an unpacked copy, never installed as an agent plugin.

**Setup wizard**:
The `/setup-wizard/` page that probes an NHD-CTL, sets the NHD **Device tab**'s env vars, and deploys the stored **Control driver**.
_Avoid_: generator, configurator

**Simulator**:
A local fake **Device** running inside the container on a loopback address with the device's real port, chosen by a simulator profile; not trusted for timing.

## Devices and connections

**Device**:
One controlled unit with its own **Prefix**, **Device tab**, connection and `global.<prefix>` state object (NetworkHD, APO, Kodi).

**Prefix**:
The short uppercase code for a **Device** (`NHD`, `APO`, `KODI`) used in its node names, env vars and state key.

**Endpoint**:
A NetworkHD TX, RX or TRX unit, addressed in flows by **Endpoint number**.
_Avoid_: software endpoint (Kodi is a **Device**)

**Alias**:
An **Endpoint**'s name set in NetworkHD Console, learned at runtime by **Discovery**.
_Avoid_: hostname (that is the endpoint's network hostname)

**Endpoint number**:
The convention-based identifier `IN<n>`, `OUT<n>` or `USB<n>` that **Room tabs** use instead of an **Alias**.

**Discovery**:
The NHD tab's runtime step that maps each **Endpoint number** to its **Alias**.

**Zone**:
A NetworkHD Console display group: a named, ordered set of decoders, learned by **Discovery**. Decoders that belong to a **Video wall** are left out of zones on the panel (ADR 0025).
_Avoid_: room, group (on its own)

**Telnet**:
The name used in a **Device**'s link in and `tcp request` node; the transport is raw TCP on the device's Telnet port.

**Pace**:
The fixed rate at which a **Device**'s command queue releases commands.

**Poll pace**:
The spacing between the GETs within one **Poll**.

## State and feedback

**Online**:
A **Device** is online while it answers; set and cleared only by its **Watchdog**.
_Avoid_: connected

**Connection status**:
The `<PREFIX> connection status` node's report of immediate socket loss; it feeds the **Watchdog** (`msg.topic = "socket lost"`) and never sets a **Device** back **Online** itself.

**Poll**:
The periodic cycle of GETs that refreshes a **Device**'s state.
_Avoid_: re-sync

**Re-query**:
A GET sent after a reply that changes many things, instead of parsing that reply.

**Recompute**:
Rebuilding **Panel feedback** from `global.<prefix>` state, for example after deploy or reconnect.
_Avoid_: refresh

**Panel feedback**:
The `ui feedback` messages that set what a **Touch panel** button shows, carrying every field it displays (replace semantics).
_Avoid_: button feedback

**Panel status**:
One of a button's allowed status IDs in the **Panel manifest**.
_Avoid_: status (on its own)

**Offline fan-out**:
Sending `"offline"` for each of a **Device**'s state keys on a page, so its buttons drop to their inactive **Panel status**.

## Panel

**Panel source**:
The committed `sites/<site>/panels/<panel>.panel.json`: a **Touch panel** design (decrypted `.wtp`) with its SYN-CTL address and login blanked, from which the **Panel manifest** is generated.
_Avoid_: panel file, wtp (the encrypted `.wtp` is a build output and is never committed)

**Panel manifest**:
The `sites/<site>/panels/<panel>.json` file mapping `tpId` to buttons, **Panel paths** and **Panel status** IDs, generated from the **Panel source** (hand-written only before a source exists).

**Panel path**:
A button or slider's address on the **Touch panel** (for example `P1B1`, `KODI_UP`, `LOCK1_RELOCK`, `P3_MODE_DISP`, or legacy `BTN2-5`), frozen by the panel design. New panel designs assign a unique non-empty **Panel path** to every button (including decorative and **Local page flip** buttons) so the SYN-TP10-B does not draw a highlighted outline. Each copy of a repeated reusable **Component** numbers its scope (`LOCK1_`, `LOCK2_`). Synergy Designer calls this field *Component ID* (`button.path` on controls; `tab.componentID` on **Page**s).
_Avoid_: path (on its own)

**Page**:
A **Touch panel** page (Home, Displays, Video Wall); static pages use one **Expect → confirm** instance for optimistic feedback, while self-contained dynamic UI **Component**s (`nhd-matrix-ui`, `nhd-videowall-ui`) own their own timed pending state.

**Local page flip**:
A **Touch panel** button that changes **Page** on the panel itself. With a non-blank **Panel path** its Push also reaches the flow.
_Avoid_: navigation (on its own)

**Page change**:
A **Page** sent by the flow in **Panel feedback**, the only way to open a page protected by a **Lock screen**.
_Avoid_: navigation (on its own)

## Video walls

**Video wall**:
An array of displays, each fed by an NHD decoder, that NetworkHD Console names (`OfficeVW`) so it can be recalled as one screen. A flow names it with `msg.wall`; wall names must not contain `-`. Decoders reported in `vw get` `Row n:` lines belong to that **Video wall**, stay off standard output routing, and act as individual screens when a Split **Scene** has no **Logical screen**s.
_Avoid_: display array

**Scene**:
A standard video wall layout saved in NetworkHD Console (`Splitmode`, `Combined`), activated per **Video wall** with `scene active`.
_Avoid_: preset

**Wall-in-wall scene (wscene)**:
A scene of a **Video wall** that holds free **Window**s opened and moved at runtime (`wscene2`), as opposed to a standard **Scene**.

**Logical screen**:
A named group of decoders inside a standard **Scene** that shows one source as a single picture (`Combined_TopTwo`); its source changes live with `vw change` and resets when the **Scene** is activated again.

**Window**:
A named rectangle, in displays, that shows one source on a **Wall-in-wall scene**; it exists only from `window open` until `window close` or the next wscene activation. Window positions are zero-indexed.

## Flow structure

**Site**:
One job's folder under `sites/`, holding its **Site flow**, **Panel manifest**s and notes.

**Site flow**:
The single importable flow file for a **Site**, embedding every **Component** it uses.

**Device tab**:
A reusable tab holding one **Device**'s connection, parsing, state and commands, with no site-specific values.

**Control driver**:
A ready-to-load **Device tab** for one product, with its **Component**s embedded, that works on a **SYN-CTL** after setting only its env vars.
_Avoid_: driver (on its own), plugin

**Reference driver**:
The **Control driver** every other driver is measured against; it meets the Reference Driver Checklist in `drivers/README.md`. Today that is the NHD-CTL-PROv2 driver (`nhd-ctl`).
_Avoid_: reference flow, reference build

**Reference site**:
The **Site** that shows the **Reference driver** working behind a real **Touch panel**, with a generated **Device tab** and the **Lock screen**. Today that is lock-demo. It is not the example for multi-device room modes, which is E4 Boston.
_Avoid_: reference room, reference flow

**Scope**:
The `## Scope` section of a **Control driver**, **Component** or **Reference site** README: its **In**, **Out** and **Non-goals** lists and its exit criteria (ADR 0024).
_Avoid_: roadmap, parity

**Finished**:
Every **In** item of a **Scope** is built and its exit criteria pass. A finished artifact takes only bug fixes, hardware **Quirks**, API revisions and regeneration (ADR 0024).
_Avoid_: done (for a queue item, which is a different thing)

**Bench tag**:
An annotated git tag, `bench-YYYY-MM-DD`, on the exact commit whose **Page**s all passed a recorded session on the **Bench controller**. The newest one is the stable version.
_Avoid_: release, stable branch

**Room tab**:
The site-specific tab (`AV Room Control`) holding modes, **Panel** wiring and site values in env vars.

**Component**:
A versioned subflow in `components/`, the only place `function` nodes are allowed.

**Hold-press**:
The **Component** that turns a button's push and release into tap, hold and released-after-hold.

**Lock screen**:
The **Component** and **Touch panel** keypad that require a four-digit PIN (`0`–`9`) to open a protected **Page**. Each keypad has its own numbered **Panel paths**, entry, unlocked session (`LOCK<n>_OPEN` skips the keypad until `LOCK<n>_RELOCK`), strikes (wrong PINs counted toward **Lockout**) and **Lockout**. In home mode the keypad is the starting page. In called mode Back and Lock return to the calling page.

**Lockout**:
The timed period after too many wrong PINs on one **Lock screen** keypad, during which its keys are ignored and it counts down.
_Avoid_: cooldown

**Expect → confirm**:
The **Component** that shows a press immediately and confirms it against device state, re-polling on timeout.
_Avoid_: held feedback

**Watchdog**:
The **Component** that marks a **Device** offline after reply silence and back **Online** when replies return.

**Quirk**:
A field-tested deviation from a **Device**'s API or from the documented behaviour of the **SYN-CTL** or **Touch panel**, recorded in the style guide's quirks table; it overrides the API only once confirmed on hardware.
