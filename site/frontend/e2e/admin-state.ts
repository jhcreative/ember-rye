// Where the suite's ONE authenticated session is persisted.
//
// THIS FILE EXISTS TO HOLD A CONSTANT AND NOTHING ELSE, and that is the whole point:
// `auth.setup.ts` DEFINES A TEST, so importing anything from it registers that test into
// the importing file's project. A spec that did `import { ADMIN_STATE } from "./auth.setup"`
// silently added the login test to the `chromium` project — where `storageState` is already
// applied, so its `/login` visit redirects and the login "fails". The suite grew by one test
// and reported a failure in a file nobody had touched (E1, 2026-08-04).
//
// So: constants here, tests there. Anything that needs the path imports THIS.
export const ADMIN_STATE = "e2e/.auth/admin.json";
