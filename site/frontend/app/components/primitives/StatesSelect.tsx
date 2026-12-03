// StatesSelect — the shared single-select region control (John, 2026-07-11). A Select
// preset to the bounded North-American vocabulary (US 50 + DC + PR + Canadian provinces,
// `lib/na-regions`), in autocomplete mode (scan-and-type — the set is ~60 long), and
// width-sized to those names via `.tlr-states-field` (not the generic 300px field). Used
// for the site-config Contact "State / region" field; the Providers form's multi-region
// picker shares the same vocabulary + width + autocomplete treatment via ChipMultiSelect.
//
// Drop-in for a form binding: forwards value/onChange/onBlur/name/error/required, so
// `<StatesSelect {...inSection("contact", "address_region")} />` just works.
import { Select } from "./Select";
import { NA_REGION_OPTIONS } from "../../lib/na-regions";

interface StatesSelectProps {
  label?: string;
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (next: string) => void;
  onBlur?: () => void;
  error?: string;
  required?: boolean;
  placeholder?: string;
}

export function StatesSelect({
  label = "State / region",
  placeholder = "Search states & provinces…",
  ...rest
}: StatesSelectProps) {
  return (
    <Select
      label={label}
      options={NA_REGION_OPTIONS}
      mode="autocomplete"
      placeholder={placeholder}
      className="tlr-states-field"
      {...rest}
    />
  );
}
