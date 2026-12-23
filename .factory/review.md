WyreStorm staff and customers run this kit on Linux, macOS and Windows, with Podman or Docker
(`docs/setup.md`). Linux and macOS use `runtime/nr` in Bash 3.2 or later. Windows uses
`runtime/nr.ps1` through `runtime\nr.cmd`. A failure on any of these can block.

Flows run on a real SYN-CTL and drive real AV hardware. These block too:

- a device command that the vendor API document or a recorded bench result does not support
- a command that can reach a device without the press that should cause it
- a change to `runtime/nr` that `runtime/nr.ps1` also needs and does not get
- a test that was deleted, skipped or loosened so that a change passes
- anything in the shared kit that needs the maintainer's own workspace to work

A page or driver feature marked "not proven on hardware" is not a blocker by itself.
