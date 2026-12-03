"""The Traffic Ledger (BACKLOG-0265, ADR-0104): the server access log, classified and counted.

  parse.py       one log line → LogLine; canonical, bounded keys (stdlib only)
  classify.py    taxonomy.json validated at startup; classify() — one request, one class
  hours.py       one clock hour → the rows stored for it (caps applied here)
  cursor.py      the log as one byte stream across Caddy's rolls (regular files only, O-4)
  ingest.py      finalized hours + cursor in one transaction; single-flight; byte budget
  close.py       the monthly close: immutable statements, adjustments carried forward
  csv_render.py  a statement's CSV, rendered once, formula-escaped
  views.py       read-side queries over traffic_* (no log access)
  responses.py   the endpoint bodies

Nothing in this package stores an address, a user agent or any per-visitor key (Orly O-1).
"""
