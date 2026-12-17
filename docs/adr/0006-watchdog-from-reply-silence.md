# Device online comes from reply silence, not the TCP status node

A device is **online** while it answers. The **Watchdog** component marks it offline after 60 s without a reply (two poll cycles), and only the Watchdog's `Back online` restores it. The connection status node reports immediate socket loss only, because a half-open TCP connection can stay "connected" while the device is silent.
