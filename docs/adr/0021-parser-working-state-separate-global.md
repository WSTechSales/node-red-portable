# Parser working state lives in a separate `global.<prefix>_parser` object

Multi-line device replies (`vw get`, `scene get`, `wscene2 get`, `matrix ... get`, `config get name`) arrive as separate TCP line messages. Their parsers need cursors (which section is open, which wall or logical screen the next `Row n:` belongs to) and staging buffers so a poll publishes only when the reply finishes.

Those working fields used to live inside `global.nhd` (`_vwSection`, `_vwCurWall`, `_vwCurLscreen`, `_matrixSection`, `discovered`). Putting them there broke the driver contract: anyone inspecting `global.nhd` saw internal keys, and resetting published lists on a header exposed emptied or half-finished state to room tabs and touch panel components.

## Decision

Store parser and discovery working state in a sibling global object named `global.<prefix>_parser` (for NetworkHD: `global.nhd_parser`), never inside `global.<prefix>` and never in `flow` context.

- **`global.<prefix>`** is the published public contract. Every key in it is documented in the driver README and tab info, holds only completed device state, and contains no underscore-prefixed or staging keys.
- **`global.<prefix>_parser`** holds internal cursors and working state owned by that driver's Parser and Discovery groups (for NHD: `matrixSection`, `vwSection`, `discovered`). Multi-line polls that replace a list or map keep `Route by keyword` free of `jsonata_exp` rules so lines stay strictly FIFO, buffer body lines in core `join` nodes while `global.<prefix>_parser.vwSection` is open, and commit to `global.<prefix>` only when the reply ends (for `scene get`, `wscene2 get` and `vw get`, on the blank-line end; for `config get name`, after the 0.5 s quiet timer).
- **Multiple units:** renaming the device prefix renames both objects together (`nhd` / `nhd_parser` -> `nhd2` / `nhd2_parser`).
- **Room tabs and components** never read `global.<prefix>_parser`.

## Considered Options

- **Keep underscore-prefixed keys inside `global.<prefix>` (`_vwSection`, etc.):** rejected. Underscore prefixes are only a naming convention; the published object still leaks internal state and mixes cursors with device truth.
- **Use `flow` context for parser state:** rejected. [The style guide](../style-guide.md) reserves `flow` context for legacy button timing only, so tabs never hold device or parser state in `flow` context.
- **Accumulate lines solely on `msg` (core `join` node):** rejected. Lines arrive independently over TCP, and core `join` cannot terminate on a variable-length blank-line protocol boundary without a fixed count or a timeout (which adds latency and risks splitting a reply).
