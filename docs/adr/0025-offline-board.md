# Open layout files on their own board

**Status** Accepted

## Context

The Go60 has 60 keys, two trackpads and its own LED chain. Opening its file on
the Glove80 template can reject a valid key, assign a light to a different
key or lose the pointing settings when the file is saved.

## Decision

When opening a file from the start screen, read the TOML matrix dimensions
with `smol-toml` to select the lighting topology before the Rust converter
resolves key and zone selectors. Omitted dimensions retain the converter's
Glove80 defaults. MoErgo JSON carries no lighting selectors, so the converter
can read it directly. Use the resulting snapshot's matrix to select the
offline session, including its layout, capabilities and pointing devices.

## Consequences

A file opens on its source board. A new layout still starts on a Glove80.
Import into a connected board keeps the existing transfer and review path.
The Rust converter remains responsible for validation and export.
