// The shop pillar's workbench tabs (John, 2026-09-09) — Sellables · Coupons · Shipping & Tax ·
// Orders · Page, all under /workbench/shop. "Sellables" is the module console (`Editor` +
// `adminLabel`, ADR-0047) and "Page" is core's own tab; the three here are the configuration
// surfaces that used to live on the top-level Commerce tab (`EcomSiteConfig`, retired) and one
// route deeper (`/workbench/commerce/ecom/orders`), moved AS-IS — the same components, the
// same endpoints, no behaviour change — so each can be revised on its own tab next.
//
// Each tab claims the PILLAR only (`pageMode === "module"` and the shop's slug): a sellable's
// own editor keeps its Commerce tab (`commerceEditorTab`) and never sees these. Mounted by core
// at /workbench/:slug/x/:id through the same `editorTabs` seam any module may use.
import { Stack } from "../../components/primitives/Stack";

import { EcomCouponsConfig } from "./EcomCouponsConfig";
import { EcomShippingConfig } from "./EcomShippingConfig";
import { EcomTaxConfig } from "./EcomTaxConfig";
import { OrdersAdmin } from "./OrdersAdmin";
import { PaymentsSiteConfig } from "./PaymentsSiteConfig";
import { PostPurchaseConfig } from "./PostPurchaseConfig";
import { TrustStripConfig } from "./TrustStripConfig";
import { ECOM_PILLAR_SLUG } from "./ecom-api";
import styles from "./PaymentsSiteConfig.module.scss";


export function CouponsTab() {
  return <EcomCouponsConfig />;
}

// Shipping and tax stay two panels with their own headings and their own saves (each loads and
// saves itself, so a failed load of one never removes the other — the reason they were
// siblings on the old tab). The seam between them is the divider that separated them there.
export function ShippingTaxTab() {
  return (
    <Stack gap="medium">
      <EcomShippingConfig />
      <hr className={styles.seam} />
      <EcomTaxConfig />
    </Stack>
  );
}

// Orders first — the console the merchant opens every day — then the gateway that takes the
// money and the script evidence it carries (`PaymentsSiteConfig`). The old tab's "N orders
// waiting to ship" summary panel is retired: the console itself is on this tab now.
export function OrdersTab() {
  return (
    <Stack gap="medium">
      <OrdersAdmin />
      <hr className={styles.seam} />
      <PaymentsSiteConfig />
      <hr className={styles.seam} />
      {/* BACKLOG-0180 — the merchant's paid-ending line, beside the money it follows. */}
      <PostPurchaseConfig />
      <hr className={styles.seam} />
      {/* BACKLOG-0195 — the merchant's promises, once, on every product page. */}
      <TrustStripConfig />
    </Stack>
  );
}
