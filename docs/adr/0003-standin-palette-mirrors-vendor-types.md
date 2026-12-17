# The stand-in palette mirrors the vendor node types

Local development uses `palette/node-red-panel-standin`, which registers exactly the vendor's `ui command` and `ui feedback` type names and fields but contains none of the vendor's code. Flows built locally then import unchanged into a SYN-CTL controller. The cost is that the stand-in must follow the vendor's node shape (including the synthetic `msg.websocket`), and any vendor change to those fields means updating the stand-in, not the flows.
