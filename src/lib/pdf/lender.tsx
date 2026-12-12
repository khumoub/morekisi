import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { formatMoney } from "@/lib/money";
import type { Currency } from "@/lib/countries";
import { CATEGORY_LABEL, isCategory } from "@/lib/expenses";
import { monthLabel } from "@/lib/reports/lender";
import type { LenderReport } from "@/lib/reports/lender-data";

/** The business performance report for banks and microlenders (2 pages, A4). */

const GREY = "#6b7280";
const LINE = "#e5e7eb";
const GREEN = "#047857";
const BAR = "#257de0";

const s = StyleSheet.create({
  page: { padding: 36, paddingBottom: 56, fontSize: 9, fontFamily: "Helvetica", color: "#111827" },
  header: { flexDirection: "row", justifyContent: "space-between", marginBottom: 14 },
  shop: { fontSize: 15, fontFamily: "Helvetica-Bold" },
  muted: { color: GREY },
  title: { fontSize: 14, fontFamily: "Helvetica-Bold", color: GREEN, textAlign: "right" },
  h2: { fontSize: 10, fontFamily: "Helvetica-Bold", marginTop: 14, marginBottom: 6 },
  grid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -3 },
  stat: { width: "25%", padding: 3 },
  statBox: { borderWidth: 1, borderColor: LINE, borderRadius: 4, padding: 7, height: 50 },
  statLabel: { fontSize: 7, color: GREY, textTransform: "uppercase" },
  statValue: { fontSize: 12, fontFamily: "Helvetica-Bold", marginTop: 3 },
  statNote: { fontSize: 7, color: GREY, marginTop: 1 },
  th: { flexDirection: "row", borderBottomWidth: 1, borderColor: LINE, paddingVertical: 4, color: GREY, fontSize: 7 },
  tr: { flexDirection: "row", borderBottomWidth: 1, borderColor: "#f3f4f6", paddingVertical: 3.5 },
  total: { flexDirection: "row", borderTopWidth: 1, borderColor: "#111827", paddingVertical: 4, fontFamily: "Helvetica-Bold" },
  cMonth: { width: 62 },
  cNum: { flexGrow: 1, flexBasis: 0, textAlign: "right" },
  note: { flexDirection: "row", marginBottom: 3 },
  footer: { position: "absolute", left: 36, right: 36, bottom: 24, fontSize: 7, color: GREY, borderTopWidth: 1, borderColor: LINE, paddingTop: 6, flexDirection: "row", justifyContent: "space-between" },
  verify: { borderWidth: 1, borderColor: GREEN, borderRadius: 4, padding: 6, marginTop: 6, width: 210 },
});

const day = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const p = (n: number | null, suffix = "%") => (n === null ? "—" : `${n}${suffix}`);
const money = (n: number | null, cur: Currency) => (n === null ? "—" : formatMoney(n, cur));
const short = (n: number, cur: Currency) => {
  const a = Math.abs(n);
  const v = a >= 100_000_00 ? `${cur.symbol}${(a / 100_000_00).toFixed(1)}m` : a >= 1_000_00 ? `${cur.symbol}${Math.round(a / 1_000_00)}k` : formatMoney(a, cur);
  return n < 0 ? `-${v}` : v;
};

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <View style={s.stat}>
      <View style={s.statBox}>
        <Text style={s.statLabel}>{label}</Text>
        <Text style={s.statValue}>{value}</Text>
        {note && <Text style={s.statNote}>{note}</Text>}
      </View>
    </View>
  );
}

function SalesChart({ report }: { report: LenderReport }) {
  const cur = report.business.country.currency;
  const months = report.summary.months;
  const max = Math.max(...months.map((m) => m.revenue), 1);
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "flex-end", height: 110, borderBottomWidth: 1, borderColor: LINE }}>
        {months.map((m) => (
          <View key={m.month} style={{ flexGrow: 1, flexBasis: 0, alignItems: "center", justifyContent: "flex-end", height: "100%", paddingHorizontal: 2 }}>
            {m.recorded && m.revenue > 0 && <Text style={{ fontSize: 6, color: GREY, marginBottom: 2 }}>{short(m.revenue, cur)}</Text>}
            <View style={{ width: "100%", height: `${m.revenue ? Math.max((m.revenue / max) * 80, 1.5) : 0}%`, backgroundColor: m.partial ? "#9cc3f0" : BAR, borderTopLeftRadius: 2, borderTopRightRadius: 2 }} />
          </View>
        ))}
      </View>
      <View style={{ flexDirection: "row", marginTop: 3 }}>
        {months.map((m) => (
          <Text key={m.month} style={{ flexGrow: 1, flexBasis: 0, textAlign: "center", fontSize: 6, color: GREY }}>
            {monthLabel(m.month).replace(" 20", " '")}
          </Text>
        ))}
      </View>
    </View>
  );
}

function Footer({ report, code, url }: { report: LenderReport; code: string; url: string }) {
  return (
    <View style={s.footer} fixed>
      <Text>
        {report.business.name} · generated {day(report.generatedAt)} by Morekisi · verify at {url} (code {code})
      </Text>
      <Text render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} />
    </View>
  );
}

