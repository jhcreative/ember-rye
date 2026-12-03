// Client-mirror validators (ADR-0017 §5). These exist for INSTANT UX only —
// presence, shape, format. They are NOT the authority: the backend re-validates
// and its message wins (C-3). Keep these to "shape and presence"; never encode a
// business rule the server owns (that is how the two drift and lie, PQ-5).
import type { Validator } from "./useForm";

export function required<T>(message = "Required"): Validator<string, T> {
  return (value) => (value != null && String(value).trim() !== "" ? undefined : message);
}

// Shape-only email check — deliberately loose. The backend matches against
// ADMIN_EMAIL exactly and treats a bad shape as just another wrong email
// (see LoginRequest note); this only spares the user an obviously-doomed submit.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function email<T>(message = "Enter a valid email"): Validator<string, T> {
  return (value) =>
    value == null || value === "" || EMAIL_SHAPE.test(String(value))
      ? undefined
      : message;
}

// GA4's real measurement-ID shape (GA-01) — mirrors the backend's edge check
// EXACTLY (schemas/site_settings.py `GA_MEASUREMENT_ID_REGEX`): a literal "G-"
// followed by 10 uppercase alphanumeric characters, e.g. "G-ABC1234DEF". Same
// convention as email() above: blank passes (clearing the field is valid — an
// empty value saves as null, AC-GA-01.03), the backend re-validates and stays
// the authority (C-3) — this only spares an obviously-doomed submit.
const GA_MEASUREMENT_ID_SHAPE = /^G-[A-Z0-9]{10}$/;
export function gaMeasurementId<T>(
  message = "Enter a valid GA4 measurement ID, e.g. G-ABC1234DEF",
): Validator<string, T> {
  return (value) =>
    value == null || value.trim() === "" || GA_MEASUREMENT_ID_SHAPE.test(value.trim())
      ? undefined
      : message;
}

export function maxLength<T>(n: number, message?: string): Validator<string, T> {
  return (value) =>
    value == null || String(value).length <= n
      ? undefined
      : (message ?? `Must be ${n} characters or fewer`);
}

// Empty value passes here deliberately — pair with required() via compose()
// when the field is mandatory, same convention as email() above. Used for
// new-password fields (reset-password.tsx) — the backend's own floor
// (schemas/auth.py PasswordResetAcceptRequest.new_password) is the real
// authority; this only spares the user a doomed submit (C-3).
export function minLength<T>(n: number, message?: string): Validator<string, T> {
  return (value) =>
    value == null || value === "" || String(value).length >= n
      ? undefined
      : (message ?? `Must be at least ${n} characters`);
}

// Compose several validators; the first error wins. Lets a field be both
// required AND well-shaped without nesting.
export function compose<V, T>(...vs: Validator<V, T>[]): Validator<V, T> {
  return (value, all) => {
    for (const v of vs) {
      const msg = v(value, all);
      if (msg) return msg;
    }
    return undefined;
  };
}
