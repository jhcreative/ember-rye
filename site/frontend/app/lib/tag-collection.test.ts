/**
 * BACKLOG-0203 — the pure decision behind the `/tag/{slug}` hub's 301: given the hub's pages and
 * the installed-module registry, is there a module collection that is the canonical listing for
 * ALL of them? Every "no" case here is a hub that must keep rendering, because redirecting it
 * would hide a page the collection does not list.
 */
import { describe, expect, it } from "vitest";

import type { ModuleEntry, ModuleRegistry } from "../modules/types";
import { tagCollectionTarget, type TagHubPageRef } from "./tag-collection";

const Component = () => null;
const collects: ModuleEntry = {
  Component,
  tagCollectionHref: (pillar, tag) => `/${pillar}?tag=${encodeURIComponent(tag)}`,
};
// A module that mounts a pillar but keeps no tag collection of its own (Ecom's shape).
const silent: ModuleEntry = { Component };
const REGISTRY: ModuleRegistry = { blog: collects, ecom: silent };

const post = (parent = "blog", key: string | null = "blog"): TagHubPageRef => ({
  parent_slug: parent,
  parent_module_key: key,
});

describe("tagCollectionTarget", () => {
  it("301s a hub whose every page is a child of one collecting pillar", () => {
    expect(tagCollectionTarget([post(), post(), post()], "news", REGISTRY)).toBe(
      "/blog?tag=news",
    );
  });

  it("lets the module spell the URL — core only passes the pillar and the tag", () => {
    expect(tagCollectionTarget([post("journal")], "a b", REGISTRY)).toBe("/journal?tag=a%20b");
  });

  it("keeps a MIXED hub: one top-level page among the posts", () => {
    const pages = [post(), { parent_slug: null, parent_module_key: null }];
    expect(tagCollectionTarget(pages, "news", REGISTRY)).toBeNull();
  });

  it("keeps a hub whose posts sit under TWO pillars of the same module", () => {
    expect(tagCollectionTarget([post("blog"), post("journal")], "news", REGISTRY)).toBeNull();
  });

  it("keeps a hub with a child of an ordinary (non-module) page", () => {
    expect(tagCollectionTarget([post(), post("blog", null)], "news", REGISTRY)).toBeNull();
    expect(tagCollectionTarget([post("services", null)], "news", REGISTRY)).toBeNull();
  });

  it("keeps a hub whose pillar's module declares no collection, or is not installed", () => {
    expect(tagCollectionTarget([post("shop", "ecom")], "news", REGISTRY)).toBeNull();
    expect(tagCollectionTarget([post("docs", "providers")], "news", REGISTRY)).toBeNull();
    // A no-module instance: the template's registry is `{}`.
    expect(tagCollectionTarget([post()], "news", {})).toBeNull();
  });

  it("keeps an empty hub and tolerates an item without the field (an older backend)", () => {
    expect(tagCollectionTarget([], "news", REGISTRY)).toBeNull();
    expect(tagCollectionTarget([{ parent_slug: "blog" }], "news", REGISTRY)).toBeNull();
  });
});
