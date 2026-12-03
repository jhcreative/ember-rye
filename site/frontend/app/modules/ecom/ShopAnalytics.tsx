// Shop → Analytics, first draft (BACKLOG-0283d). A bird's-eye view of the shop, from three named
// sources that are never blended (ADR-0104, ADR-0107):
//   - Visits: the server log. The shop page and the product pages apart, on one scale.
//   - Checkout: added to cart and went to checkout (browser); submitted and paid (orders). The
//     only percentage is paid of submitted, both orders.
//   - Products: each product's visits and trend (server log), time and adds (browser), and units
//     sold (orders).
// The period is the URL's (`?period=`), with Audience's switch and its canon: the title, then the
// switch, and only the switch pins. Every chart is the house Trend (ADR-0108).

import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";

import { Table, type TableColumn } from "../../components/primitives/Table";
import { Trend } from "../../components/primitives/Trend";
import { PeriodHead } from "../../components/traffic/PeriodHead";
import { periodDelta } from "../../lib/traffic/delta";
import { parsePeriod } from "../../lib/traffic/filter";
import { bucketLabel, periodWords } from "../../lib/traffic/format";
import { niceMax, peakOf } from "../../lib/trend/geometry";

import {
  fetchShopAnalytics,
  type Loaded,
  type ProductRow,
  type ShopAnalytics as Data,
} from "./shop-analytics-api";
import t from "../../components/traffic/traffic.module.scss";
import s from "./ShopAnalytics.module.scss";

const n0 = (v: number) => v.toLocaleString("en");

/** Seconds as m:ss ("1:12"); "—" when no page_leave arrived. */
export function duration(seconds: number | null): string {
  if (seconds === null) return "—";
  const m = Math.floor(seconds / 60);
  return `${m}:${String(seconds % 60).padStart(2, "0")}`;
}

function timeLine(median: number | null, leaves: number): string {
  if (median === null)
    return "Time on page: no visits have ended yet this period · Source: browser";
  return `Median time on page ${duration(median)}, over ${n0(leaves)} ${leaves === 1 ? "visit" : "visits"} · Source: browser`;
}

export function ShopAnalytics() {
  const [params] = useSearchParams();
  const period = parsePeriod(params);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [first, setFirst] = useState(true);

  useEffect(() => {
    const ctl = new AbortController();
    setLoaded(null);
    fetchShopAnalytics(period, ctl.signal)
      .then((r) => setLoaded(r))
      .catch(() => undefined);
    return () => ctl.abort();
  }, [period]);
  useEffect(() => {
    if (loaded?.ok) setFirst(false);
  }, [loaded]);

  return (
    // Audience's period layout (ADR-0105 canon): the title, then the switch on its row, and only
    // the switch pins.
    <div className={`${t.page} ${t.withPeriod} ${s.page}`}>
      <PeriodHead title="Shop analytics" />
      {loaded === null ? (
        <p className="tlr-admin-hint">Loading the shop's numbers…</p>
      ) : !loaded.ok ? (
        <p className={s.error} role="alert">
          {loaded.message}
        </p>
      ) : (
        <Body data={loaded.data} drawIn={first} />
      )}
    </div>
  );
}

function Body({ data, drawIn }: { data: Data; drawIn: boolean }) {
  const words = periodWords(data.period);
  const times = data.landing.points.map((p) => p.t);
  const n = times.length;
  const landing = data.landing.points.map((p) => p.count);
  const products = data.products_total.points.map((p) => p.count);
  // The shop page and the product pages on ONE scale, so their heights compare.
  const visitsMax = niceMax(Math.max(peakOf(landing), peakOf(products)));
  const productsMax = niceMax(
    Math.max(
      0,
      ...data.products.map((r) => peakOf(r.points.map((p) => p.count))),
    ),
  );
  const label = (t: string) => bucketLabel(t, data.bucket, n);

  return (
    <>
      <section className={s.section} aria-labelledby="shop-visits">
        <h2 id="shop-visits" className={s.eyebrow}>
          Visits · Source: server log
        </h2>
        {!data.log_available ? (
          <p className="tlr-admin-hint">
            No server log has been read for this period yet, so visits show no
            record rather than zero.
          </p>
        ) : null}
        <div className={s.pair}>
          <Visit
            name="The shop page"
            series={data.landing}
            values={landing}
            n={n}
            max={visitsMax}
            times={times}
            bucket={data.bucket}
            label={label}
            words={words}
            time={timeLine(data.landing_median_seconds, data.landing_leaves)}
            drawIn={drawIn}
          />
          <Visit
            name="Product pages"
            series={data.products_total}
            values={products}
            n={n}
            max={visitsMax}
            times={times}
            bucket={data.bucket}
            label={label}
            words={words}
            time={timeLine(data.products_median_seconds, data.products_leaves)}
            drawIn={drawIn}
          />
        </div>
      </section>

      <Funnel data={data} />

      <section className={s.section} aria-labelledby="shop-products">
        <h2 id="shop-products" className={s.eyebrow}>
          Products · visits and trend: server log · time and adds: browser ·
          sold: orders
        </h2>
        <Table
          columns={productColumns(n, productsMax)}
          rows={data.products}
          rowKey={(r) => r.slug}
          caption="Products"
          emptyMessage="No published products yet."
          initialState={{ sort: { key: "visits", dir: "desc" } }}
        />
      </section>
    </>
  );
}

