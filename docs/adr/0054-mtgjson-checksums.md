---
status: accepted
date: Oct 29, 2026
---

# MTGJSON downloads are checked against their checksums

Every file downloaded from MTGJSON is checked against the `.sha256` checksum MTGJSON publishes beside it; a file that doesn't match is downloaded again, and if it still doesn't match the run fails, so a broken or partial download changes nothing (built in M3, PR #18; confirmed Oct 29)

**Why:** the decision gives its own reason; nothing else in the repo or its PRs records one.
