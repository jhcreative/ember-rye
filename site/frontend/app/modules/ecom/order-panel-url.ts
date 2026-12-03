// Ecom module — the open order as a URL param (BACKLOG-0323, John's 2026-10-03 amendment). The side
// panel shows the order `?order=<id>` names: a deep link (the merchant's email) opens it, opening a
// row pushes it so Back closes the panel, and the view's own params ride along untouched. Pure.
//
// The id is held to a UUID's shape before anything reads it: it becomes a fetch path segment
// (`/orders/<id>`), and a `../` or a `/refund` there would steer the request.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function openOrderId(params: URLSearchParams): string | null {
  const id = params.get("order");
  return id && UUID.test(id) ? id : null;
}

export function withOrder(params: URLSearchParams, id: string): URLSearchParams {
  const out = new URLSearchParams(params);
  out.set("order", id);
  return out;
}

export function withoutOrder(params: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams(params);
  out.delete("order");
  return out;
}