function Visit(props: {
  name: string;
  series: Data["landing"];
  values: (number | null)[];
  n: number;
  max: number;
  times: string[];
  bucket: "hour" | "day";
  label: (t: string) => string;
  words: string;
  time: string;
  drawIn: boolean;
}) {
  const delta = periodDelta(props.series.total, props.series.previous_total, {
    previousCovered: null,
    words: props.words,
  });
  return (
    <div className={s.visit}>
      <h3 className={s.visitName}>{props.name}</h3>
      <p className={s.figure}>
        <span className={s.total}>{n0(props.series.total)}</span>{" "}
        <span className={s.delta} aria-label={delta.speech}>
          {delta.text}
        </span>
      </p>
      <Trend
        values={props.values}
        n={props.n}
        max={props.max}
        times={props.times}
        bucket={props.bucket}
        formatTime={props.label}
        drawIn={props.drawIn}
      />
      <p className={s.note}>{props.time}</p>
    </div>
  );
}

function Funnel({ data }: { data: Data }) {
  const top = Math.max(1, ...data.funnel.map((f) => f.count));
  const np = data.not_paid;
  return (
    <section className={s.section} aria-labelledby="shop-checkout">
      <h2 id="shop-checkout" className={s.eyebrow}>
        Checkout
      </h2>
      <table className={s.funnel}>
        <caption className={s.vh}>
          Checkout steps this period. Added to cart and went to checkout are
          counted in the browser; submitted and paid are orders.
        </caption>
        <tbody>
          {data.funnel.map((f) => (
            <tr key={f.step}>
              <th scope="row">{f.label}</th>
              <td className={s.count}>{n0(f.count)}</td>
              <td className={s.barCell} aria-hidden="true">
                <span
                  className={s.bar}
                  style={{ width: `${(f.count / top) * 100}%` }}
                />
              </td>
              <td className={s.pct}>
                {f.step === "paid" && data.paid_of_submitted_pct !== null
                  ? `${data.paid_of_submitted_pct}% of submitted`
                  : ""}
              </td>
              <td className={s.source}>{f.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={s.note}>
        {np.total === 0
          ? "Every submitted order was paid."
          : `Not paid: ${n0(np.total)} — ${n0(np.declined)} declined, ${n0(np.left)} left, ${n0(np.open)} still open.`}
      </p>
    </section>
  );
}

function productColumns(n: number, max: number): TableColumn<ProductRow>[] {
  return [
    { key: "title", header: "Product", accessor: (r) => r.title },
    {
      key: "visits",
      header: "Visits",
      align: "end",
      sortable: true,
      accessor: (r) => r.visits,
    },
    {
      key: "trend",
      header: "Trend",
      accessor: () => "",
      cell: (r) => (
        <Trend
          values={r.points.map((p) => p.count)}
          n={n}
          size="mini"
          max={max}
        />
      ),
    },
    {
      key: "time",
      header: "Time",
      align: "end",
      accessor: (r) => duration(r.median_seconds),
    },
    {
      key: "adds",
      header: "Adds",
      align: "end",
      sortable: true,
      accessor: (r) => r.adds,
    },
    {
      key: "sold",
      header: "Sold",
      align: "end",
      sortable: true,
      accessor: (r) => r.units_sold,
    },
  ];
}
