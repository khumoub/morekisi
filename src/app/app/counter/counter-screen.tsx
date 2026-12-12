"use client";
import { methodName, type Country, type Currency } from "@/lib/countries";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  addToCart,
  cartCount,
  cartDiscount,
  discountBp,
  discountCart,
  overLimit,
  repriceCart,
  setPrice,
  cartTotal,
  changeDue,
  counterMethods,
  findByCode,
  lineTotal,
  searchProducts,
  setQty,
  shortages,
  type CartLine,
  type CounterMethod,
  type CounterProduct,
} from "@/lib/counter";
import { formatMoney, parseMoney } from "@/lib/money";
import { Button, buttonClass, Input, Notice } from "@/components/ui";
import { counterSale, linkBarcode, type CounterSaleResult } from "./actions";
import { discard, enqueue, loadQueue, newClientRef, retry, saveQueue, sendQueue, type QueuedSale, type SentSale } from "@/lib/offline-queue";

interface Customer {
  id: string;
  name: string;
  phone: string | null;
  trade?: boolean;
}

const ICON: Partial<Record<CounterMethod, string>> = { cash: "💵 ", card: "💳 ", eft: "🏦 ", credit: "📒 ", orange_money: "🟠 " };
const methodLabel = (m: CounterMethod, c: Country) => `${ICON[m] ?? "📱 "}${m === "credit" ? "On account" : m === "eft" ? "EFT" : methodName(m, c)}`;

// ── Camera scanning (BarcodeDetector: Chrome on Android, Edge, recent Safari) ──
interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
interface BarcodeDetectorCtor {
  new (opts?: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}
const WANTED = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93", "itf", "codabar", "qr_code"];
const detectorCtor = () => (typeof window !== "undefined" ? (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector : undefined);

function beep(ok = true) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = ok ? 1760 : 220;
    g.gain.value = 0.08;
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + (ok ? 0.08 : 0.25));
    o.onended = () => ctx.close();
  } catch {
    /* no sound is fine */
  }
  navigator.vibrate?.(ok ? 40 : [80, 60, 80]);
}

