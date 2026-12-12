# Morekisi

*Your Business. Your WhatsApp. One Platform.*

Morekisi turns a shop's WhatsApp number into its **online shop**, its **customer book (CRM)** and its **back office (ERP)**. Customers browse, ask for quotes and order on WhatsApp. Staff record sales, stock and payments on WhatsApp. The owner sees everything on a dashboard.

The first market is hardware shops and small wholesalers in Botswana. See [`SPEC.md`](SPEC.md) for the full product specification and build plan.

## Status: Phases 1, 2 and 3 complete, multi-tenant SaaS

| Done | |
|---|---|
| ✅ Database: products, stock ledger, customers, sales, quotations, payments, orders with approval, reserved stock, cash-up, conversations, RLS | `supabase/migrations/0001–0003` |
| ✅ WhatsApp webhook, message routing (staff → back office, customers → storefront), bot/person handover | `src/app/api/whatsapp`, `src/lib/engine` |
| ✅ Back office: `stock …`, `price …`. Storefront: menu, catalogue, product questions, quote requests | `src/lib/office`, `src/lib/store` |
| ✅ **Dashboard sign-in** with phone number + one-time code, delivered on WhatsApp (Supabase Send SMS hook) | `src/app/login`, `src/app/api/auth/whatsapp-otp` |
| ✅ **Onboarding**: create a shop and become its owner; staff are linked automatically when they first sign in | `src/app/onboarding`, `0004_dashboard.sql` |
| ✅ **Roles enforced in the database**: only owners/managers edit products and see cost prices; only owners change settings, staff and WhatsApp; the stock ledger can't be edited | `0004_dashboard.sql` |
| ✅ **Products**: list, search, low-stock filter, add/edit, stock correction with reason, movement history | `src/app/app/products` |
| ✅ **Spreadsheet import** with column auto-detection, line-by-line problems, preview; re-import updates prices and sets stock to the count | `src/lib/csv`, `src/app/app/products/import` |
| ✅ **Settings**: shop details, VAT and invoice footer, welcome message, order approval, delivery areas and fees, owner controls | `src/app/app/settings` |
| ✅ **Staff**: add by phone with a role, change roles, remove access (can't remove yourself or the last owner) | `src/app/app/settings/staff` |
| ✅ **WhatsApp connection** per shop; access tokens stored encrypted in Supabase Vault | `src/app/app/settings/whatsapp` |
| ✅ **AI understands staff messages** in everyday English and Setswana (sales, payments, stock in, stock/price checks, balances, reports, open questions, yes/no). Works with Claude, OpenAI or DeepSeek; keyword fallback if the AI is off or down | `src/lib/ai` |
| ✅ **Sales on WhatsApp**: products and customers matched against the shop's data, asks "which one?" when unsure, summary with **Confirm / Cancel**, stock and credit-limit warnings, discount limit for staff | `src/lib/office` |
| ✅ **Invoice PDFs** (tax invoice with VAT breakdown) sent straight back in the chat | `src/lib/pdf` |
| ✅ **Payments and stock in** on WhatsApp with confirmation; receipts numbered RCPT-… | `src/lib/office/flows.ts` |
| ✅ **Reports and questions**: "sales today", "who owes us", "what sold best this month?". Answers come only from real data; staff never see profit | `src/lib/office/answers.ts` |
| ✅ **Quotations on WhatsApp**: "quote Tlotlo 100 bricks…" → confirm → quotation PDF; "QT-00012 accepted, cash" → sale at the quoted prices + invoice | `src/lib/office/flows.ts`, `0006_quotes_statements.sql` |
| ✅ **Dashboard: Sales** (invoice PDFs, void with reason), **Quotations** (PDF, convert to sale), **Customers** (balances, owing filter, account history, statement PDF, credit limits) | `src/app/app/sales`, `quotations`, `customers` |
| ✅ **Chat simulator** (local): talk to the bot as staff or a customer without WhatsApp | `src/app/app/simulator` |
| ✅ Staff can't read sale or purchase costs, even through the database API | `0006_quotes_statements.sql` |
| ✅ **Customers order on WhatsApp**: browse → quantity → cart → delivery (area fees) or collection → order | `src/lib/store` |
| ✅ **Order approval**: Accept/Reject on WhatsApp or the Orders page; ready / out for delivery / delivered → invoice to the customer | `src/lib/orders`, `src/app/app/orders` |
| ✅ **Inbox**: reply to customers from the dashboard, take over from the bot and hand back | `src/app/app/inbox` |
| ✅ **Owner approvals** for big staff discounts and large credit sales (Approve/Decline on WhatsApp) | `src/lib/office/flows.ts` |
| ✅ **Cash-up on WhatsApp** with expected vs declared and shortfall alerts | `src/lib/office/flows.ts` |
| ✅ **Reports** (sales per day, profit, payment methods, staff, best sellers, cash-ups, debtor ageing) and the **evening summary** to owners (`/api/cron/daily`, hourly; or "send now") | `src/app/app/reports`, `src/lib/reports` |
| ✅ **Public shop page** (`/s/<shop>`, opt-in) with "Order on WhatsApp" buttons, and printable QR codes for the page and the chat | `src/app/s`, Settings |
| ✅ **Payment reminders** (automatic every N days above a minimum balance, daytime only) and **promotions** to customer groups with "bought since" tracking; customers reply STOP/START | `src/lib/crm`, `src/app/app/marketing` |
| ✅ **Suppliers and purchase orders**: reorder suggestions from low stock, PURCHASE ORDER PDF sent to the supplier on WhatsApp, receive (incl. short deliveries) → stock and cost prices updated; "received PO-00003" on WhatsApp | `src/app/app/purchases`, `0011_purchasing.sql` |
| ✅ **Driver deliveries**: drivers (WhatsApp only) get assigned deliveries with address, map link and amount to collect; Picked up → Delivered + payment → invoice to the customer; photo proof | `src/lib/driver`, `0012_drivers.sql` |
| ✅ **Lay-bye**: goods set aside, deposit and instalments (WhatsApp or dashboard, counted in cash-up when paid), collected → invoice; customers see progress under "my account" | `0013_layby.sql`, `src/app/app/laybys` |
| ✅ **Online payment links** (gateway plug-in; built-in *test* gateway locally): "Pay now" in order confirmations, "my balance", reminders and lay-byes; paid orders complete automatically; webhook retries are safe; lay-bye overpayments become account credit | `src/lib/payments`, `0014_payment_links.sql` |
| ✅ **Voice notes** (staff and customers): transcribed (speech-to-text plug-in, OpenAI adapter; product names as hints), echoed as "I heard: …", then handled like typed text; transcript stored for the inbox | `src/lib/stt`, `src/lib/engine/handle.ts` |
| ✅ **Phase 2 complete.** | |
| ✅ **Expenses**: typed on WhatsApp ("paid 350 for diesel, cash") or a **receipt photo** read by the AI (Claude/OpenAI; with DeepSeek or no AI, staff type the amount); confirm → saved with the photo; cash expenses come out of the expected cash at cash-up; owners alerted when staff record one; dashboard page by month and category with receipt upload; **net profit** in reports | `src/lib/ai/receipt.ts`, `0015_expenses.sql`, `src/app/app/expenses` |
| ✅ **Stock counts**: "count: cement 48, rebar y12 30" on WhatsApp shows counted vs system, then adjusts stock; staff counts that change stock need an owner/manager's approval; dashboard count sheet; history with the value of differences at cost | `0016_stock_counts.sql`, `src/app/app/products/count` |
| ✅ **Staff time and commission**: "in" / "out" on WhatsApp (clock-out shows hours and the day's sales), "my sales this month" with commission; Reports → Staff shows who's at work, days, hours, sales and commission per person; owners set commission %; managers can clock out someone who forgot | `0017_staff_time.sql`, `src/lib/office/staff-time.ts`, `src/app/app/reports/staff` |
| ✅ **Accounting export**: sales, sales lines, money received and expenses as CSV for any date range (Excel/Sage/QuickBooks/Pastel-friendly, formula-safe), plus a VAT summary (output VAT on sales − input VAT on expense slips) | `src/lib/reports/export.ts`, `src/app/app/reports/export` |
| ✅ **Loyalty points** (opt-in, Shop settings): earned on money customers actually pay (paid sales, account and lay-bye payments, online payments; taken back if a sale is voided); "Kabelo redeems 200 points" turns them into account credit and tells the customer; points in balances and the customer's "my account" | `0018_loyalty.sql` |
| ✅ **Branches and stock transfers**: every shop has a main branch; staff are assigned a branch and their sales, stock received and counts are recorded there; "send 20 cement to Tlokweng" on WhatsApp (staff transfers need approval) or the Transfers page; stock answers and the transfers page show stock per branch; counts are per branch | `0019_branches.sql`, `src/app/app/settings/branches`, `src/app/app/products/transfers` |
| ✅ **Phase 3 complete.** Next: Phase 4 (network features: financing, supplier network, marketplace, benchmarks) needs partners and real shops' data first | |
| ✅ **Multi-tenant SaaS**: any business signs up from the home page ("Start your 14-day free trial") and gets its own private account, data (database row-level security, tested across tenants) and WhatsApp number; an owner can run several businesses (switcher, "+ New business") | `0020_saas.sql`, `supabase/tests/test_saas.sql` |
| ✅ **Plans and limits** (Starter / Growth / Pro, prices in the `plans` table): people, branches and products are capped by the plan in the database; monthly AI allowance (after it the bot keeps working with simple commands); WhatsApp messages and AI use metered per shop per month | `0020_saas.sql`, `src/lib/billing` |
| ✅ **Billing page** for owners (`/billing`): plan, status, usage meters, choose/switch plan (downgrades refused if over the limits), how to pay, "I've paid" with reference, history. Trial/renewal banner in the dashboard | `src/app/billing` |
| ✅ **Paused shops**: when the trial ends, a subscription is 7 days overdue, or a shop is suspended, the dashboard shows only the billing page and the bot stops answering (customers' messages are kept; staff are told why; the owner gets the renewal link). Data is never deleted | `src/lib/billing/access.ts`, `src/lib/engine/handle.ts` |
| ✅ **WhatsApp usernames** (people can hide their number from businesses since 2026): staff and customers are recognised by their WhatsApp user id as well as their phone (learned automatically whenever both arrive); replies to hidden numbers go to the user id; re-issued ids (number changes) move the shop's records across; staff who hide their number before ever messaging link it with a one-time code from the Staff page ("join 123456", single use, 24 h, 5 tries per chat). Link codes and user ids are hidden from the browser API | `0021_whatsapp_usernames.sql`, `src/lib/whatsapp/inbound.ts` |
| ✅ **Back-in-stock alerts**: a customer who finds a product sold out taps "🔔 Tell me when it's in"; when stock arrives (WhatsApp stock-in, purchase orders, corrections, counts, imports, hourly in the daytime) each is messaged once with an "Order now" button. Outside WhatsApp's 24-hour window it uses the `WHATSAPP_STOCK_TEMPLATE` template if set, otherwise waits; requests lapse after 30 days. The product page shows how many are waiting | `0022_stock_alerts_barcodes.sql`, `src/lib/store/back-in-stock.ts` |
| ✅ **"Same as last time" and "where's my order?"** for customers: "reorder", "the usual", "same again" put the last order back in the cart at today's prices; "where's my order?" shows the open order in full (items, collection/delivery, driver, what happens next) with an "Order the same" button | `src/lib/store/index.ts` |
| ✅ **Counter sale screen** (`/app/counter`, phone-friendly): scan with the phone camera, a USB/Bluetooth scanner or search; quantities, stock warnings, cash change, every payment method, optional or new customer, sale on account; saved like any sale (stock, cash-up, reports, balances); invoice PDF or on WhatsApp. Unknown barcodes can be linked to a product on the spot; products have a barcode field | `src/app/app/counter`, `src/lib/counter.ts` |
| ✅ **Offline till** for power cuts and weak signal: Morekisi can be added to the phone's home screen and opens on the counter. The counter page is saved on the device (and refreshed whenever it's opened online), so it opens and sells with no internet. Sales made offline are kept on the device, marked "waiting to send", and sent by themselves, oldest first, when the connection is back; they then get their invoice numbers. Each sale carries its own reference, so a sale sent twice (lost reply, reopened tab) is recorded once. A sale keeps the time it was made, so it lands on the right day's cash-up; a phone clock running ahead counts as now, and sales over 30 days old are refused. A sale the server refuses (e.g. a product was switched off) stays on screen to try again or delete, and a price that changed in the meantime is flagged. Signing out deletes the saved till from the phone | `0033_offline_sales.sql`, `public/sw.js`, `src/lib/offline-queue.ts`, `src/app/app/counter` |
| ✅ **Facebook Messenger and Instagram in the Inbox**: connect the shop's Page (and the Instagram account linked to it) under Settings → Facebook & Instagram; messages, photos, story replies and button taps arrive on `/api/meta` next to WhatsApp chats with a channel badge; the team replies from the Inbox (24 hours after the customer's last message, or 7 days with `META_HUMAN_AGENT=true` once Meta approves Human Agent). Replies typed in Meta's own apps show too. Page tokens are kept in Vault; social-only customers never get WhatsApp broadcasts | `0023_social_inbox.sql`, `src/lib/social`, `src/app/api/meta` |
| ✅ **WhatsApp message allowances and Meta costs**: every message a shop sends is counted by Meta's price category (replies in open chats, utility, marketing, authentication); plans include a monthly allowance (Starter 1,000 · Growth 4,000 · Pro 15,000); over it only promotions stop. Owners are warned on WhatsApp at 80% and 100%, and Plan & billing shows an estimate of Meta's charges (first 1,000 replies free, then per message). Prices are editable at `/admin` | `0024_message_allowance.sql`, `src/lib/billing/messages.ts` |
| ✅ **Orange Money payments**: a shop connects its own Orange Money merchant account (Settings → Online payments; details kept in Vault), so the "Pay now" links in order confirmations, balances, reminders and lay-byes pay the shop directly. Owners can pay their Morekisi subscription with Orange Money from Plan & billing (1, 3, 6 or 12 months; Morekisi's merchant account in `ORANGE_MONEY_*`). A payment counts only after Orange's status check says SUCCESS; notifications are matched by the token Orange issued, and the return page checks too, so a lost notification doesn't lose a payment | `0025_orange_money.sql`, `src/lib/payments/orange-money*.ts` |
| ✅ **Checkout form (WhatsApp Flows)**: with one click on Settings → WhatsApp, Morekisi publishes a WhatsApp Flow in the shop's WhatsApp Business Account, and checkout becomes one in-chat form (delivery or collection, area from the shop's list, address) instead of three questions. Fees still come from the database, not the form; a delivery without an address asks for it (or a shared location); typing "delivery" / "collect" keeps working, and shops without a Flow get the step-by-step questions. The chat simulator shows the form too | `0026_whatsapp_flows.sql`, `src/lib/whatsapp/flows.ts` |
| ✅ **Service businesses and bookings**: at sign-up a business chooses *We sell products*, *We offer services* or *Both* (changeable in Shop settings); the dashboard and the WhatsApp menu follow (Bookings instead of Orders, Services instead of Products). Services have a price, a duration and an optional deposit. Customers book on WhatsApp ("book a haircut" or 📅 Book): service → who with (or anyone available) → day → time, from opening hours, each person's own hours and existing bookings; "my bookings" to change the time or cancel. A deposit holds the slot for 2 hours with a payment link (Orange Money or the gateway) and is released if unpaid; a paid deposit becomes account credit and comes off the price. Double bookings are impossible (locked and checked in the database, plus an exclusion constraint). Staff and owners are told about new, moved and cancelled bookings; customers get a reminder the day before (daytime) and ~2 hours before (`WHATSAPP_BOOKING_TEMPLATE` outside the 24-hour window). Dashboard: Bookings day view per person with Done (records the sale, any payment method), No-show and Cancel, and a form for phone and walk-in bookings; Staff page: who takes bookings and their hours | `0027_services_bookings.sql`, `src/lib/bookings`, `src/lib/store/bookings.ts`, `src/app/app/bookings` |
| ✅ **Job cards (repairs)**: for mechanics, phone and appliance repairers, tailors and other businesses that work on a customer's item (Jobs in the dashboard for services businesses). Intake records the customer, the item and its registration/IMEI/serial, the problem, a promised date, who's doing it and up to 4 photos of its condition. Staff add parts (from stock) and labour; the customer gets the quote on WhatsApp with ✅ Approve / ❌ Decline (or replies YES/NO, which also works for the `WHATSAPP_JOB_TEMPLATE` sent outside the 24-hour window), and the owner and mechanic are told the answer. Customers can ask "is my car ready?" or "my jobs". Mark ready sends a ready-for-collection message with a pay link; money paid online becomes account credit. Collected records one invoice for parts and labour (parts come out of stock) with any payment method | `0028_job_cards.sql`, `src/lib/jobs`, `src/lib/store/jobs.ts`, `src/app/app/jobs` |
| ✅ **Proof of payment checking**: when a customer sends a screenshot of an Orange Money, MyZaka or Smega message or a bank transfer, it's read (with an AI key that reads photos: amount, channel, reference, date, who was paid, whether it succeeded), matched to what they owe (an order, job, booking deposit, lay-bye or account balance; by the number they wrote, the amount, or the only thing open) and checked for warning signs: the same picture or reference used before (including references already paid online), a failed or pending payment, an old or future date, money sent to someone not in *How customers pay you* (falls back to the invoice footer), the wrong amount, a foreign currency. No money is recorded from a screenshot alone: owners and managers get a WhatsApp alert with ✅ Received / ❌ Not received, or use **Payments to check** in the dashboard (picture, details, amount, method and what it pays for). Confirming records it like an online payment, so it lands on the order, job, deposit or lay-bye; the customer is told either way. Without AI, a picture from a customer who owes something goes to the same queue for a person to read | `0029_payment_proofs.sql`, `src/lib/ai/payment-proof.ts`, `src/lib/payments/proof-*.ts`, `src/lib/store/proofs.ts`, `src/lib/office/proofs.ts`, `src/app/app/payments` |
| ✅ **Report for a loan (lender-ready)**: owners download a 2-page business performance report for a bank, microlender or CEDA (Reports → Report for a loan, last 12 or 6 months): key figures (average monthly sales and 3-month growth, gross margin, net profit and loss months, money in vs out, trading days per month, share paid by card/mobile money/bank), a sales chart, month-by-month sales, gross profit, expenses, net profit, money in and money out, customers (repeat buyers, walk-ins, reliance on the biggest customers), debtors by age, expenses by type and stock value, with plain notes and an "own records, not audited" statement. Months before the business used Morekisi are shown as "no records", not as zero sales. Each PDF has a verification code: the lender opens `/verify/<code>` (no login) to see the figures as recorded, so an edited PDF is caught; owners can withdraw a code. Set `APP_URL` so the link on the PDF is right | `0030_lender_reports.sql`, `src/lib/reports/lender*.ts`, `src/lib/pdf/lender.tsx`, `src/app/app/reports/lender`, `src/app/verify` |
| ✅ **Savings groups (motshelo) and burial societies**: choose "Savings group or burial society" when setting up (a group sees Members, Group book, Claims and Group rules instead of the shop pages). Group rules: monthly contribution and due day, joining fee, accumulating (share-out at the end of the cycle) or rotating (one member receives each month's collection, in turn), loan interest per month (flat), funeral cover for members and dependants, waiting period and how many months behind before cover stops. What each member owes is worked out from the date they joined and the contribution in force each month, so a raise isn't backdated. The treasurer records contributions, fines, loans (only from money in hand) and repayments, payouts and other income/costs; entries are cancelled with a reason, never edited. Funeral claims are checked against the waiting period, arrears and dependants taken off, approved by the owner and paid from the group's money. The share-out calculator splits the money in hand by what each member saved this cycle, to the thebe. On WhatsApp members check their balance, loans and cover, get pay links (Orange Money) or the payment details, and send a screenshot that goes through the proof-of-payment check into the group book (never onto a customer account). Reminders go out two days before the due date and once a month when a member is behind (`WHATSAPP_GROUP_TEMPLATE` outside the 24-hour window; members can reply STOP) | `0031_groups.sql`, `src/lib/groups`, `src/lib/store/groups.ts`, `src/app/app/members` |
| ✅ **Country packs**: Botswana, Namibia, South Africa, Zambia, Zimbabwe, Lesotho, Eswatini, Kenya and Malawi. The country is chosen at sign-up (guessed from the owner's phone number) and sets the currency (P, N$, R, K, US$, M, E, KSh, MK) everywhere money is shown or typed, including the till, invoices, statements, lender reports, WhatsApp messages and the AI prompts. It also sets local phone numbers (trunk 0 where used), the time zone, the default VAT rate and tax authority (owners can edit the rate), and the mobile money customers use (M-Pesa, MTN MoMo, Airtel Money, EcoCash, eWallet and others) in the till, payment forms, cash-up, proof-of-payment checks and lender reports. The country can be changed in Settings only until the first sale, payment or expense; a database trigger refuses any other change. Morekisi's own subscription stays in Pula, and Orange Money checkout is Botswana-only | `0032_countries.sql`, `src/lib/countries.ts`, `src/lib/money.ts`, `src/lib/phone.ts` |
| ✅ **Platform admin** (`/admin`, phones in `PLATFORM_ADMIN_PHONES`): all shops with owner, plan, status, WhatsApp, usage; monthly revenue; payments to confirm; per shop: record payment (extends by months), change plan, extend trial, suspend / reactivate / cancel, full history | `src/app/admin` |

### SaaS: what still needs your decisions

- **Orange Money go-live.** The Orange Money connection is built and tested against a simulated Orange; it needs a real Orange Money merchant account with the Web Payment service. Confirm with Orange the country path (`ORANGE_MONEY_COUNTRY`) and currency (`ORANGE_MONEY_CURRENCY`) for Botswana, and do one small real payment before announcing it. Card payments (e.g. DPO Pay) can plug into the same payment-link flow.
- **Checkout form go-live.** "Create the checkout form" calls Meta with the shop's token, which needs the `whatsapp_business_management` permission. Try it once on a real number: Meta may ask for small changes to the form, and shows them as the error message.
- **Self-serve WhatsApp numbers.** Each shop still pastes its Meta number details on Settings → WhatsApp. One-click connection needs Morekisi to become a Meta *Tech Provider* and use Embedded Signup.
- **Prices and limits** are placeholders: change them in the `plans` table.

## Run it locally with Docker (recommended)

You only need [Docker Desktop](https://www.docker.com/products/docker-desktop/) (running) and [Git](https://git-scm.com).

```bash
git clone https://github.com/khumoub/morekisi.git
cd morekisi
docker compose up
```

The first start takes a few minutes (it downloads images and installs packages). When the log shows `Ready`, open **http://localhost:3000/login** and sign in:

| Phone | Who | Code |
|---|---|---|
| 71 234 567 | Neo Molefe, owner of *Demo Hardware* | 123456 |
| 71 234 568 | Kago Sello, staff | 123456 |
| 71 234 569 | not in any shop (try "Start your free trial" on the home page); also the local **platform admin**: open `/admin` | 123456 |

What runs: a minimal Supabase (Postgres, sign-in, database API) behind one gateway at `http://localhost:8000`, a one-off job that applies `supabase/migrations` and loads the demo shop (`supabase/seed.sql`), and the app with live reload: edit a file and the page updates.

```bash
docker compose down        # stop (your data is kept)
docker compose down -v     # stop and wipe local data (the demo shop is recreated next start)
docker compose logs -f app # app logs
```

After a `git pull` that adds packages, run `docker compose restart app` (it reinstalls them on start). New database migrations are applied automatically by `docker compose up`.

- **"port is already allocated"**: something else on your computer uses that port. Morekisi needs **3000** (app) and **8000** (local Supabase); the database port (default **54329**) can be changed, e.g. `MOREKISI_DB_PORT=54400 docker compose up` (PowerShell: `$env:MOREKISI_DB_PORT=54400; docker compose up`). If you also use the Supabase CLI, stop it first with `npx supabase stop`.
- **AI and other settings:** create `.env.local` (copy `.env.example`); it's passed to the app. Restart with `docker compose up -d app`.
- **Database tools:** Postgres is on `localhost:54329` (user `postgres`, password in `docker/local.env`).
- `docker/local.env` holds **local-only** keys. They are not secrets; never use them for a real project.
- The WhatsApp bot needs Meta to reach your computer over the internet (e.g. via `ngrok http 3000`) and a Meta app. Without that, run the bot test against the local stack: `npm run test:integration`.

## Deploying (Supabase cloud + Vercel)

```bash
npm install
cp .env.example .env.local      # fill in Supabase + Meta values
npm run dev
```

1. **Supabase:** create a project and run the files in `supabase/migrations/` in order (SQL editor or `supabase db push`).
   - Authentication → Providers → **Phone**: enable it.
   - To send login codes on WhatsApp instead of SMS: Authentication → Hooks → **Send SMS hook** → HTTPS → `https://<your-domain>/api/auth/whatsapp-otp`, and put the generated secret in `SUPABASE_SEND_SMS_HOOK_SECRET`. This needs an approved WhatsApp *authentication* template (default name `morekisi_login_code`) on the Morekisi platform number.
2. **Meta:** create an app with the WhatsApp product, then point the webhook to `https://<your-domain>/api/whatsapp` using `WHATSAPP_VERIFY_TOKEN`, and subscribe to the `messages` field.
   - For Facebook Messenger and Instagram, add the Messenger and Instagram products to the same app and point their webhooks to `https://<your-domain>/api/meta` (fields `messages`, `messaging_postbacks`, `message_echoes`). The app needs `pages_messaging` and `instagram_manage_messages` approved by Meta for real customers.
3. **Your shop:** sign in at `/login`, create your shop, import products, add staff, then connect your number under **WhatsApp**.

## Tests

```bash
npm test            # unit + engine tests (no database needed)
npm run test:db     # all migrations + end-to-end business flows on a throwaway Postgres 16
npm run typecheck
npm run test:integration  # WhatsApp → engine → local Supabase (needs `docker compose up -d`)
npm run eval:ai     # how well the real AI understands ~40 real-style shop messages (calls the model; costs a few cents)
```

## Stack

Next.js 15 (Vercel) · Supabase / PostgreSQL · Meta WhatsApp Cloud API · LLM API (from week 3)
