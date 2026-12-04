// The client half of the password policy (BACKLOG-0001).
//
// WHY THIS FILE EXISTS: the 8-character floor used to be a bare `8` in
// `schemas/auth.py` and a second, unrelated bare `8` in the reset form. Two
// literals in two languages with nothing joining them — either could move and
// the other would sit there silently disagreeing, and the one that disagrees in
// the user's favour is a form that accepts a password the backend then refuses.
//
// The backend's constant is `core.auth.MIN_PASSWORD_LENGTH`, the number below
// mirrors it, and `scaffold/tests/password-policy.test.js` reads BOTH files and
// fails the build if they stop matching. A comment asking the next person to
// remember is not a mechanism; that test is.
//
// The backend remains the authority. Everything here exists only to spare
// someone a submit that was always going to fail.

/** Minimum length of a newly chosen password. Mirrors core.auth.MIN_PASSWORD_LENGTH. */
export const MIN_PASSWORD_LENGTH = 8;

/**
 * Error codes the reset-accept endpoint returns about the PASSWORD rather than
 * about the token, mapped to what the person reading the screen should be told.
 *
 * The route used to collapse every non-2xx into "This password reset link is
 * invalid or has expired" — correct for the token cases, and a flat lie for
 * these two, which would tell someone their link was dead when it was fine and
 * send them off to request another one that would fail exactly the same way.
 *
 * Keys mirror `core/errors.py`'s registry.
 */
export const PASSWORD_REJECTION_MESSAGES: Record<string, string> = {
  PASSWORD_BREACHED:
    "That password has appeared in a known data breach, so it is not safe to use here " +
    "even if it is new to you. Please choose a different one.",
  PASSWORD_TOO_SIMPLE:
    "That password needs an uppercase letter, a lowercase letter, a number and a symbol. " +
    "It can be anything else you like as well.",
  PASSWORD_TOO_LONG:
    "That password is too long. The limit is 72 bytes. Note that accented and " +
    "non-Latin characters use more than one byte each.",
};

/**
 * Read an error envelope and decide what the form should say.
 *
 * Returns the password-specific message when the backend named a password
 * problem, and `null` when it did not — `null` meaning "this is a token
 * problem, keep the uniform link-invalid message" (T-I5-family: the token
 * failure modes must stay indistinguishable from one another).
 *
 * Pure, and therefore testable: this package's vitest is node-only with no DOM,
 * so logic that stays inside a route component can only be reached through a
 * browser. See `reference_no_component_test_tooling`.
 */
export function passwordRejectionMessage(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const error = (body as { error?: unknown }).error;
  if (typeof error !== "object" || error === null) return null;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string") return null;
  return PASSWORD_REJECTION_MESSAGES[code] ?? null;
}

/**
 * bcrypt truncates at 72 BYTES, so this is the real ceiling on a password and it is
 * measured in bytes, not characters. Mirrors `core.auth.MAX_PASSWORD_BYTES`; the same
 * scaffold test that pins the floor pins this.
 */
export const MAX_PASSWORD_BYTES = 72;

/**
 * The schema's soft DoS cap, in CHARACTERS — `schemas/auth.py`'s `max_length=128` on
 * `new_password`. Distinct from the byte ceiling above and hit by a different input: 128
 * plain ASCII characters trips this one, while 24 emoji trip the byte one at a third the
 * length. Both are the backend's; both are mirrored so neither arrives as a surprise 422.
 */
export const MAX_PASSWORD_CHARS = 128;

/**
 * A password's length in BYTES as bcrypt counts it (UTF-8).
 *
 * The distinction is the whole reason this function exists rather than a `.length`: "é" is
 * one character and two bytes, and most emoji are four. A password of 30 emoji reads as
 * comfortably short and is 120 bytes — over the limit, silently truncated by bcrypt if
 * anything let it through. Everything about the byte rule is invisible to a naive count.
 */
