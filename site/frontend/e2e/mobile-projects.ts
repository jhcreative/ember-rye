// The PHONE projects — the ones where `(pointer: coarse)` resolves and the hero settle runs
// its coarse path (BACKLOG-0141 / ADR-0096). Named in one place so a spec asks "is this a
// phone?" rather than "is this webkit-mobile?", and adding a third device is one line here.
//
// Two engines on purpose: WebKit (every iPhone browser, including Chrome) and Chromium
// (Android Chrome). A coarse-path failure on ONE of them says "engine"; on both, "our code".
export const MOBILE_PROJECTS = ["webkit-mobile", "chromium-mobile"] as const;

export type MobileProject = (typeof MOBILE_PROJECTS)[number];

export const isMobileProject = (name: string): name is MobileProject =>
  (MOBILE_PROJECTS as readonly string[]).includes(name);
