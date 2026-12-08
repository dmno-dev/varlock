---
"@varlock/bitwarden-plugin": patch
---

bwp() now shares one `bw get item` call across fields of the same item, and runs `bw` calls one at a time on Windows so they no longer collide on the CLI data file
