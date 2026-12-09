# FT-891 firmware study

commit-message-default: auto

- Run `mise run check`. CI and tests must work without firmware or a radio.
- Publish original notes, code and fingerprints only. Keep vendor files, listings, private traces and radio settings out of Git.
- Tie findings to a board and digest; separate manual, stock-binary, CPU-only and on-radio evidence. Follow [Contributing](CONTRIBUTING.md) and [Sources](docs/sources.md).
- Keep C models, H8 simulator observations, verified candidate files and hardware results distinct. Use the 891flash PR's mise H8 binutils. Candidate preparation is local-only and never updates a radio.
