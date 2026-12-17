# Device online comes from reply silence and socket loss, owned by the Watchdog

A device is **online** while it answers. The **Watchdog** component is the only owner of online state. It marks the device offline after 60 s without a reply (two poll cycles) or when the connection status node reports socket loss (`msg.topic = "socket lost"`), and it restores online on the next reply. The status node alone never sets a device online or offline, because a half-open TCP connection can stay "connected" while the device is silent, and a reconnected socket proves nothing about the device.

## Amended

The connection status node used to write `false` straight to the Online Parser while only the Watchdog could write `true`. After a socket drop shorter than 60 s the device answered again, but the Watchdog never saw silence, never emitted `Back online`, and the device stayed offline with dark panel buttons. Socket loss now goes into the Watchdog (Watchdog 1.1.0), so one state machine sees both signals and the next reply recovers it.
