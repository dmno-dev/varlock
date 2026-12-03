---
varlock: patch
---

Skip schema keys whose generated C# property name would clash with `Load`, `SensitiveKeys`, `DecryptBlob`, or inherited `object` members, so the emitted class compiles.