export function passwordByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * The character classes a new password must contain, mirroring `core.auth.PASSWORD_CLASSES`
 * — same names, same order, same definitions. `scaffold/tests/password-policy.test.js`
 * fails the build if the two lists diverge.
 *
 * A DELIBERATE DEPARTURE FROM NIST SP 800-63B (John, 2026-08-08, ADR-0073), which advises
 * against composition rules because they push people toward predictable shapes. The
 * counter-evidence is sitting in our own test file: the canonical BREACHED password the
 * screening tests use (`_BREACHED` in tests/test_password_screening.py) satisfies all four. Composition is an
 * additional hurdle here, never a substitute — breach screening still runs and still
 * refuses exactly that password.
 *
 * `symbol` is defined by EXCLUSION rather than an allow-list of punctuation, so no one's
 * keyboard is told its easiest symbol does not count.
 */
export const PASSWORD_CLASSES: { id: string; label: string; test: RegExp }[] = [
  { id: "upper", label: "An uppercase letter", test: /[A-Z]/ },
  { id: "lower", label: "A lowercase letter", test: /[a-z]/ },
  { id: "digit", label: "A number", test: /[0-9]/ },
  { id: "symbol", label: "A symbol", test: /[^A-Za-z0-9\s]/ },
];

/** One rule as the UI shows it. `pending` = only the server can decide (see below). */
export type PasswordRuleState = "met" | "unmet" | "pending";

export interface PasswordRule {
  id: string;
  /** What the rule asks for, stated the same way whether or not it is met. */
  label: string;
  state: PasswordRuleState;
}

/**
 * The password rules, with each one's state for the value typed so far.
 *
 * WHY THE RULES ARE SHOWN AT ALL, and shown BEFORE they are broken: the alternative is a
 * form that stays silent until it rejects you, which teaches the rule one failure at a
 * time. Two of these three are also invisible from the outside — nobody guesses a
 * 72-BYTE ceiling, and nobody guesses that their new password is disqualified for having
 * appeared in someone else's breach.
 *
 * THE BREACH RULE IS `pending`, ALWAYS, AND THAT IS THE HONEST STATE (PQ-5). The corpus
 * lives behind the API; the client cannot know the answer and must not draw a tick that
 * implies it does. Showing it as satisfied-until-proven-otherwise would be a green mark
 * for a check that has not run — the "fake status" the honest-systems rule forbids — and
 * the 422 that follows would contradict the screen the user was just looking at. So it
 * announces itself as something checked on submit, and the submit is where it is answered.
 *
 * AN EMPTY VALUE LEAVES EVERYTHING UNMET rather than met-by-vacuity: the length rules are
 * trivially "not exceeded" at zero characters, and rendering them satisfied before a
 * single keystroke would be the same lie in the opposite direction.
 *
 * Pure, so vitest can reach it — this package's test runner is node-only, and logic left
 * inside a route component is testable only through a browser.
 */
export function evaluatePasswordRules(value: string): PasswordRule[] {
  const bytes = passwordByteLength(value);
  const empty = value.length === 0;
  return [
    {
      id: "length",
      label: `At least ${MIN_PASSWORD_LENGTH} characters`,
      state: value.length >= MIN_PASSWORD_LENGTH ? "met" : "unmet",
    },
    {
      id: "size",
      label: `No longer than ${MAX_PASSWORD_BYTES} bytes (accented and non-Latin characters count as more than one)`,
      state:
        !empty && bytes <= MAX_PASSWORD_BYTES && value.length <= MAX_PASSWORD_CHARS
          ? "met"
          : "unmet",
    },
    ...PASSWORD_CLASSES.map((c) => ({
      id: c.id,
      label: c.label,
      // Empty is unmet, not vacuously anything — same rule as the lengths above.
      state: (!empty && c.test.test(value) ? "met" : "unmet") as PasswordRuleState,
    })),
    {
      id: "breach",
      label: "Not one of the passwords published in a known data breach (checked when you submit)",
      state: "pending",
    },
  ];
}
