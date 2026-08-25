## Browser control (chrome-agent-bridge)

You can drive a real Chrome browser through the `cab` CLI (raw CDP, no extension).

- Setup: `cab launch [--headless] [--profile name]` — then `cab goto <url>`, `cab tree`.
- Inspect: `cab tree` (stable `ref_N` per element), `cab find "<text>"`, `cab read`.
- Act: `cab click ref_N`, `cab type ref_N "text"`, `cab press Enter`, `cab see` (screenshot path — read the PNG to look at it).
- Debug: `cab net [filter]`, `cab console`, `cab js "<expr>"`.

Rules: re-run `tree`/`find` after navigation (refs go stale); verify flows with
`screenshot + waitfor` before claiming success; every verb is hard-bounded by
CAB_TIMEOUT so a stuck page cannot hang you; max two retries then change approach.
