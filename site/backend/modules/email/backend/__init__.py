"""Email-sync module backend (ADR-0056, EMAIL-00 F2a spine).

The provider-agnostic SPINE: an `EmailProvider` seam, a one-way outbound mirror to the
tenant's ESP (the ESP is the audience of record; the local consent row is written first
and durably, so a consented signup survives an unreachable ESP — ADR-0056 §2), a consent
proof record, a bounded-retry mirror-job state machine, and per-tenant ESP credential
custody. NO real ESP adapter lives here — Kit (F2b) and Mailchimp (F2c) are separate
slices gated on John's credential call; a test-double provider (`testdouble.py`) is the
F2a proof that the seam is complete.

Dependency posture (ADR-0054): email-sync is the SOFT target the `contacts` primitive
enhances — contacts is *better with* email present, unbroken without it. This module
therefore owns NO contacts table (contacts is a sibling primitive); it owns the mirror
consent record + the outbound job, and exposes `mirror.enqueue_mirror()` as the seam a
contacts consumer calls AFTER its own durable write.
"""
