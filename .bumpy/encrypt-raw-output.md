---
varlock: minor
---

`varlock encrypt` now writes only the encrypted `varlock(...)` value to stdout (prompts and status messages go to stderr), so its output can be captured or appended to a file. Add `--key NAME` to output `NAME=varlock(...)`.
