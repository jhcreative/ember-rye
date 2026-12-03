"""Email-sync ORM — the consent proof record + the outbound mirror job (ADR-0056 §2/§4,
EMAIL-00 AC-3/AC-4). Two module-owned tables, `mod_email_` prefix (own-tables kind).

Security/consent-critical; per the pedagogical-comments standard the why is spelled out.

THE DB-LEVEL CONSENT INVARIANT (AC-4, "no consent record → no mirror"): a mirror job
carries a NOT NULL FK to a consent row. A job therefore CANNOT EXIST without its proof of
consent — the invariant is structural, not app politeness. `enqueue_mirror` writes the
consent row first and the job second in one transaction, so there is no window in which a
job references a missing consent, and no code path that mirrors an address we cannot prove
consented.

THE SPLIT (same as ecom): value-domain CHECK constraints (`consent = true`,
`pending_handoff = true`, the state set) live in the MIGRATION only — they do not
round-trip through the SQLite `create_all` test path — and the invariants they back are
ALSO enforced in the service layer (`mirror.py`), which is where they are exercised on
both paths. The models here declare columns + the FK + indexes.

Naming: `contact_ref` is a durable, OPAQUE string owned by the CONSUMER (ADR-0056 §2) —
the buyer reference at ecom checkout, the submitter at a newsletter signup. This module
never interprets it and never FKs to a table it did not create. The ESP is the audience
of record; these rows are the promise-keeping proof, not a local customer database.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from models import Base


class EmailConsent(Base):
    """One proof-of-consent-to-mirror row (AC-4). Written ONLY when consent is true —
    absence of a row is the absence of consent, never a stored `false` (so there is no
    `consent=false` row to mistake for a denial record). The `consent` column is always
    true and CHECK-pinned so in the migration.

    It captures WHAT the user agreed to (`consent_text` verbatim + `consent_version`),
    WHERE it goes (`provider` + `list_ref` — the subprocessor destination, ADR-0056 §5),
    on WHICH surface (`source_surface`), and WHEN (`occurred_at`, tz-aware UTC). The sync
    OUTCOME is not denormalized here — it lives authoritatively on the 1:1 mirror job
    (`EmailMirrorJob.state`) so the two can never disagree (honest-systems, PQ-5)."""

    __tablename__ = "mod_email_consent"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # Multi-tenant isolation key (ADR-0002). Part of the idempotency digest so two tenants
    # that happen to share a list_ref + email never collide. Supplied server-side by the
    # caller; an instance is one tenant, but the column keeps the boundary explicit.
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    # Durable reference to the contacts-primitive contact (its email today; a contacts id
    # when that sibling primitive lands). The mirror is a projection of a contact that is
    # ALREADY persisted durably — this ties the proof back to it.
    contact_ref: Mapped[str] = mapped_column(String, nullable=False)
    # The address as consented (display form) + its normalized form (lower/trim) used for
    # matching + the idempotency digest.
    email: Mapped[str] = mapped_column(String, nullable=False)
    normalized_email: Mapped[str] = mapped_column(String, nullable=False, index=True)
    # Always true (CHECK in the migration). The row's existence IS the consent.
    consent: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # The exact string shown to the user (GDPR Art. 7 "specific and informed") + a version
    # id so a later wording change is distinguishable in the proof trail (ADR-0056 §5).
    consent_text: Mapped[str] = mapped_column(Text, nullable=False)
    consent_version: Mapped[str] = mapped_column(String, nullable=False)
    # The subprocessor destination this consent authorizes.
    provider: Mapped[str] = mapped_column(String, nullable=False)
    list_ref: Mapped[str] = mapped_column(String, nullable=False)
    # Where the consent was captured (e.g. 'newsletter-block', 'events-booking').
    source_surface: Mapped[str] = mapped_column(String, nullable=False)
    # tz-aware UTC moment of consent.
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EmailConsent {self.id} provider={self.provider!r} list={self.list_ref!r}>"


class EmailMirrorJob(Base):
    """One outbound mirror intent + its bounded-retry state machine (AC-3).

    STATE MACHINE:  pending ──> sent            (ESP accepted, pending confirmation)
                      │  └────> failed          (ESP rejected — permanent)
                      │  └────> dead_letter     (transient failures exhausted the cap)
                      └───────> retrying ──> {sent | failed | dead_letter}

    `state` transitions happen ONLY through `mirror._transition`, which audits each edge.
    Terminal states (`sent`/`failed`/`dead_letter`) EVICT the job from the live-dedupe
    predicate below — the dedupe state is bounded structurally, no separate map (same
    discipline as the ecom capacity reservation, BP-6).

    IDEMPOTENCY (AC-3): `idempotency_key` = a domain-separated HMAC digest of
    (tenant_id, list_ref, normalized_email). A partial UNIQUE index (migration) over it
    WHERE state IN ('pending','retrying') makes a SECOND live job for the same subscriber+
    list unrepresentable while one is in flight; a terminal job drops out of the predicate,
    so a legitimate re-subscribe after terminal is allowed. `id` is the mirror-intent id.

    PENDING HANDOFF (AC-6): `pending_handoff` is always true (CHECK-pinned) — a structural
    record that this primitive only ever hands the ESP an unconfirmed subscriber."""

    __tablename__ = "mod_email_mirror_job"

    # AC-3 dedupe: at most ONE live (pending|retrying) job per subscriber+list. Declared
    # on the MODEL (not migration-only like ecom's replay guard) because THIS index IS the
    # concurrency control — the enqueue TOCTOU fix relies on the DB catching a race loser,
    # so `create_all` (the test path) must build it too, on both dialects, or the
    # concurrent-enqueue proof would have nothing to fire. A terminal job leaves the
    # predicate (bounded dedupe, re-subscribe-after-terminal allowed). Also in the
    # migration for real Alembic deploys.
    __table_args__ = (
        Index(
            "uq_mod_email_job_live_idem",
            "idempotency_key",
            unique=True,
            postgresql_where=text("state IN ('pending','retrying')"),
            sqlite_where=text("state IN ('pending','retrying')"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    # THE CONSENT INVARIANT (AC-4): NOT NULL FK — a job cannot exist without its proof.
    # RESTRICT: a consent proof must not be deletable out from under a job that cites it.
    consent_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("mod_email_consent.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    tenant_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    provider: Mapped[str] = mapped_column(String, nullable=False)
    list_ref: Mapped[str] = mapped_column(String, nullable=False)
    normalized_email: Mapped[str] = mapped_column(String, nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String, nullable=False, index=True)
    pending_handoff: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # The consumer's merge fields, carried to the provider at push time (email02). On the JOB
    # rather than the consent row: merge fields are outbound payload, not part of what the user
    # consented to (ADR-0056 §5 fixes the consent record's fields), so they age out with the
    # job instead of being retained on the consent proof. `{}` (never NULL) so the push path
    # does not branch on None.
    attrs: Mapped[dict[str, str]] = mapped_column(
        JSON, nullable=False, default=dict, server_default=text("'{}'")
    )
    state: Mapped[str] = mapped_column(
        String, nullable=False, default="pending", server_default="pending", index=True
    )
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, nullable=False)
    # Backoff schedule — the next moment this job is due. Event-driven processing reads it;
    # there is NO cron (compute-restraint) — a consumer/trigger re-invokes the processor.
    next_attempt_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # The ESP's reference once it accepts/defers; the last outcome word; the last
    # non-sensitive error class (never a raw body — ADR-0056 §7).
    provider_ref: Mapped[str | None] = mapped_column(String, nullable=True)
    last_result: Mapped[str | None] = mapped_column(String, nullable=True)
    last_error: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=func.now(), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=func.now(),
        onupdate=func.now(),
        server_default=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        return f"<EmailMirrorJob {self.id} state={self.state!r} attempts={self.attempts}>"



class EmailConfig(Base):
    """The site's email settings: WHICH ESP, and which of its lists a signup goes to
    (email03 = the list, email04 = the provider).

    Named columns rather than a key/value bag — typed, checkable, and visible in a schema diff, so
    the next setting cannot arrive without a migration and a review. NULL is meaningful on BOTH:
    signup refuses honestly rather than mirroring to some default list at some default provider.

    THE TWO COLUMNS MOVE TOGETHER (EMAIL-F2d). A `default_list_ref` only means anything relative
    to a `provider` — a Kit form id is not an address at Mailchimp, it is a *different, possibly
    valid* id there. So changing the provider CLEARS the list (enforced in the router's write
    path) and the owner re-picks. Storing a list without its provider would be the shape that
    silently mails a client's subscribers to the wrong audience.

    In-flight mirror jobs are unaffected by a switch: `EmailMirrorJob.provider` and `.list_ref`
    are denormalized onto each job at enqueue, so a job already queued keeps its own destination
    and can never be redirected by a later config edit.

    TWO DESTINATIONS, ONE FALLBACK (EMAIL-F3, email06). `default_list_ref` is where a Signup-block
    submit goes; `checkout_list_ref` is where a checkout consent goes. The second is nullable and
    NULL means "use the signup form" — so a site that never sets it behaves exactly as before,
    and an export written before the column existed imports as that same state. The consumer
    resolves the fallback at enqueue (`checkout_list_ref or default_list_ref`) and denormalizes the
    RESULT onto the consent row and the job, so the proof record names the form the address
    actually went to, never the rule that chose it. Both refs are provider-relative and both are
    cleared by a provider change, for the reason above.
    """

    __tablename__ = "mod_email_config"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    tenant_id: Mapped[str] = mapped_column(String, nullable=False)
    # The active ESP (`specs.SPECS` name). NULL until the owner chooses — there is deliberately
    # NO default provider: picking one for a site would mean guessing which third party its
    # subscribers' addresses should be shipped to.
    provider: Mapped[str | None] = mapped_column(String, nullable=True)
    default_list_ref: Mapped[str | None] = mapped_column(String, nullable=True)
    # Where a checkout consent goes. NULL = the signup form (see the docstring).
    checkout_list_ref: Mapped[str | None] = mapped_column(String, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (Index("uq_email_config_tenant", "tenant_id", unique=True),)


class EmailCredential(Base):
    """One ESP credential slot, encrypted at rest (EMAIL-F2f).

    ONE ROW PER (tenant, provider, slot), where slot is `primary` or `secondary` — the same
    two-slot shape the environment variables use, so a rotation performed in the editor is the
    same operation as one performed on the box: put the new key in `secondary`, confirm, promote.

    THE SECRET IS NEVER IN A COLUMN THAT COULD BE SELECTED AND READ. `ciphertext` is AES-GCM
    output and `nonce` is its nonce; neither is meaningful without the derived key-encryption key,
    which lives outside the database entirely (see keystore.py). `fingerprint` is a truncated
    SHA-256 — the non-secret label the editor displays so an operator can tell which key is
    installed without ever being shown one.

    NO UNIQUE INDEX ON THE SECRET, and no index that could be used to test a guess: the only
    uniqueness is (tenant_id, provider, slot), which is row identity, not content.
    """

    __tablename__ = "mod_email_credential"

    __table_args__ = (
        Index("uq_mod_email_credential_slot", "tenant_id", "provider", "slot", unique=True),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    tenant_id: Mapped[str] = mapped_column(String, nullable=False)
    provider: Mapped[str] = mapped_column(String, nullable=False)
    #: 'primary' | 'secondary' — the rotation pair (AC-5).
    slot: Mapped[str] = mapped_column(String, nullable=False)
    nonce: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    ciphertext: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    #: Non-secret, displayable, safe to log. NEVER the key.
    fingerprint: Mapped[str] = mapped_column(String, nullable=False)
    rotated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    def __repr__(self) -> str:  # pragma: no cover — debugging aid
        # Deliberately shows the FINGERPRINT and never a byte of the ciphertext: a __repr__ is
        # exactly what ends up in a log line or a traceback.
        return (
            f"<EmailCredential {self.provider}/{self.slot} fp={self.fingerprint}>"
        )
