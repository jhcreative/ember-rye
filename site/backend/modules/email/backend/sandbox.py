"""The SANDBOX email list (John, 2026-12-01): a demo's customer list, kept on the site.

WHY. A Tailor shop refuses checkout until its customer list is configured
(EMAIL_LIST_NOT_CONFIGURED), and that rule stays. A public demo still needs a list that is not
a real person's Kit account. This is that list, set the same way Authorize.net's sandbox is: by
explicit deploy configuration, `EMAIL_LIST_PROVIDER=sandbox`, never by default and never as a
fallback when a real ESP is missing.

WHAT IT DOES, HONESTLY. It records each sign-up on this site and sends nothing anywhere:
  - the record is the mirror job row itself (tenant, list, address, consent, final state),
    written by the same enqueue path a real ESP uses: provider "sandbox", state "sent", and
    `provider_ref` "sandbox" where an ESP would put its subscriber id;
  - each handoff also logs one line, without the address (the log is not a PII store).
It never opens a connection: no HTTP client is imported here, and the tests assert no socket
is created.
"""

from __future__ import annotations

import logging

from .provider import EmailProvider, ListTarget, SubscribeResult

_log = logging.getLogger(__name__)

#: The sandbox has exactly one list. Its id is the provider's name, so a stored config reads
#: plainly: provider "sandbox", list "sandbox".
SANDBOX_LIST = "sandbox"
SANDBOX_DETAIL = "sandbox: recorded here, nothing sent"
#: Where an ESP returns its subscriber id, the sandbox says what it is.
SANDBOX_REF = "sandbox"


class SandboxProvider(EmailProvider):
    """Records a sign-up locally and reports it as accepted. Calls nothing external."""

    name = "sandbox"

    def validate_list_ref(self, list_ref: str) -> bool:
        return list_ref == SANDBOX_LIST

    async def list_targets(self) -> list[ListTarget]:
        return [ListTarget(id=SANDBOX_LIST, name="Sandbox list (this site only)")]

    async def subscribe(
        self, *, email: str, attrs: dict[str, str], list_ref: str
    ) -> SubscribeResult:
        _log.info("email sandbox: sign-up recorded here for list %r; nothing sent", list_ref)
        return SubscribeResult(outcome="accepted", provider_ref=SANDBOX_REF, detail=SANDBOX_DETAIL)
