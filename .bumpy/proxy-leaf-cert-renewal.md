---
'varlock': patch
---

Fix `varlock proxy` serving expired TLS certs after running for 3 days: per-host certs are now re-minted before they expire, and the session CA now lasts 10 years (like a persisted CA) instead of 3 days
