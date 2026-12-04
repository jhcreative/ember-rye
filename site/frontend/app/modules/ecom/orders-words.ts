// Ecom module — every word the Orders tab shows, in one place (copy: Lisa, BP-4). Proposals from
// BACKLOG-0323 and Jony's design (docs/design/2026-10-02-ecom-orders-notes-gift.md §3); tune the
// voice here, and nowhere else. The receipt notices are the server's (`backend/orders.py`,
// RECEIPT_*), because the resend toast and the API read them too.

export const ORDERS_WORDS = {
  title: "Orders",
  states: {
    paid: "To ship",
    fulfilled: "Shipped",
    refunded: "Refunded",
    all: "All",
  },
  stateGroup: "Order state",
  search: "Search orders",
  searchPlaceholder: "Number, email, name, city or ZIP",
  from: "From",
  to: "To",
  clearFilters: "Clear Filters",
  shippingCsv: "Shipping CSV",
  booksCsv: "Books CSV",
  downloads: "Download orders",
  previous: "← Previous",
  next: "Next →",
  pages: "Pages of orders",
  columns: {
    order: "Order",
    placed: "Placed",
    // John, 2026-10-03: "show email address in order table as before".
    email: "Email",
    shipTo: "Ship to",
    items: "Items",
    total: "Total",
    state: "State",
  },
  receiptFailed: "Receipt failed",
  // John's F-11 ruling (0ba60735): no sending key is "not set up", never "failed".
  receiptNotSetUp: "Receipt not set up",
  // BACKLOG-0324 — the buyer's note. The badge never carries the text: the list is read over a
  // shoulder. The caption is drawn in capitals by the caption voice.
  noteBadge: "Note",
  hasNote: "Has a note",
  noteCaption: "Note from the buyer",
  // BACKLOG-0325 — the gift. The badge flags it; the card panel holds the words to write and the
  // packing instruction (the buyer was promised "prices and your receipt stay out of the box").
  giftBadge: "Gift",
  giftOnly: "Gift only",
  giftCaption: "Gift (write a card)",
  giftInstruction: "Leave prices and the receipt out of the box.",
  /** On Shipping & Tax, the shop's offer. */
  giftOffer: "Offer a handwritten gift card at checkout",
  // BACKLOG-0370 — the card box's placeholder, the shop's words. Blank shows (and stores) the
  // default, which mirrors `shop_words.GIFT_PLACEHOLDER_DEFAULT` on the server.
  giftPlaceholder: "Gift note placeholder",
  giftPlaceholderDefault: "Add text for hand written note",
  loading: "Loading orders…",
  loadFailed: "Couldn't load the orders. Reload to try again.",
  nothingToShip: "Nothing is waiting to ship.",
  noneHere: "No orders here yet.",
  noMatch: "No orders match.",
  // S4 review #9 (PQ-5): a page past the end is not an empty queue.
  noneOnPage: "No orders on this page.",
  toFirstPage: "Back to page 1",
  count: (total: number, page: number, pages: number) =>
    `${total} ${total === 1 ? "order" : "orders"}${pages > 1 ? ` · page ${page} of ${pages}` : ""}`,

  orderHeading: (number: string) => `Order ${number}`,
  shipToCaption: "Ship to",
  copyAddress: "Copy address",
  addressCopied: "Address copied.",
  copyFailed: (apple: boolean) =>
    `Couldn't copy. The address is selected, so press ${apple ? "⌘C" : "Ctrl+C"}.`,
  // The side panel (John, 2026-10-03: "side panel opens with all info in readable and
  // copy-pastable"). Copy order writes `order-text.ts`'s summary; these label it and the panel.
  emailCaption: "Email",
  copyEmail: "Copy email",
  emailCopied: "Email copied.",
  itemsCaption: "Items",
  copyOrder: "Copy order",
  orderCopied: "Order copied.",
  copyFailedOrder: (apple: boolean) =>
    `Couldn't copy. The order is selected, so press ${apple ? "⌘C" : "Ctrl+C"}.`,
  copyFailedEmail: (apple: boolean) =>
    `Couldn't copy. The email is selected, so press ${apple ? "⌘C" : "Ctrl+C"}.`,
  placed: "Placed",
  tracking: "Tracking",
  refundNote: "Refund note",
  receipt: "Receipt",
  receiptSent: (when: string) => `sent ${when}`,
  paymentRef: "Payment ID",
  sku: "SKU",
  each: "each",
  shipped: "Shipped",
  refunded: "Refunded",
  trackingLabel: "Tracking or note",
  trackingPlaceholder: "USPS 9400 …",
  refundLabel: "Refund note",
  refundPlaceholder: "Why",
  markShipped: "Mark shipped",
  marking: "Marking…",
  recordRefund: "Record refund",
  recording: "Recording…",
  resendReceipt: "Resend receipt",
  sending: "Sending…",
  refundHint:
    "A refund is executed in the payment processor's portal and recorded here.",
  money: {
    subtotal: "Subtotal",
    discount: "Discount",
    shipping: "Shipping",
    free: "Free",
    freeOverLine: "Free (over the line)",
    freeCoupon: "Free (coupon)",
    tax: "Tax",
    total: "Total",
  },
  toast: {
    shipped: (number: string) => `Order ${number} marked shipped.`,
    refunded: (number: string) => `Order ${number} recorded as refunded.`,
    resent: (number: string) => `Receipt for ${number} sent again.`,
    receiptNotice: (number: string, notice: string) =>
      `Receipt for ${number}: ${notice}`,
  },
} as const;
