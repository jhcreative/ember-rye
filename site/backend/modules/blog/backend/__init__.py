"""Blog module backend — a no-table module (ADR-0039, ADR-0040).

Owns NO tables. A blog post is a core child page of the /blog pillar (ADR-0010's
one-page model): public route, draft/published lifecycle, blocks, tags, SEO — all
reused from core. This package's entire job is packaging + behavior over core data:

  - claim a /blog pillar (seeded at boot via the core seed-pillar registry — BLOG-01,
    Pete's backend half; NOT a module migration, because a no-table module ships none);
  - register a core-page tag-syndication provider for published posts (BLOG-02);
  - ship the filterable blog-index surface (BLOG-04).

Importing this package (via the scaffold-generated `from modules.blog.backend.router
import router`) is the boot hook under which those registrations happen — the same
import-side-effect idiom the Providers module uses (router.py imports its feeds module).
"""