export function CounterScreen({
  products: initialProducts,
  customers,
  canLinkBarcodes,
  country,
  businessId,
  generatedAt,
  maxDiscountBp = null,
}: {
  products: CounterProduct[];
  customers: Customer[];
  canLinkBarcodes: boolean;
  country: Country;
  businessId: string;
  /** When the prices and stock on this page were loaded (shown when it's opened offline). */
  generatedAt: string;
  /** How far below the normal price staff may go (basis points); null for owners and managers. */
  maxDiscountBp?: number | null;
}) {
  const cur = country.currency;
  const [products, setProducts] = useState(initialProducts);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [query, setQuery] = useState("");
  const [unknownCode, setUnknownCode] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [checkout, setCheckout] = useState(false);
  const [method, setMethod] = useState<CounterMethod>("cash");
  const [tendered, setTendered] = useState("");
  const [customerQuery, setCustomerQuery] = useState("");
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [newCustomer, setNewCustomer] = useState<{ name: string; phone: string } | null>(null);
  const [sendInvoice, setSendInvoice] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [priceEdit, setPriceEdit] = useState<{ productId: string; text: string } | null>(null);
  const [percentOff, setPercentOff] = useState("");
  const [done, setDone] = useState<(CounterSaleResult & { change: number | null; method: CounterMethod; queued?: boolean; total: number }) | null>(null);
  const [pending, start] = useTransition();
  const searchRef = useRef<HTMLInputElement>(null);
  const { online, queue, sending, sent, setSent, queueSale, updateQueue, sync } = useOfflineQueue(businessId);

  const total = cartTotal(cart);
  const trade = !!customer?.trade;
  const discount = cartDiscount(cart);
  const tooMuchOff = maxDiscountBp === null ? [] : overLimit(cart, maxDiscountBp);
  const short = useMemo(() => new Set(shortages(cart, products).map((l) => l.productId)), [cart, products]);
  const results = useMemo(() => (query.trim().length >= 2 ? searchProducts(products, query) : []), [products, query]);
  const tenderedThebe = tendered.trim() ? parseMoney(tendered, cur) : null;
  const change = method === "cash" ? changeDue(total, tenderedThebe) : null;

  const refocus = useCallback(() => {
    // keep the cursor in the search box for USB scanners, but don't pop up the phone keyboard
    if (window.matchMedia("(pointer: fine)").matches) searchRef.current?.focus();
  }, []);

  const add = useCallback(
    (p: CounterProduct, how: "scan" | "tap") => {
      setCart((c) => addToCart(c, p, 1, trade));
      setQuery("");
      setUnknownCode(null);
      setFlash(`Added ${p.name}`);
      if (how === "scan") beep(true);
      refocus();
    },
    [refocus, trade],
  );

  /** A whole code arrived (scanner Enter, camera, or typed + Enter). */
  const onCode = useCallback(
    (raw: string, how: "scan" | "tap" = "scan") => {
      const code = raw.trim();
      if (!code) return;
      const hit = findByCode(products, code);
      if (hit) return add(hit, how);
      const found = searchProducts(products, code);
      if (found.length === 1) return add(found[0], how);
      if (found.length === 0) {
        beep(false);
        setUnknownCode(code);
        setQuery("");
      }
    },
    [products, add],
  );

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 1500);
    return () => clearTimeout(t);
  }, [flash]);

  // ── camera ──
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const onCodeRef = useRef(onCode);
  useEffect(() => {
    onCodeRef.current = onCode;
  }, [onCode]);

  useEffect(() => {
    if (!scanning) return;
    let stream: MediaStream | null = null;
    let stopped = false;
    let lastCode = "";
    let lastAt = 0;
    (async () => {
      const Ctor = detectorCtor();
      if (!Ctor) {
        setCameraError("This browser can't read barcodes with the camera. Use Chrome on Android, a USB scanner, or type the number under the barcode.");
        setScanning(false);
        return;
      }
      try {
        const supported = (await Ctor.getSupportedFormats?.()) ?? WANTED;
        const detector = new Ctor({ formats: WANTED.filter((f) => supported.includes(f)) });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (stopped) return;
        const video = videoRef.current!;
        video.srcObject = stream;
        await video.play();
        const tick = async () => {
          if (stopped) return;
          try {
            const codes = await detector.detect(video);
            const code = codes[0]?.rawValue;
            const now = Date.now();
            // the same item held in front of the camera shouldn't be added again and again
            if (code && (code !== lastCode || now - lastAt > 2000)) {
              lastCode = code;
              lastAt = now;
              onCodeRef.current(code, "scan");
            }
          } catch {
            /* a frame that couldn't be read */
          }
          setTimeout(tick, 200);
        };
        tick();
      } catch (e) {
        setCameraError(e instanceof Error && e.name === "NotAllowedError" ? "Allow camera access to scan barcodes." : "Couldn't start the camera.");
        setScanning(false);
      }
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [scanning]);

  // ── customers ──
  const customerResults = useMemo(() => {
    const q = customerQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    const digits = q.replace(/\D/g, "");
    return customers
      .filter((c) => c.name.toLowerCase().includes(q) || (digits.length >= 3 && (c.phone ?? "").replace(/\D/g, "").includes(digits)))
      .slice(0, 6);
  }, [customers, customerQuery]);

  /** A trade customer pays trade prices: the cart follows the customer chosen. */
  function chooseCustomer(c: Customer | null) {
    setCustomer(c);
    setCart((cart) => repriceCart(cart, products, !!c?.trade));
  }

  function savePrice() {
    if (!priceEdit) return;
    const p = parseMoney(priceEdit.text, cur);
    if (p !== null && p >= 0) setCart((c) => setPrice(c, priceEdit.productId, p));
    setPriceEdit(null);
  }

  function complete() {
    setError(null);
    const offline = !navigator.onLine;
    const input = {
      items: cart.map((l) => (l.price === l.listPrice ? { productId: l.productId, qty: l.qty } : { productId: l.productId, qty: l.qty, unitPrice: l.price })),
      method,
      customerId: customer?.id ?? null,
      newCustomer: !customer && newCustomer?.name.trim() ? newCustomer : null,
      // an invoice sent hours later would only confuse the customer
      sendInvoice: !offline && sendInvoice && !!(customer || newCustomer?.phone.trim()),
      clientRef: newClientRef(),
      soldAt: new Date().toISOString(),
      businessId,
      shownTotal: total,
    };
    // stock on this screen follows the sale, so the next customer sees shortages correctly
    const takeStock = () => setProducts((ps) => ps.map((p) => ({ ...p, available: p.available - (cart.find((l) => l.productId === p.id)?.qty ?? 0) })));
    const keep = () => {
      queueSale({ input: { ...input, sendInvoice: false }, total, method, customerName: customer?.name ?? newCustomer?.name.trim() ?? null, lines: cart.length, queuedAt: input.soldAt });
      takeStock();
      setDone({ change, method, total, queued: true, customer: null });
    };
    if (offline) return keep();
    start(async () => {
      let r: CounterSaleResult;
      try {
        r = await counterSale(input);
      } catch {
        return keep(); // the connection dropped on the way: keep it on the device
      }
      if (r.error) return setError(r.error);
      takeStock();
      setDone({ ...r, change, method, total });
    });
  }

  function newSale() {
    setCart([]);
    setCheckout(false);
    setMethod("cash");
    setTendered("");
    setCustomer(null);
    setPriceEdit(null);
    setPercentOff("");
    setCustomerQuery("");
    setNewCustomer(null);
    setSendInvoice(true);
    setError(null);
    setDone(null);
    setTimeout(refocus, 0);
    if (navigator.onLine && queue.some((q) => !q.error)) sync();
  }

  // ── sale kept on the device (no internet) ──
  if (done?.queued) {
    return (
      <div className="mx-auto max-w-md space-y-4 text-center">
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-6 dark:border-amber-900 dark:bg-amber-950">
          <p className="text-4xl">📥</p>
          <p className="mt-2 text-lg font-semibold">Sale saved on this device</p>
          <p className="text-3xl font-bold tabular-nums">{formatMoney(done.total, cur)}</p>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{methodLabel(done.method, country)}</p>
          {done.change !== null && done.change > 0 && (
            <p className="mt-3 text-xl font-semibold">
              Change: <span className="tabular-nums">{formatMoney(done.change, cur)}</span>
            </p>
          )}
        </div>
        <Notice>No internet right now. The sale is sent by itself when the connection is back, and gets its invoice number then. Don&apos;t clear this browser&apos;s data until then.</Notice>
        <Button className="w-full py-3" onClick={newSale} autoFocus>
          New sale
        </Button>
      </div>
    );
  }

  // ── sale finished ──
  if (done?.sale) {
    return (
      <div className="mx-auto max-w-md space-y-4 text-center">
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6 dark:border-emerald-900 dark:bg-emerald-950">
          <p className="text-4xl">✅</p>
          <p className="mt-2 text-lg font-semibold">Sale saved · {done.sale.invoiceNo}</p>
          <p className="text-3xl font-bold tabular-nums">{formatMoney(done.sale.total, cur)}</p>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            {methodLabel(done.method, country)}
            {done.customer ? ` · ${done.customer.name}` : ""}
          </p>
          {done.change !== null && done.change > 0 && (
            <p className="mt-3 text-xl font-semibold">
              Change: <span className="tabular-nums">{formatMoney(done.change, cur)}</span>
            </p>
          )}
        </div>
        {done.warning && <Notice tone="error">{done.warning}</Notice>}
        {done.invoice === "sending" && <Notice tone="success">📲 The invoice is on its way to {done.customer?.name} on WhatsApp.</Notice>}
        {done.invoice === "outside_window" && (
          <Notice>
            WhatsApp only lets the shop send a document within 24 hours of the customer&apos;s last message. Ask {done.customer?.name} to say &quot;hi&quot; to the shop&apos;s number,
            or print the invoice.
          </Notice>
        )}
        {done.invoice === "no_whatsapp" && <Notice>{done.customer?.name} has no WhatsApp number saved, so the invoice wasn&apos;t sent.</Notice>}
        <div className="flex gap-2">
          <a href={`/app/sales/${done.sale.id}/pdf`} target="_blank" rel="noreferrer" className={`${buttonClass("secondary")} flex-1 py-3`}>
            🧾 Invoice PDF
          </a>
          <Button className="flex-1 py-3" onClick={newSale} autoFocus>
            New sale
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl pb-32">
      <div className="mb-3 flex items-center justify-between">
        <h1 className="text-xl font-semibold">Counter sale</h1>
        <Link href="/app/sales" className="text-sm text-neutral-500 underline">
          Today&apos;s sales
        </Link>
      </div>

      <OfflineBar
        online={online}
        queue={queue}
        sending={sending}
        sent={sent}
        generatedAt={generatedAt}
        timeZone={country.timezone}
        cur={cur}
        country={country}
        onSync={sync}
        onRetry={(ref) => (updateQueue((q) => retry(q, ref)), sync())}
        onDiscard={(ref) => confirm("Delete this sale? It was never recorded, and the stock will not change.") && updateQueue((q) => discard(q, ref))}
        onClearSent={() => setSent([])}
      />

      {/* scan / search */}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onCode(query, "tap");
        }}
      >
        <Input
          ref={searchRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Scan, or type a barcode, code or name"
          autoFocus
          autoComplete="off"
          enterKeyHint="search"
          aria-label="Scan or search products"
          className="flex-1 py-3 text-base"
        />
        <Button type="button" variant="secondary" className="px-4 text-xl" aria-label="Scan with camera" onClick={() => (setCameraError(null), setScanning((s) => !s))}>
          {scanning ? "✕" : "📷"}
        </Button>
      </form>

      {scanning && (
        <div className="relative mt-3 overflow-hidden rounded-xl bg-black">
          <video ref={videoRef} className="aspect-video w-full object-cover" playsInline muted />
          <div className="pointer-events-none absolute inset-x-8 top-1/2 h-0.5 -translate-y-1/2 bg-red-500/80" />
          <p className="absolute inset-x-0 bottom-2 text-center text-xs text-white/80">Point at a barcode, it adds itself</p>
        </div>
      )}
      {cameraError && (
        <div className="mt-3">
          <Notice tone="error">{cameraError}</Notice>
        </div>
      )}
      {flash && <p className="mt-2 text-sm text-emerald-700 dark:text-emerald-400">✓ {flash}</p>}

      {results.length > 0 && (
        <ul className="mt-2 divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 bg-white dark:divide-neutral-800 dark:border-neutral-800 dark:bg-neutral-900">
          {results.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => add(p, "tap")} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-neutral-50 dark:hover:bg-neutral-800">
                <span>
                  <span className="font-medium">{p.name}</span>
                  <span className="block text-xs text-neutral-500">
                    {p.sku ?? ""}
                    {p.trackStock ? ` · ${p.available} ${p.unit} in stock` : ""}
                  </span>
                </span>
                <span className="tabular-nums">{formatMoney(p.price, cur)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {unknownCode && (
        <UnknownCode
          code={unknownCode}
          products={products}
          canLink={canLinkBarcodes}
          cur={cur}
          onClose={() => (setUnknownCode(null), refocus())}
          onLinked={(p) => {
            setProducts((ps) => ps.map((x) => (x.id === p.id ? { ...x, barcode: unknownCode } : x)));
            add({ ...p, barcode: unknownCode }, "tap");
          }}
        />
      )}

      {/* cart */}
      <div className="mt-4 space-y-2">
        {cart.length === 0 ? (
          <p className="rounded-xl border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
            Scan a barcode or search for a product to start a sale.
          </p>
        ) : (
          cart.map((l) => (
            <div key={l.productId} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900">
              <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                <p className="font-medium">{l.name}</p>
                {priceEdit?.productId === l.productId ? (
                  <form
                    className="mt-1 flex items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      savePrice();
                    }}
                  >
                    <div className="w-28">
                    <Input
                      aria-label={`Price of one ${l.name}`}
                      inputMode="decimal"
                      value={priceEdit.text}
                      onChange={(e) => setPriceEdit({ productId: l.productId, text: e.target.value })}
                      onBlur={savePrice}
                      autoFocus
                    />
                    </div>
                    <span className="text-xs text-neutral-500">/ {l.unit}</span>
                  </form>
                ) : (
                  <p className="text-xs text-neutral-500">
                    <button type="button" className="underline decoration-dotted" title="Change the price" onClick={() => setPriceEdit({ productId: l.productId, text: (l.price / 100).toFixed(2) })}>
                      {formatMoney(l.price, cur)}
                    </button>{" "}
                    / {l.unit}
                    {l.price !== l.listPrice && (
                      <>
                        <span className="ml-2 line-through">{formatMoney(l.listPrice, cur)}</span>
                        {l.price < l.listPrice && <span className="ml-1 text-emerald-700 dark:text-emerald-400">−{(discountBp(l.listPrice, l.price) / 100).toFixed(discountBp(l.listPrice, l.price) % 100 ? 1 : 0)}%</span>}
                      </>
                    )}
                    {trade && l.price === l.listPrice && products.find((p) => p.id === l.productId)?.tradePrice != null && <span className="ml-2 text-emerald-700 dark:text-emerald-400">trade price</span>}
                    {short.has(l.productId) && <span className="ml-2 text-amber-700 dark:text-amber-400">more than in stock</span>}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1">
                <button type="button" aria-label={`One less ${l.name}`} onClick={() => setCart((c) => setQty(c, l.productId, l.qty - 1))} className="h-10 w-10 rounded-lg border border-neutral-300 text-lg dark:border-neutral-700">
                  −
                </button>
                <input
                  aria-label={`Quantity of ${l.name}`}
                  inputMode="decimal"
                  value={l.qty}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (e.target.value === "" || Number.isFinite(n)) setCart((c) => (e.target.value === "" ? c : setQty(c, l.productId, n)));
                  }}
                  className="h-10 w-14 rounded-lg border border-neutral-300 bg-transparent text-center tabular-nums dark:border-neutral-700"
                />
                <button type="button" aria-label={`One more ${l.name}`} onClick={() => setCart((c) => setQty(c, l.productId, l.qty + 1))} className="h-10 w-10 rounded-lg border border-neutral-300 text-lg dark:border-neutral-700">
                  +
                </button>
              </div>
              <p className="ml-auto w-24 text-right font-medium tabular-nums">{formatMoney(lineTotal(l), cur)}</p>
            </div>
          ))
        )}
      </div>

      {/* checkout */}
      {checkout && cart.length > 0 && (
        <div className="mt-6 space-y-5 rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
          <div>
            <label className="mb-2 block text-sm font-medium" htmlFor="percent-off">
              Discount on the whole sale
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-20">
                <Input id="percent-off" inputMode="decimal" value={percentOff} onChange={(e) => setPercentOff(e.target.value)} placeholder="0" />
              </div>
              <span className="text-sm">% off</span>
              <Button
                variant="secondary"
                onClick={() => {
                  const n = Number(percentOff.trim() || "0");
                  if (Number.isFinite(n) && n >= 0 && n <= 100) setCart((c) => discountCart(c, n));
                }}
              >
                Apply
              </Button>
              {maxDiscountBp !== null && <span className="text-xs text-neutral-500">Up to {maxDiscountBp / 100}% without a manager. Tap a price to change one line.</span>}
            </div>
            {discount > 0 && <p className="mt-2 text-sm text-emerald-700 dark:text-emerald-400">{formatMoney(discount, cur)} off the normal prices.</p>}
            {tooMuchOff.length > 0 && (
              <Notice tone="error">
                {tooMuchOff.map((l) => l.name).join(", ")} {tooMuchOff.length === 1 ? "is" : "are"} more than {maxDiscountBp! / 100}% off. An owner or manager has to make this sale, or lower the discount.
              </Notice>
            )}
          </div>

          <div>
            <p className="mb-2 text-sm font-medium">How did they pay?</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {counterMethods(country).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMethod(m)}
                  aria-pressed={method === m}
                  className={`rounded-lg border px-3 py-3 text-sm ${method === m ? "border-emerald-600 bg-emerald-50 font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "border-neutral-300 dark:border-neutral-700"}`}
                >
                  {methodLabel(m, country)}
                </button>
              ))}
            </div>
          </div>

          {method === "cash" && (
            <div>
              <label className="mb-2 block text-sm font-medium" htmlFor="tendered">
                Cash received
              </label>
              <div className="flex flex-wrap gap-2">
                <Input id="tendered" inputMode="decimal" value={tendered} onChange={(e) => setTendered(e.target.value)} placeholder={(total / 100).toFixed(2)} className="w-32 py-3 text-base" />
                {quickCash(total).map((v) => (
                  <button key={v} type="button" onClick={() => setTendered((v / 100).toFixed(2))} className="rounded-lg border border-neutral-300 px-3 text-sm tabular-nums dark:border-neutral-700">
                    {v === total ? "Exact" : formatMoney(v, cur)}
                  </button>
                ))}
              </div>
              {tenderedThebe !== null &&
                (change === null ? (
                  <p className="mt-2 text-sm text-red-700 dark:text-red-400">That&apos;s less than {formatMoney(total, cur)}.</p>
                ) : (
                  <p className="mt-2 text-lg font-semibold">
                    Change: <span className="tabular-nums">{formatMoney(change, cur)}</span>
                  </p>
                ))}
            </div>
          )}

          <div>
            <p className="mb-2 text-sm font-medium">Customer {method === "credit" ? "(needed for a sale on account)" : "(optional)"}</p>
            {customer ? (
              <div className="flex items-center justify-between rounded-lg bg-neutral-100 px-3 py-2 dark:bg-neutral-800">
                <span>
                  {customer.name}
                  {customer.trade && <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">trade prices</span>}
                  {customer.phone && <span className="ml-2 text-xs text-neutral-500">{customer.phone}</span>}
                </span>
                <button type="button" className="text-sm underline" onClick={() => chooseCustomer(null)}>
                  Change
                </button>
              </div>
            ) : newCustomer ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <Input placeholder="Name" value={newCustomer.name} onChange={(e) => setNewCustomer({ ...newCustomer, name: e.target.value })} autoFocus />
                <Input placeholder="WhatsApp number (optional)" inputMode="tel" value={newCustomer.phone} onChange={(e) => setNewCustomer({ ...newCustomer, phone: e.target.value })} />
                <button type="button" className="text-left text-sm underline" onClick={() => setNewCustomer(null)}>
                  Find an existing customer instead
                </button>
              </div>
            ) : (
              <>
                <Input placeholder="Search by name or phone" value={customerQuery} onChange={(e) => setCustomerQuery(e.target.value)} autoComplete="off" />
                {customerResults.length > 0 && (
                  <ul className="mt-1 divide-y divide-neutral-200 rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                    {customerResults.map((c) => (
                      <li key={c.id}>
                        <button type="button" className="w-full px-3 py-2 text-left hover:bg-neutral-50 dark:hover:bg-neutral-800" onClick={() => (chooseCustomer(c), setCustomerQuery(""))}>
                          {c.name} <span className="text-xs text-neutral-500">{c.phone ?? ""}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <button type="button" className="mt-2 text-sm underline" onClick={() => setNewCustomer({ name: customerQuery.replace(/[\d+]/g, "").trim(), phone: customerQuery.replace(/[^\d+ ]/g, "").trim() })}>
                  + New customer
                </button>
              </>
            )}
            {(customer || newCustomer?.phone.trim()) && (
              <label className="mt-3 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={sendInvoice} onChange={(e) => setSendInvoice(e.target.checked)} />
                Send the invoice on WhatsApp
              </label>
            )}
          </div>

          {error && <Notice tone="error">{error}</Notice>}
        </div>
      )}

      {/* total bar */}
      {cart.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-neutral-200 bg-white/95 p-3 backdrop-blur dark:border-neutral-800 dark:bg-neutral-900/95">
          <div className="mx-auto flex max-w-2xl items-center gap-3">
            <div className="flex-1">
              <p className="text-xs text-neutral-500">
                {cartCount(cart)} item{cartCount(cart) === 1 ? "" : "s"}
                {!checkout && (
                  <button type="button" className="ml-3 underline" onClick={() => confirm("Clear this sale?") && newSale()}>
                    Clear
                  </button>
                )}
              </p>
              <p className="text-2xl font-bold tabular-nums">{formatMoney(total, cur)}</p>
            </div>
            {checkout ? (
              <>
                <Button variant="secondary" className="py-3" onClick={() => setCheckout(false)} disabled={pending}>
                  Back
                </Button>
                <Button className="px-6 py-3 text-base" onClick={complete} disabled={pending || tooMuchOff.length > 0 || (method === "credit" && !customer && !newCustomer?.name.trim())}>
                  {pending ? "Saving…" : "Complete sale"}
                </Button>
              </>
            ) : (
              <Button className="px-6 py-3 text-base" onClick={() => setCheckout(true)}>
                Charge {formatMoney(total, cur)}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Exact, then the next round notes a customer is likely to hand over (at the scale of the total, so it works for any currency). */
function quickCash(total: number): number[] {
  const out = [total];
  const steps = [1, 2, 5].flatMap((d) => [1e3, 1e4, 1e5, 1e6, 1e7].map((p) => d * p)).sort((a, b) => a - b);
  for (const step of steps.filter((s) => s * 10 >= total)) {
    const v = Math.ceil(total / step) * step;
    if (v > total && !out.includes(v)) out.push(v);
  }
  return out.slice(0, 4);
}

function UnknownCode({
  code,
  products,
  canLink,
  onClose,
  onLinked,
  cur,
}: {
  cur: Currency;
  code: string;
  products: CounterProduct[];
  canLink: boolean;
  onClose: () => void;
  onLinked: (p: CounterProduct) => void;
}) {
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const matches = q.trim().length >= 2 ? searchProducts(products.filter((p) => !p.barcode), q, 6) : [];
  return (
    <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm">
          No product has the code <span className="font-mono font-semibold">{code}</span>.
        </p>
        <button type="button" onClick={onClose} className="text-sm underline">
          Close
        </button>
      </div>
      {canLink ? (
        <>
          <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">Which product is it? It will scan straight away next time.</p>
          <Input className="mt-2" placeholder="Search products without a barcode" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          {matches.map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={pending}
              className="mt-1 block w-full rounded-lg bg-white px-3 py-2 text-left text-sm hover:bg-neutral-50 dark:bg-neutral-900"
              onClick={() =>
                start(async () => {
                  const r = await linkBarcode(p.id, code);
                  if (r.error) setError(r.error);
                  else onLinked(p);
                })
              }
            >
              {p.name} <span className="text-neutral-500">· {formatMoney(p.price, cur)}</span>
            </button>
          ))}
          {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
          <p className="mt-2 text-xs text-neutral-500">
            New product?{" "}
            <Link href="/app/products/new" className="underline">
              Add it
            </Link>{" "}
            and put {code} in its barcode field.
          </p>
        </>
      ) : (
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">Search for it by name instead, and ask a manager to add the barcode.</p>
      )}
    </div>
  );
}

/** Keeps offline sales in localStorage and sends them when the connection is back. */
function useOfflineQueue(businessId: string) {
  const [online, setOnline] = useState(true);
  const [queue, setQueue] = useState<QueuedSale[]>([]);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<SentSale[]>([]);
  const busy = useRef(false);
  const queueRef = useRef<QueuedSale[]>([]);

  const store = useCallback(() => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  }, []);

  const updateQueue = useCallback(
    (f: (q: QueuedSale[]) => QueuedSale[]) => {
      const s = store();
      // re-read first: another tab may have changed it
      const next = f(s ? loadQueue(s, businessId) : queueRef.current);
      if (s) saveQueue(s, businessId, next);
      queueRef.current = next;
      setQueue(next);
    },
    [businessId, store],
  );

  const sync = useCallback(async () => {
    if (busy.current || !navigator.onLine) return;
    const s = store();
    const waiting = (s ? loadQueue(s, businessId) : queueRef.current).filter((q) => !q.error);
    if (!waiting.length) return;
    busy.current = true;
    setSending(true);
    try {
      const r = await sendQueue(waiting, counterSale);
      const done = new Set(r.sent.map((x) => x.clientRef));
      const after = new Map(r.queue.map((q) => [q.input.clientRef, q]));
      // merge with anything queued while sending
      updateQueue((q) => q.filter((x) => !done.has(x.input.clientRef)).map((x) => after.get(x.input.clientRef) ?? x));
      if (r.sent.length) setSent((p) => [...p, ...r.sent]);
      if (r.offline) setOnline(false);
    } finally {
      busy.current = false;
      setSending(false);
    }
  }, [businessId, store, updateQueue]);

  useEffect(() => {
    const s = store();
    const q = s ? loadQueue(s, businessId) : [];
    queueRef.current = q;
    setQueue(q);
    setOnline(navigator.onLine);
    // refresh the copy of this page kept for offline use (prices, stock, customers)
    if (navigator.onLine) navigator.serviceWorker?.ready.then((r) => r.active?.postMessage("save-counter")).catch(() => {});
    const up = () => (setOnline(true), sync());
    const down = () => setOnline(false);
    const fromOtherTab = (e: StorageEvent) => {
      if (e.key && s && e.key.endsWith(businessId)) {
        queueRef.current = loadQueue(s, businessId);
        setQueue(queueRef.current);
      }
    };
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    window.addEventListener("storage", fromOtherTab);
    sync();
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      window.removeEventListener("storage", fromOtherTab);
    };
  }, [businessId, store, sync]);

  // "online" events are unreliable on a weak signal: keep trying while sales are waiting
  const waiting = queue.some((q) => !q.error);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => {
      if (navigator.onLine) setOnline(true);
      sync();
    }, 30_000);
    return () => clearInterval(t);
  }, [waiting, sync]);

  const queueSale = useCallback((sale: QueuedSale) => updateQueue((q) => enqueue(q, sale)), [updateQueue]);
  return { online, queue, sending, sent, setSent, queueSale, updateQueue, sync };
}

function OfflineBar({
  online,
  queue,
  sending,
  sent,
  generatedAt,
  timeZone,
  cur,
  country,
  onSync,
  onRetry,
  onDiscard,
  onClearSent,
}: {
  online: boolean;
  queue: QueuedSale[];
  sending: boolean;
  sent: SentSale[];
  generatedAt: string;
  timeZone: string;
  cur: Currency;
  country: Country;
  onSync: () => void;
  onRetry: (clientRef: string) => void;
  onDiscard: (clientRef: string) => void;
  onClearSent: () => void;
}) {
  const waiting = queue.filter((q) => !q.error);
  const refused = queue.filter((q) => q.error);
  const time = (iso: string) => {
    const d = new Date(iso);
    const day = (x: Date) => x.toLocaleDateString("en-GB", { timeZone });
    const opts: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", timeZone };
    return day(d) === day(new Date()) ? d.toLocaleTimeString("en-GB", opts) : d.toLocaleString("en-GB", { ...opts, day: "numeric", month: "short" });
  };
  if (online && !queue.length && !sent.length) return null;
  return (
    <div className="mb-3 space-y-2">
      {(!online || waiting.length > 0) && (
        <div role="status" className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-3 text-sm ${online ? "bg-sky-50 text-sky-900 dark:bg-sky-950 dark:text-sky-200" : "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200"}`}>
          <span>
            {online ? "🌐 Online" : "📴 Offline: sales are saved on this device"}
            {waiting.length > 0 && ` · ${waiting.length} sale${waiting.length === 1 ? "" : "s"} waiting to send`}
            {!online && <span className="block text-xs opacity-80">Prices and stock as of {time(generatedAt)}</span>}
          </span>
          {online && waiting.length > 0 && (
            <button type="button" className="underline" onClick={onSync} disabled={sending}>
              {sending ? "Sending…" : "Send now"}
            </button>
          )}
        </div>
      )}
      {refused.map((q) => (
        <div key={q.input.clientRef} className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm dark:border-red-900 dark:bg-red-950">
          <p>
            <span className="font-medium">Not recorded:</span> {formatMoney(q.total, cur)} · {methodLabel(q.method as CounterMethod, country)} · {time(q.queuedAt)}
            {q.customerName ? ` · ${q.customerName}` : ""}
          </p>
          <p className="text-red-800 dark:text-red-300">{q.error}</p>
          <div className="mt-2 flex gap-3">
            <button type="button" className="underline" onClick={() => onRetry(q.input.clientRef)}>
              Try again
            </button>
            <button type="button" className="underline" onClick={() => onDiscard(q.input.clientRef)}>
              Delete
            </button>
          </div>
        </div>
      ))}
      {sent.length > 0 && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm dark:border-emerald-900 dark:bg-emerald-950">
          <div className="flex items-center justify-between">
            <p className="font-medium">✅ Sent {sent.length} offline sale{sent.length === 1 ? "" : "s"}</p>
            <button type="button" className="underline" onClick={onClearSent}>
              OK
            </button>
          </div>
          <ul className="mt-1">
            {sent.map((x) => (
              <li key={x.clientRef}>
                <a className="underline" href={`/app/sales/${x.saleId}/pdf`} target="_blank" rel="noreferrer">
                  {x.invoiceNo}
                </a>{" "}
                · {formatMoney(x.total, cur)}
                {x.warning && <span className="block text-amber-800 dark:text-amber-300">{x.warning}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
