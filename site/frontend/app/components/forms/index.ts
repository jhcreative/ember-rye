// The form engine — the hand-rolled FormGroup analog (ADR-0017). Pair with the
// control primitives in ../primitives (TextInput, Select, Textarea, Checkbox),
// which bind to a field via spread: `<TextInput label="…" {...form.field("k")} />`.
export { useForm } from "./useForm";
export type {
  UseForm,
  UseFormOptions,
  Validator,
  Validators,
  FieldBinding,
  FieldArrayBinding,
} from "./useForm";
export { required, email, maxLength, minLength, compose } from "./validators";