function LenderDocument({ report, code, url }: { report: LenderReport; code: string; url: string }) {
  const cur = report.business.country.currency;
  const { business: b, summary: x } = report;
  const recorded = x.months.filter((m) => m.recorded);
  const lastDay = new Date(Date.parse(`${report.to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return (
    <Document title={`Business performance report · ${b.name}`} author="Morekisi">
      <Page size="A4" style={s.page}>
        <View style={s.header}>
          <View style={{ maxWidth: 300 }}>
            <Text style={s.shop}>{b.name}</Text>
            {b.tradingName && b.tradingName !== b.name && <Text style={s.muted}>{b.tradingName}</Text>}
            {b.address && <Text style={s.muted}>{b.address}</Text>}
            <Text style={s.muted}>{[b.phone, b.email].filter(Boolean).join(" · ")}</Text>
            {b.vatNumber && <Text style={s.muted}>VAT No: {b.vatNumber}</Text>}
            <Text style={s.muted}>
              {b.staff} {b.staff === 1 ? "person" : "people"} using the system · on Morekisi since {day(b.usingMorekisiSince)}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={s.title}>BUSINESS PERFORMANCE REPORT</Text>
            <Text style={s.muted}>
              {day(report.from)} to {day(lastDay)}
            </Text>
            <View style={s.verify}>
              <Text style={{ fontSize: 7, color: GREEN, fontFamily: "Helvetica-Bold" }}>VERIFY THIS REPORT</Text>
              <Text style={{ fontSize: 7 }}>{url}</Text>
              <Text style={{ fontSize: 7, color: GREY }}>Code {code}: shows the figures as recorded</Text>
            </View>
          </View>
        </View>

        <View style={s.grid}>
          <Stat label="Sales (period)" value={short(x.totals.revenue, cur)} note={`${x.monthsRecorded} complete month${x.monthsRecorded === 1 ? "" : "s"} recorded`} />
          <Stat label="Average monthly sales" value={money(x.avgMonthlyRevenue, cur)} note={x.growthPct === null ? "growth: needs 6 months" : `${x.growthPct >= 0 ? "+" : ""}${x.growthPct}% last 3 months`} />
          <Stat label="Gross margin" value={p(x.grossMarginPct)} note={`gross profit ${short(x.totals.grossProfit, cur)}`} />
          <Stat label="Net profit (period)" value={short(x.totals.netProfit, cur)} note={`${p(x.netMarginPct)} of sales · ${x.lossMonths} loss month${x.lossMonths === 1 ? "" : "s"}`} />
          <Stat label="Money in" value={short(x.totals.moneyIn, cur)} note="cash received, incl. debt payments" />
          <Stat label="Money out" value={short(x.totals.moneyOut, cur)} note="expenses and stock bought" />
          <Stat label="Trading days / month" value={x.avgTradingDays === null ? "—" : String(x.avgTradingDays)} note="days with at least one sale" />
          <Stat label="Paid traceably" value={p(x.traceablePct)} note="card, mobile money, bank" />
        </View>

        <Text style={s.h2}>Sales per month</Text>
        <SalesChart report={report} />
        <Text style={[s.muted, { fontSize: 7, marginTop: 3 }]}>The last bar (lighter) is the current month so far.</Text>

        <Text style={s.h2}>Notes</Text>
        {x.notes.map((n, i) => (
          <View key={i} style={s.note}>
            <Text style={{ width: 10 }}>•</Text>
            <Text style={{ flexGrow: 1, flexBasis: 0 }}>{n}</Text>
          </View>
        ))}
        <Footer report={report} code={code} url={url} />
      </Page>

      <Page size="A4" style={s.page}>
        <Text style={[s.h2, { marginTop: 0 }]}>Month by month</Text>
        <View style={s.th}>
          <Text style={s.cMonth}>MONTH</Text>
          <Text style={s.cNum}>INVOICES</Text>
          <Text style={s.cNum}>SALES</Text>
          <Text style={s.cNum}>GROSS PROFIT</Text>
          <Text style={s.cNum}>EXPENSES</Text>
          <Text style={s.cNum}>NET PROFIT</Text>
          <Text style={s.cNum}>MONEY IN</Text>
          <Text style={s.cNum}>MONEY OUT</Text>
        </View>
        {x.months.map((m) =>
          m.recorded ? (
            <View key={m.month} style={s.tr} wrap={false}>
              <Text style={s.cMonth}>
                {monthLabel(m.month)}
                {m.partial ? "*" : ""}
              </Text>
              <Text style={s.cNum}>{m.invoices}</Text>
              <Text style={s.cNum}>{formatMoney(m.revenue, cur)}</Text>
              <Text style={s.cNum}>{formatMoney(m.grossProfit, cur)}</Text>
              <Text style={s.cNum}>{formatMoney(m.expenses, cur)}</Text>
              <Text style={[s.cNum, m.netProfit < 0 ? { color: "#b91c1c" } : {}]}>{formatMoney(m.netProfit, cur)}</Text>
              <Text style={s.cNum}>{formatMoney(m.moneyIn, cur)}</Text>
              <Text style={s.cNum}>{formatMoney(m.moneyOut, cur)}</Text>
            </View>
          ) : (
            <View key={m.month} style={s.tr} wrap={false}>
              <Text style={s.cMonth}>{monthLabel(m.month)}</Text>
              <Text style={[s.cNum, s.muted, { flexGrow: 7 }]}>no records (before the business used Morekisi)</Text>
            </View>
          ),
        )}
        {recorded.length > 0 && (
          <View style={s.total}>
            <Text style={s.cMonth}>Total</Text>
            <Text style={s.cNum}>{recorded.reduce((t, m) => t + m.invoices, 0)}</Text>
            <Text style={s.cNum}>{formatMoney(x.totals.revenue, cur)}</Text>
            <Text style={s.cNum}>{formatMoney(x.totals.grossProfit, cur)}</Text>
            <Text style={s.cNum}>{formatMoney(x.totals.expenses, cur)}</Text>
            <Text style={s.cNum}>{formatMoney(x.totals.netProfit, cur)}</Text>
            <Text style={s.cNum}>{formatMoney(x.totals.moneyIn, cur)}</Text>
            <Text style={s.cNum}>{formatMoney(x.totals.moneyOut, cur)}</Text>
          </View>
        )}
        <Text style={[s.muted, { fontSize: 7, marginTop: 3 }]}>
          * current month so far. Sales include VAT; gross profit = sales excluding VAT less the cost of goods sold. Net profit = gross profit less expenses{" "}
          (excluding VAT for VAT-registered businesses). Money out includes stock bought ({formatMoney(x.totals.stockBought, cur)} in the period).
        </Text>

        <View style={{ flexDirection: "row", gap: 18, marginTop: 4 }}>
          <View style={{ flexGrow: 1, flexBasis: 0 }}>
            <Text style={s.h2}>Customers and payments</Text>
            {[
              ["Named customers who bought", String(x.customers.active)],
              ["Of them, bought more than once", p(x.customers.repeatPct)],
              ["Sales to walk-in customers", p(x.customers.walkInPct)],
              ["Biggest customer's share of sales", p(x.customers.top1Pct)],
              ["Top 5 customers' share of sales", p(x.customers.top5Pct)],
              ["Paid by card, mobile money or bank", p(x.traceablePct)],
              ["Sold on credit (account)", p(x.creditPct)],
            ].map(([k, v]) => (
              <View key={k} style={s.tr}>
                <Text style={{ flexGrow: 1 }}>{k}</Text>
                <Text>{v}</Text>
              </View>
            ))}

            <Text style={s.h2}>Stock</Text>
            <View style={s.tr}>
              <Text style={{ flexGrow: 1 }}>Stock on hand, at cost (today)</Text>
              <Text>{formatMoney(x.stockValue, cur)}</Text>
            </View>
          </View>

          <View style={{ flexGrow: 1, flexBasis: 0 }}>
            <Text style={s.h2}>Owed by customers (today)</Text>
            {x.debtors.buckets.map((d) => (
              <View key={d.label} style={s.tr}>
                <Text style={{ flexGrow: 1 }}>{d.label}</Text>
                <Text>{formatMoney(d.amount, cur)}</Text>
              </View>
            ))}
            <View style={s.total}>
              <Text style={{ flexGrow: 1 }}>Total owed</Text>
              <Text>{formatMoney(x.debtors.total, cur)}</Text>
            </View>

            <Text style={s.h2}>Owed to suppliers (today)</Text>
            <View style={s.tr}>
              <Text style={{ flexGrow: 1 }}>Not yet due</Text>
              <Text>{formatMoney(x.creditors.total - x.creditors.overdue, cur)}</Text>
            </View>
            <View style={s.tr}>
              <Text style={{ flexGrow: 1 }}>Past the due date</Text>
              <Text>{formatMoney(x.creditors.overdue, cur)}</Text>
            </View>
            <View style={s.total}>
              <Text style={{ flexGrow: 1 }}>Total owed to suppliers</Text>
              <Text>{formatMoney(x.creditors.total, cur)}</Text>
            </View>

            <Text style={s.h2}>Expenses by type (period)</Text>
            {x.expensesByCategory.length === 0 && <Text style={s.muted}>No expenses recorded.</Text>}
            {x.expensesByCategory.map((e) => (
              <View key={e.category} style={s.tr}>
                <Text style={{ flexGrow: 1 }}>{isCategory(e.category) ? CATEGORY_LABEL[e.category] : e.category}</Text>
                <Text>{formatMoney(e.amount, cur)}</Text>
              </View>
            ))}
          </View>
        </View>
        <Footer report={report} code={code} url={url} />
      </Page>
    </Document>
  );
}

export async function renderLenderPdf(report: LenderReport, code: string, url: string): Promise<Buffer> {
  return renderToBuffer(<LenderDocument report={report} code={code} url={url} />);
}
