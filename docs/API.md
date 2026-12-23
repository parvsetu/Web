# Parvsetu API — v1

Base URL: `{API_ORIGIN}/api/v1` (dev: `http://localhost:4000/api/v1`).
Every client (web, PWA, Android, iOS) uses this same API. Business rules live
only on the server.

## Conventions

- **Auth**: `Authorization: Bearer <accessToken>` (JWT). No cookies → no CSRF
  surface. A 401 means the token is missing/expired/revoked → send to login.
- **Errors**: `{ "statusCode": 400, "message": "Human readable", "code"?: "MACHINE_CODE" }`.
  `message` may be a string or an array of validation messages. Never contains
  stack traces or SQL.
- **Pagination**: list endpoints accept `?page=1&pageSize=50` and return
  `{ items: T[], total: number, page: number, pageSize: number }`.
- **Dates**: timestamps are ISO-8601 UTC strings. Calendar dates (`startDate`,
  `date`, `expenseDate`) are `YYYY-MM-DD` interpreted in the event's
  `timezone` (default `Asia/Kolkata`). Slot times are `HH:mm`.
- **Money**: decimal strings, e.g. `"1500.00"`.
- **Permissions**: every endpoint below lists the permission it needs and the
  scope it's checked at (`org` = via the user's organization membership role;
  `event` = org membership role ∪ event assignment role). Super admins pass
  every check. The frontend should hide what the user can't do (using
  `/auth/me`), but the server is the authority.

## Permission keys

```
USER_VIEW USER_CREATE USER_UPDATE USER_DELETE
VOLUNTEER_VIEW VOLUNTEER_CREATE VOLUNTEER_UPDATE VOLUNTEER_DELETE VOLUNTEER_ASSIGN
EVENT_VIEW EVENT_CREATE EVENT_UPDATE EVENT_DELETE
TOKEN_VIEW TOKEN_CREATE TOKEN_GENERATE TOKEN_SCAN TOKEN_MANUAL_ENTRY TOKEN_CANCEL TOKEN_REACTIVATE
DONATION_VIEW DONATION_CREATE DONATION_UPDATE
EXPENSE_VIEW EXPENSE_CREATE EXPENSE_UPDATE
REPORT_VIEW REPORT_EXPORT
ROLE_VIEW ROLE_CREATE ROLE_UPDATE ROLE_DELETE
SETTINGS_VIEW SETTINGS_UPDATE
AUDIT_VIEW
```

- `TOKEN_CREATE` = issue a single token at the desk. `TOKEN_GENERATE` = bulk
  generation + changing a token's validity.
- `TOKEN_MANUAL_ENTRY` = verify by typing the printed code instead of scanning
  the QR. Separate because codes are sequential (guessable).

System roles (seeded, `isSystem: true`, not editable through the API):
`MANDAL_ADMIN` (everything), `VOLUNTEER` (EVENT_VIEW, TOKEN_SCAN),
`TOKEN_ISSUER` (EVENT_VIEW, TOKEN_VIEW, TOKEN_CREATE, TOKEN_SCAN),
`GATE_SUPERVISOR` (VOLUNTEER perms + TOKEN_VIEW, TOKEN_MANUAL_ENTRY, REPORT_VIEW),
`TREASURER` (EVENT_VIEW, DONATION_*, EXPENSE_*, REPORT_VIEW, REPORT_EXPORT),
`REPORT_VIEWER` (EVENT_VIEW, TOKEN_VIEW, VOLUNTEER_VIEW, REPORT_VIEW, REPORT_EXPORT, DONATION_VIEW, EXPENSE_VIEW).

---

## Auth

### `POST /auth/register` — public, rate limited
Self-registration. Creates an account with **no permissions**; if
`organizationId` is given, also files a volunteer application for admin review.
```json
{ "name": "Rahul", "mobile": "9876543210", "email": "r@x.in", "password": "min 8 chars",
  "organizationId": "uuid?", "eventId": "uuid?", "message": "string?" }
```
→ `201 { accessToken, user: MeUser }` (409 `MOBILE_TAKEN` / `EMAIL_TAKEN`)

### `POST /auth/login` — public, rate limited
`{ "identifier": "mobile or email", "password": "...", "keepSignedIn": true? }` → `200 { accessToken, user: MeUser }`
(401 generic "Invalid credentials" for every failure reason). With `keepSignedIn: true` (the
mobile app; also on `POST /auth/verify-email`) the response adds `refreshToken` and
`refreshTokenExpiresAt` (`REFRESH_TOKEN_TTL_DAYS`, default 30).

### `POST /auth/refresh` — public, rate limited
`{ "refreshToken": "..." }` → `200 { accessToken, refreshToken, refreshTokenExpiresAt }`.
Each refresh token works once; the response carries its successor. Presenting a used token
again revokes every token of that sign-in. 401 `REFRESH_INVALID` when it's unknown, used,
revoked, expired, or the user's `tokenVersion` moved on (password change, sign out other
devices, disabled, deleted).

### `POST /auth/logout` — public `{ "refreshToken": "..." }` → `204`
Revokes that sign-in's refresh tokens. Unknown tokens are ignored.

### `GET /auth/me/deletion-check`
→ `{ canDelete, blockers: [{ code, message }] }`. Codes: `SUPER_ADMIN`, `ONLY_MANDAL_ADMIN`
(the only active mandal admin of a mandal), `AGENT_DUE` / `BLOGGER_DUE` (earnings still due),
`PARTNER_WALLET` (brand wallet not empty) — the last three only when nobody else signs in for
that profile.

### `POST /auth/me/delete` `{ "password": "...", "confirm": "DELETE" }` → `200 { deleted: true }`
400 `WRONG_PASSWORD`; 409 `ACCOUNT_DELETE_BLOCKED` with `blockers`. The user row stays (records
point at it) with name "Deleted user", a placeholder mobile, no email or password, status
`DELETED`, `deletedAt`; memberships / assignments inactive; pending volunteer applications and
mandal registrations withdrawn, registration contact details cleared; push subscriptions, sign-in
codes and refresh tokens deleted. An agent / blogger / vendor / partner profile nobody else signs
in for loses its personal contact details and is suspended (a blogger's referral links are
revoked); business name, GSTIN and every ledger / payout row stay. Logged as `account.deleted`.
A deleted user can't be re-enabled (`PATCH /users/:id` → 409 `ACCOUNT_DELETED`); the mobile
number and email are free for a new account.

### `GET /auth/me`
```ts
MeUser = {
  id, name, mobile, email, isSuperAdmin, status,
  organizations: [{ id, name, slug, role: { id, key, name } | null, permissions: string[] }],
  events: [{ id, name, festivalType, status, startDate, endDate, timezone,
             organization: { id, name }, permissions: string[] }],   // effective perms per event
  applications: [{ id, status, organization: {id,name}, event: {id,name}|null, createdAt, reviewNote }]
}
```
`events` lists every event the user has ≥1 permission on. A user with empty
`organizations` and `events` and a PENDING application is "awaiting approval".

### `POST /auth/change-password` `{ currentPassword, newPassword }` → `204` (revokes other sessions)

---

## Public

### `GET /public/events`
Events open for volunteer sign-up (`status ACTIVE|DRAFT` and
`volunteerRegistrationOpen`). → `[{ id, name, festivalType, startDate, endDate, location, organization: { id, name } }]`

### `GET /public/festival-types` → `[{ key: "GANESH_UTSAV", label: "Ganesh Utsav", defaultPrefix: "GAN" }, …]`

---

## Organizations (mandals)

| Method | Path | Permission |
|---|---|---|
| GET | `/organizations` | any (super admin: all; others: where member) |
| POST | `/organizations` `{ name, city?, address?, slug? }` | super admin |
| GET | `/organizations/:orgId` | EVENT_VIEW@org |
| PATCH | `/organizations/:orgId` `{ name?, city?, address? }` | SETTINGS_UPDATE@org |

### Members (org-wide roles)
| GET | `/organizations/:orgId/members` | USER_VIEW@org |
|---|---|---|
| POST | `/organizations/:orgId/members` `{ name, mobile, email?, password?, roleId }` | USER_CREATE@org |
| PATCH | `/organizations/:orgId/members/:userId` `{ roleId?, status?: "ACTIVE"\|"INACTIVE", reason? }` | USER_UPDATE@org |
| DELETE | `/organizations/:orgId/members/:userId` | USER_DELETE@org |

Member: `{ userId, name, mobile, email, status, role: {id,key,name}, createdAt }`.
POST creates the user if the mobile is new (returns `temporaryPassword` once
when no password was supplied) or attaches the existing user.
**Role escalation guard**: you can only grant a role whose permissions are a
subset of your own at that org (403 `ROLE_ESCALATION`). Nobody can change
their own role/status.

### Roles
| GET | `/permissions` | any → `[{ key, group, description }]` |
|---|---|---|
| GET | `/organizations/:orgId/roles` | ROLE_VIEW@org → system + this org's custom roles |
| POST | `/organizations/:orgId/roles` `{ name, description?, permissions: string[] }` | ROLE_CREATE@org |
| PATCH | `/organizations/:orgId/roles/:roleId` `{ name?, description?, permissions? }` | ROLE_UPDATE@org (not system) |
| DELETE | `/organizations/:orgId/roles/:roleId` | ROLE_DELETE@org (409 if in use) |

Role: `{ id, key, name, description, isSystem, organizationId, permissions: string[], memberCount, assignmentCount }`.
Assignable roles for dropdowns = this list (GET). Requires ROLE_VIEW; admins
without it can still pass any roleId they know — the server checks.

### Volunteers
| GET | `/organizations/:orgId/volunteers?eventId&status&q` | VOLUNTEER_VIEW@org |
|---|---|---|
| POST | `/organizations/:orgId/volunteers` | VOLUNTEER_CREATE@org + VOLUNTEER_ASSIGN@event |
| PATCH | `/organizations/:orgId/volunteers/:userId` `{ name?, email? }` | VOLUNTEER_UPDATE@org |
| POST | `/organizations/:orgId/volunteers/:userId/activate` `{ reason? }` | VOLUNTEER_UPDATE@org |
| POST | `/organizations/:orgId/volunteers/:userId/deactivate` `{ reason? }` | VOLUNTEER_UPDATE@org |
| GET | `/organizations/:orgId/volunteer-applications?status=PENDING` | VOLUNTEER_VIEW@org |
| POST | `/organizations/:orgId/volunteer-applications/:id/approve` `{ eventId, roleId }` | VOLUNTEER_ASSIGN@event |
| POST | `/organizations/:orgId/volunteer-applications/:id/reject` `{ reason? }` | VOLUNTEER_ASSIGN@org |

Create volunteer body:
`{ name, mobile, email?, password?, eventId, roleId?, status?: "ACTIVE"|"INACTIVE" }`
(`roleId` defaults to system `VOLUNTEER`). → `{ volunteer: Volunteer, temporaryPassword?: string }`

Volunteer: `{ userId, name, mobile, email, accountStatus, assignments: [{ id, eventId, eventName, role: {id,key,name}, status }] }`.
Deactivate = every assignment of that user in this org → INACTIVE (their
login still works but grants nothing here).

Self-service (any logged-in user):
- `POST /volunteer-applications` `{ organizationId, eventId?, message? }` → Application (409 if one is already PENDING)
- `GET /me/applications`

### Event assignments
| GET | `/events/:eventId/assignments` | VOLUNTEER_VIEW@event |
|---|---|---|
| POST | `/events/:eventId/assignments` `{ userId, roleId }` | VOLUNTEER_ASSIGN@event |
| PATCH | `/events/:eventId/assignments/:assignmentId` `{ roleId?, status?, reason? }` | VOLUNTEER_ASSIGN@event |
| DELETE | `/events/:eventId/assignments/:assignmentId` | VOLUNTEER_DELETE@event |

The user must already be known to the org (member, applicant or assigned
elsewhere in the org) — otherwise 404.

### Audit log
`GET /organizations/:orgId/audit-logs?eventId&action&page` — AUDIT_VIEW@org →
paged `{ id, action, entityType, entityId, before, after, reason, createdAt, actor: {id,name}|null, eventId }`.

---

## Events (festivals)

| GET | `/events` | any → events where user has EVENT_VIEW (same shape as `/auth/me` events) |
|---|---|---|
| GET | `/organizations/:orgId/events` | EVENT_VIEW@org |
| POST | `/organizations/:orgId/events` | EVENT_CREATE@org |
| GET | `/events/:eventId` | EVENT_VIEW@event |
| PATCH | `/events/:eventId` | EVENT_UPDATE@event |
| DELETE | `/events/:eventId` | EVENT_DELETE@event (DRAFT and no tokens only) |

Event body: `{ name, festivalType, description?, location?, startDate, endDate,
timezone?, status?: DRAFT|ACTIVE|COMPLETED|CANCELLED, tokenPrefix?,
volunteerRegistrationOpen?, maxVisitorsPerToken? }` (`tokenPrefix` 2–6
uppercase letters/digits, defaults from festivalType).

Event: `{ id, organizationId, organization: {id,name}, name, festivalType,
description, location, startDate, endDate, timezone, status, tokenPrefix,
volunteerRegistrationOpen, maxVisitorsPerToken, createdAt, myPermissions: string[] }`.

Scanning requires status `ACTIVE`; issuing requires `DRAFT` or `ACTIVE`.

### Time slots (token validity configuration)
| GET | `/events/:eventId/time-slots` | EVENT_VIEW@event |
|---|---|---|
| POST | `/events/:eventId/time-slots` `{ label, startTime, endTime, capacity?, isActive?, sortOrder? }` | SETTINGS_UPDATE@event |
| PATCH | `/events/:eventId/time-slots/:slotId` | SETTINGS_UPDATE@event |
| DELETE | `/events/:eventId/time-slots/:slotId` | SETTINGS_UPDATE@event (deactivates if tokens reference it) |

Slot: `{ id, label, startTime, endTime, capacity, isActive, sortOrder, crossesMidnight }`.
Changing a slot does **not** change tokens already issued (they carry their own
concrete window); use the per-token validity endpoint for that.

---

## Tokens

Validity input (exactly one form):
- slot: `{ "timeSlotId": "uuid", "date": "2026-09-05" }` (date must be within the event's dates)
- custom: `{ "validFrom": "ISO", "validUntil": "ISO" }`

### `POST /events/:eventId/tokens` — TOKEN_CREATE@event
`{ ...validity, visitorName?, visitorMobile?, visitorCount? (1..maxVisitorsPerToken) }` → `201 TokenWithQr`

### `POST /events/:eventId/tokens/bulk` — TOKEN_GENERATE@event
`{ ...validity, count (1..1000), visitorCount? }` → `201 { count, tokens: TokenWithQr[] }`

### `GET /events/:eventId/tokens?status&timeSlotId&date&q&page&pageSize` — TOKEN_VIEW@event
`status` ∈ `ACTIVE|USED|EXPIRED|CANCELLED` (EXPIRED/ACTIVE are computed from
the window). `q` matches token code / visitor name / mobile. → paged `Token`.

### `GET /events/:eventId/tokens/:tokenId` — TOKEN_VIEW@event → `TokenWithQr & { scans: ScanLogRow[] }`
### `GET /events/:eventId/tokens/:tokenId/qr.png` — TOKEN_VIEW@event → PNG image

```ts
Token = { id, tokenCode, status /* stored */, effectiveStatus /* ACTIVE|USED|EXPIRED|CANCELLED|NOT_YET_VALID */,
  validFrom, validUntil, visitorCount, timeSlot: {id,label}|null,
  visitor: { name, mobile }|null, issuedAt, issuedBy: {id,name}|null,
  usedAt, usedBy: {id,name}|null, cancelledAt, cancellationReason }
TokenWithQr = Token & { qrPayload: string }   // encode this string into the QR
```

### `POST /events/:eventId/tokens/:tokenId/cancel` — TOKEN_CANCEL@event
`{ reason }` (≥3 chars). Only ACTIVE tokens. Audited.

### `PATCH /events/:eventId/tokens/:tokenId/validity` — TOKEN_GENERATE@event
`{ ...validity, reason }`. Only ACTIVE (unused) tokens. Audited.

### `POST /events/:eventId/tokens/:tokenId/reactivate` — TOKEN_REACTIVATE@event
Administrative recovery, **never** available from the scanner.
`{ reason (≥10 chars), confirmTokenCode (must equal the token's code) }`.
Only USED tokens. Voids the original SUCCESS scan (kept, marked voided),
returns the token to ACTIVE, writes an audit log.

### `POST /tokens/scan` — TOKEN_SCAN@event (rate limited)
```json
{ "eventId": "uuid", "qrPayload": "PSQR1.xxx.yyy", "idempotencyKey": "uuid" }
```
or manual entry (also needs TOKEN_MANUAL_ENTRY): `{ "eventId", "tokenCode": "GAN-2026-000582", "idempotencyKey" }`.

`idempotencyKey`: generate one per physical scan on the device and **reuse it
on retries** of that same scan. A retry with the same key replays the original
result (`replayed: true`) instead of being treated as a new scan. Reusing a key
for a *different* token/event returns `409 { code: "IDEMPOTENCY_KEY_REUSED" }`
(never a replayed success) — generate a fresh key and rescan.

Always `200` for a token verdict (including denials) with:
```ts
ScanResponse = {
  success: boolean,
  result: "SUCCESS"|"ALREADY_USED"|"EXPIRED"|"NOT_YET_VALID"|"CANCELLED"|"INVALID"|"WRONG_EVENT",
  status: "USED"|"ACTIVE"|"EXPIRED"|"CANCELLED"|null,  // token status after the scan
  message: string,               // show this verbatim
  tokenCode: string|null,
  usedAt: string|null, scannedBy: { id, name }|null,   // for SUCCESS and ALREADY_USED
  validFrom: string|null, validUntil: string|null,     // for EXPIRED / NOT_YET_VALID
  visitorCount: number|null, timeSlot: { label }|null,
  scannedAt: string, replayed: boolean
}
```
`403 { result: "UNAUTHORIZED", success: false, message }` when the caller can't
scan for that event (also logged). `400` for a malformed body. `429` when rate
limited. Messages:

| result | message |
|---|---|
| SUCCESS | Token verified successfully. Entry allowed. |
| ALREADY_USED | This token has already been used. |
| EXPIRED | This token has expired. |
| NOT_YET_VALID | This token is not valid yet. |
| CANCELLED | This token has been cancelled. |
| WRONG_EVENT | This token is not valid for this event. |
| INVALID | The QR token could not be verified. |

Network failure ≠ verdict: the client must show "Unable to verify token" and
never infer success.

### Scan history
- `GET /events/:eventId/scans?result&userId&date&page` — REPORT_VIEW@event → paged
  `ScanLogRow = { id, scanTime, result, method, failureReason, tokenCode|null, user: {id,name}, voided: boolean }`
- `GET /me/scans?eventId&page` — own scans (TOKEN_SCAN@event)
- `GET /events/:eventId/my-summary` — TOKEN_SCAN or TOKEN_CREATE@event:
  `{ event: {id,name,festivalType,status}, today: { date, entries, visitors }, me: { scans, successful, duplicate, expired, notYetValid, invalid, other, lastActiveAt } }`
  (today = event-wide successful entries/visitor count today; me = my scans today)

---

## Donations

| GET | `/events/:eventId/donations?status&method&from&to&q&page` | DONATION_VIEW@event |
|---|---|---|
| POST | `/events/:eventId/donations` | DONATION_CREATE@event |
| GET | `/events/:eventId/donations/:id` | DONATION_VIEW@event |
| PATCH | `/events/:eventId/donations/:id` `{ paymentStatus?, paymentReference?, notes?, reason? }` | DONATION_UPDATE@event |
| GET | `/events/:eventId/donations/:id/receipt` | DONATION_VIEW@event |
| GET | `/payments/providers` | any → `[{ key, label, online }]` |
| POST | `/payments/webhooks/:provider` | public; the provider verifies its own signature |

Create: `{ donorName, donorMobile?, donorEmail?, amount, method, provider?: "manual", paymentReference?, notes?, donatedAt? }`.
`manual` (cash/UPI already received) → `SUCCESS` immediately + receipt
number. An online provider → `PENDING` and response includes
`payment: { provider, providerOrderId, checkoutUrl?|upiUri? }`; status flips via
webhook. Donation: `{ id, receiptNo, donorName, donorMobile, donorEmail, amount, currency, method, paymentStatus, paymentProvider, paymentReference, donatedAt, notes, createdBy }`.
Receipt: `{ receiptNo, organization: {name, city, address}, event: {name}, donorName, amount, amountInWords, method, paymentReference, donatedAt }` (409 unless SUCCESS).

### Public donations (no login)

A visitor donates from the festival page (`/donate/<eventId>`). Open only when
the event is ACTIVE + LIVE and `publicDonationsEnabled` (event setting); paying
also needs an online gateway and the mandal's verified payout account.

| GET | `/public/donations/events/:eventId` | public → `{ id, name, organization, onlinePayments, deduction80G: 50\|100\|null, minAmount, maxAmount, suggestedAmounts, holdMinutes }` (404 `DONATIONS_CLOSED`) |
|---|---|---|
| POST | `/public/donations` `{ eventId, donorName?, isAnonymous?, donorMobile?, donorEmail?, amount, taxId?: { idType, idNumber, address? } }` | public, 10/min → PENDING donation + `accessKey` |
| GET | `/public/donations/:id?k=` | public → `{ id, status, amount, donorName, isAnonymous, receiptNo, expiresAt, payment: { provider, demo }, receiptPath, event }` |
| POST | `/public/donations/:id/demo-pay` `{ k, outcome: "success"\|"fail" }` | public; only with `BOOKING_DEMO_PAYMENTS=true` |

Method is always `ONLINE`, amount ₹10–₹10,00,000. Paid → receipt number, 80G
re-check, a `PaymentSettlement` (`sourceType: DONATION`, no platform
commission) and the receipt emailed if an email was given; `receiptPath` is the
public receipt `/r/<id>?k=<accessKey>`. Unpaid after 30 minutes → `FAILED`.
Errors: `AMOUNT_OUT_OF_RANGE`, `DONOR_NAME_REQUIRED`, `ANONYMOUS_NO_TAX_ID`,
`PAYOUTS_NOT_READY` (409), `PAYMENTS_UNAVAILABLE` (503), `DONATION_CLOSED` /
`DONATION_EXPIRED` (409).

## Expenses

| GET | `/events/:eventId/expenses?category&from&to&page` | EXPENSE_VIEW@event |
|---|---|---|
| POST | `/events/:eventId/expenses` `{ category, description, amount, expenseDate, vendor?, receiptRef? }` | EXPENSE_CREATE@event |
| PATCH | `/events/:eventId/expenses/:id` | EXPENSE_UPDATE@event (audited) |

Expense: `{ id, category, description, amount, expenseDate, vendor, receiptRef, createdBy: {id,name}|null, createdAt }`.

---

## Reports — REPORT_VIEW@event (append `format=csv` → CSV, needs REPORT_EXPORT)

All accept `?from=YYYY-MM-DD&to=YYYY-MM-DD` (event timezone) unless noted.

- `GET /events/:eventId/reports/tokens` → `{ total, active, used, expired, cancelled, notYetValid, bySlot: [{ timeSlotId, label, total, used, active, expired, cancelled }] }`
- `GET /events/:eventId/reports/visitors` → `{ totalVisitors, totalEntries, bySlot: [{ timeSlotId, label, entries, visitors }], byDate: [{ date, entries, visitors }], byHour: [{ hour, entries, visitors }] }`
  (visitors = Σ visitorCount over successful entries)
- `GET /events/:eventId/reports/scans?userId` → `{ total, success, alreadyUsed, expired, notYetValid, cancelled, invalid, wrongEvent, unauthorized }`
- `GET /events/:eventId/reports/volunteers` → `[{ userId, name, total, successful, duplicate, expired, notYetValid, invalid, other, failed, lastActiveAt }]` (from scan logs)
- `GET /events/:eventId/volunteers/:userId/activity` (VOLUNTEER_VIEW or REPORT_VIEW) → `{ user: {id,name}, stats: <one volunteers row>, recentScans: ScanLogRow[] }`
- `GET /events/:eventId/reports/finance` — DONATION_VIEW + EXPENSE_VIEW → `{ donations: { total, count, byMethod: [{method,total,count}], pending }, expenses: { total, count, byCategory: [{category,total,count}] }, balance }`
- `GET /events/:eventId/reports/summary` → `{ event: {id,name}, tokens: {total, used, unused, expired, cancelled}, visitors: {total, entries}, scans: {total, success, failed}, donations: {total,count}|null, expenses: {total,count}|null, balance: string|null, restricted: string[] }`
  — financial blocks are `null` and listed in `restricted` when the caller lacks DONATION_VIEW / EXPENSE_VIEW.
- `GET /events/:eventId/dashboard?date=YYYY-MM-DD` → `{ date, today: { visitors, entries, tokensIssued, used, unused, expired, cancelled }, overall: <summary>, volunteerActivity: <volunteers rows, top 10>, recentScans: ScanLogRow[] (20), hourly: [{hour, entries}] }`
- `GET /organizations/:orgId/reports/events` (REPORT_VIEW@org) → `[summary per event]`

---

## Platform (super admin)
- `GET /users?q&page` → paged `{ id, name, mobile, email, status, isSuperAdmin, createdAt }`
- `PATCH /users/:userId` `{ status?: ACTIVE|DISABLED, isSuperAdmin?, reason? }` (can't change self)

---

## Added: public pass booking (no login)

All under `/public/booking`, rate limited per IP. Money and capacity are
decided by the server; the client never sends a price.

- `GET /public/booking/events?state&city&q` →
  `[{ id, name, festivalType, description, location, state, city, startDate, endDate, timezone, maxVisitorsPerToken, organization: { name, city }, fromPrice: "50.00"|null, onlinePayments: boolean }]`
  (events with `publicBookingEnabled` and status ACTIVE)
- `GET /public/booking/events/:eventId` → the above plus
  `{ holdMinutes: 15, slots: [{ id, label, startTime, endTime, price: "50.00", capacity }] }` (404 if not bookable)
- `GET /public/booking/events/:eventId/availability?date=YYYY-MM-DD` →
  `{ date, slots: [{ id, label, startTime, endTime, price, validFrom, validUntil, ended: boolean, remaining: number|null }] }`
  (`remaining` null = unlimited; ended slots have remaining 0)
- `POST /public/booking/orders`
  `{ eventId, timeSlotId, date, visitorCount, buyerName, buyerMobile, buyerEmail? }` →
  `201 PassOrder & { accessKey }`. Errors: 409 `SLOT_FULL`, 400 (slot ended / date outside festival /
  too many people), 503 (paid slot but no online payment configured), 429.
  - price 0 → order comes back `PAID` with `pass` filled immediately.
  - otherwise `PENDING`, `payment: { provider: "demo", demo: true }` → send the buyer to the demo checkout.
  - The order holds the places for 15 minutes (`expiresAt`).
- `GET /public/booking/orders/:orderId?k=<accessKey>` → `PassOrder` (404 for unknown id OR wrong key).
  A PENDING order past `expiresAt` comes back `EXPIRED`.
- `POST /public/booking/orders/:orderId/demo-pay` `{ k, outcome: "success" | "fail" }` → `PassOrder`
  (only when the server has demo payments on; 409 `ORDER_EXPIRED` / `ORDER_CLOSED`). Idempotent.

```ts
PassOrder = {
  id, status: 'PENDING'|'PAID'|'FAILED'|'EXPIRED', amount: "150.00", unitPrice: "50.00", currency: 'INR',
  visitorCount, buyerName, buyerMobile, validFrom, validUntil, expiresAt, paidAt, createdAt,
  payment: { provider: 'demo'|'free', demo: boolean },
  event: { id, name, festivalType, timezone, location, organization: { name } },
  timeSlot: { label },
  pass: null | { tokenCode, qrPayload /* encode into the QR */, status: 'ACTIVE'|'USED'|'EXPIRED'|'NOT_YET_VALID'|'CANCELLED', usedAt }
}
```
The buyer's link to their pass is `/pass/<orderId>?k=<accessKey>` — keep it like a ticket.

Admin: `GET /events/:eventId/pass-orders?status&refundToSend&q&page` (DONATION_VIEW) → paged rows +
`totals: { paidOrders, revenue (net of refunds), visitors, cancelledOrders, refunded, refundsToSend: { count, amount } }`
(cancel / refund: see "Pass refunds" below). Event body gains `publicBookingEnabled`; time slots gain
`price` (decimal string, "0" = free). Finance report gains `passSales: { total, count, visitors }` and
`balance = donations + passSales − expenses`; summary gains `passSales` (null when restricted).

## Added: accounts (mandal-wide expenses + yearly P&L)

- `GET /organizations/:orgId/expenses?eventId=<id>|none&category&from&to&q&page` (EXPENSE_VIEW@org) → paged `Expense & { eventId, event: {id,name}|null }` + `totalAmount`
- `POST /organizations/:orgId/expenses` `{ category, description, amount, expenseDate, vendor?, receiptRef?, eventId? }` (EXPENSE_CREATE@org; no eventId = general mandal expense)
- `PATCH /organizations/:orgId/expenses/:id` (EXPENSE_UPDATE@org)
- `GET /organizations/:orgId/reports/annual?year=2026&basis=calendar|financial&format=csv` (REPORT_VIEW + DONATION_VIEW + EXPENSE_VIEW @org) →
  `{ year, basis, label: "2026"|"FY 2026-27", from, to, income: { total, donations, passSales, donationCount, passOrderCount }, expenses: { total, count }, net, result: 'PROFIT'|'LOSS'|'BREAK_EVEN', byMonth: [{ month, label, donations, passSales, income, expenses, net }], byEvent: [{ eventId|null, name, festivalType, donations, passSales, expenses, net }], byCategory: [{ category, total }] }`
- `GET /public/expense-categories` → string[] (suggestions)

## Added: places & festivals

- `GET /public/locations` → `[{ code, name, type: 'STATE'|'UT', cities: string[] }]` (36 states/UTs)
- `GET /public/festival-types` → now ~57 entries `{ key, label, defaultPrefix, group, months? }` (group: Hindu, Muslim, Sikh, Christian, Buddhist, Jain, Parsi, Regional & Harvest, National & Cultural, Other)
- Organization and Event bodies/responses gain `state` (must be a listed state name; "" clears) and `city` (free text). New events default to the mandal's state/city.

## Changed: auth (email activation, forgot password)

- `POST /auth/register` now **requires `email`** and returns `{ verificationRequired: true, email, maskedEmail }` (no token). A 6-digit code is emailed.
- `POST /auth/verify-email` `{ email, code }` → `{ accessToken, user }` (400 `INVALID_CODE`)
- `POST /auth/resend-verification` `{ email }` → `{ sent: true }` always (server enforces 60 s cooldown, 5/hour)
- `POST /auth/login` → additionally `403 { code: 'EMAIL_NOT_VERIFIED', email, maskedEmail }` for an unverified self-registered account (a fresh code is sent)
- `POST /auth/forgot-password` `{ identifier }` (mobile or email) → `{ sent: true }` always
- `POST /auth/reset-password` `{ identifier, code, newPassword }` → 204 (other sessions signed out)
- `POST /auth/me/email/send-code`, `POST /auth/me/email/verify { code }` (logged in)
- `MeUser` gains `emailVerified: boolean`. Codes: 6 digits, 10-minute expiry, 5 attempts.

## Changed: lists are paged + searchable

Now return `{ items, total, page, pageSize }` and accept `?q=&page=&pageSize=` (max 200):
`/organizations`, `/organizations/:orgId/members`, `/organizations/:orgId/volunteers`,
`/organizations/:orgId/volunteer-applications`, `/organizations/:orgId/events`,
`/events/:eventId/assignments`. Search (`q`) also added to `/events/:eventId/scans`,
expenses, and audit logs.

---

## Added: payout accounts, split settlements, shareable receipts

Money is in rupee strings ("194.00"). Bank account numbers and PANs are
encrypted at rest and only ever returned masked (`XXXXXX9012`).

### Mandal payout account (registered OR unregistered)
- `GET /organizations/:orgId/payout-account` (SETTINGS_VIEW@org) → `PayoutAccount | null`
- `PUT /organizations/:orgId/payout-account` (SETTINGS_UPDATE@org) — submit or change; always goes back to `PENDING` review.
  Body:
  ```ts
  { entityType: 'REGISTERED' | 'UNREGISTERED',
    registeredType?: 'TRUST'|'SOCIETY'|'SECTION8'|'PARTNERSHIP'|'PROPRIETORSHIP'|'OTHER', // registered only (required)
    legalName, registrationNumber? /* registered: required */, orgPan? /* registered: required, ABCDE1234F */,
    gstin?, reg80G?, reg12A?,                                   // registered only
    addressLine, city, state /* state name or code */, pincode /* 6 digits */,
    contactName, contactRole, contactPhone /* 10-digit */, contactEmail,
    signatoryPan /* PAN of authorised person — for unregistered this is the main identity */,
    bankHolderName, bankAccount /* 9–18 digits; ask twice in the UI */, ifsc /* SBIN0001234 */, accountType: 'SAVINGS'|'CURRENT',
    proofDataUrl?: 'data:image/png|image/jpeg|application/pdf;base64,…' /* cancelled cheque/passbook, ≤2 MB */,
    consent: true }
  ```
  `PayoutAccount = { entityType, registeredType, legalName, registrationNumber, orgPan (masked|null), gstin, reg80G, reg12A, addressLine, city, state, pincode, contactName, contactRole, contactPhone, contactEmail, signatoryPan (masked), bankHolderName, bankAccount (masked), ifsc, accountType, hasProof, status: 'PENDING'|'VERIFIED'|'NEEDS_CORRECTION'|'REJECTED', reviewNote, reviewedAt, gatewayAccountId, submittedAt, updatedAt }`
- `GET /organizations/:orgId/settlements?status&page` (DONATION_VIEW@org) → paged
  `{ id, createdAt, event: {id,name}|null, sourceType, gross, gatewayFee, commission, net, status: 'PENDING_PAYOUT'|'PAID_OUT', payoutId }`
  + `totals: { gross, commission, gatewayFees, netToMandals, pendingPayout, paidOut }`
- `GET /organizations/:orgId/payouts` → paged `{ id, amount, reference /* UTR */, note, paidAt, settlements }`

Rules: **paid** online orders require a VERIFIED payout account (else 409 `PAYOUTS_NOT_READY`); the
platform commission is taken from the payment (settlement), *not* from prepaid credit. Prepaid credit is
used for internal passes (desk, bulk, donation, free online) and partner printing. `onlinePayments` in the
booking API is now false until the mandal is verified.

### Super admin
- `GET /platform/payout-accounts?status&page` → paged `PayoutAccount & { organizationId, organization: {name, city, state} }`
- `POST /platform/payout-accounts/:orgId/review` `{ decision: 'VERIFIED'|'NEEDS_CORRECTION'|'REJECTED', note? (required unless VERIFIED), gatewayAccountId? }`
- `GET /platform/payout-accounts/:orgId/proof` → the uploaded image/PDF (send with bearer; open as blob)
- `POST /platform/payout-accounts/:orgId/reveal-bank` → `{ bankHolderName, bankAccount (FULL), ifsc, accountType }` (verified only; audited)
- `GET /platform/settlements?organizationId&status&page`, `GET /platform/payouts?organizationId&page` (same shapes, with `organization: {id,name}`)
- `POST /platform/payouts` `{ organizationId, reference /* bank UTR */, note? }` → pays out ALL pending settlements of that mandal → `{ id, amount, reference, settlements, paidAt }` (400 if nothing pending)
- `PUT /platform/billing/settings` also accepts `gatewayFeePercent` (deducted from the mandal's share); GET returns it.
  Billing summary adds `splitCommissionEarned`, `onlineGross`; `totalEarned` includes split commission.

### Donation receipts
- `POST /events/:eventId/donations/:id/share` (DONATION_VIEW) → `{ path: "/r/<id>?k=<key>", url }` (only SUCCESS donations)
- `POST /events/:eventId/donations/:id/email-receipt` (DONATION_VIEW) → `{ sent: true }` (donor must have an email)
- `GET /public/receipts/:id?k=<key>` (public) → `Receipt` (404 on wrong key)
- `Receipt` now also has `issuer: { legalName, entityType, registrationNumber, pan, reg80G, reg12A, address } | null`
  (only when the mandal's payout account is VERIFIED), `donorMobile`, `donorEmail`, `event.festivalType`, `organization.state`.

## GST on online passes

Event fields (`POST/PATCH /events…`): `gstEnabled`, `gstMode: 'SLAB'|'FLAT'` (default `SLAB`),
`gstLowRatePercent` (default 5), `gstSlabThreshold` in ₹ (default 100), `gstRatePercent` (default 18; the
rate above the threshold in SLAB mode, the only rate in FLAT mode), `gstBearer: 'CUSTOMER'|'MANDAL'`, `gstSac`.

SLAB is decided **per ticket (per person), on its pre-GST value**: a ticket of ₹100 or less is taxed at the low
rate, a dearer one at the high rate, regardless of how many people are on the order. For a mandal-borne
(GST-inclusive) price the taxable value is the price minus the low-rate GST. The applied rate is stored on each
order (`gstRateBps`) and shown on its tax invoice and in `GET /events/:id/reports/gst` (`byRate`).
The default slabs (≤ ₹100 → 5%, above → 18%) are an assumption the mandal should confirm with its CA.

## Promotional partners (brands)

Brands (e.g. a jeweller) deal with the **platform**, not the mandal. The super admin alone approves the brand
account and each campaign; the brand pays **per pass printed** with its logo from a prepaid wallet; the platform
keeps 100% of it. The mandal is not charged, not asked, and earns nothing from partner money. Money is in rupee
strings like everywhere else (stored as integer paise).

**Mandals no longer pay for printing their own sponsors.** `Sponsor.showOnPasses` still prints up to 3 sponsors
per pass and counts `passesPrinted`, but no fee is taken from credit. `GET /organizations/:orgId/billing` now
returns `partnerRatePerPass` (what a *partner* pays per pass at this mandal) instead of `partnerPrintFeePerPass`,
and `GET /events/:id/credit-status` no longer has `partnerPrintFeePerPass` / `printedPartners`
(`feePerPass` = commission only).

Rates: per-mandal partner rate = `OrgBilling.sponsorPassFeePaise` ?? platform `sponsorPassFeePaise`.
`PUT /platform/billing/settings` takes `partnerRate` (was `partnerPrintFee`), `PATCH /platform/billing/mandals/:orgId`
takes `partnerRate` (null = default). `GET /platform/billing/summary` adds `promotionalPartnerEarned` (PASS_PRINT
net of refunds — included in `totalEarned`) and `partnerWalletsOutstanding`.

### Charging (inside the transaction that creates the pass)
Every pass path (desk, bulk, donation, online order hold) calls `BillingService.charge`, which after the mandal's
commission calls `PartnerBillingService.charge`:
- eligible campaigns: `APPROVED`, partner `ACTIVE`, same mandal, `eventId` null or equal, today (Asia/Kolkata)
  within `startDate..endDate`, `passesPrinted + n <= maxPasses`, wallet ≥ `ratePaise × n`;
  ordered by rate desc, then `approvedAt`; one campaign per brand; at most **2 partners per pass**
  (in addition to the mandal's up to 3 sponsors);
- cost = `ratePaise × tokenCount`. Wallet debit and campaign increment are two conditional UPDATEs under row
  locks (partners by id, then campaigns by id, after the org row); if the campaign update fails the debit is
  compensated. A partner that can't pay is **skipped — the pass is never refused because of a partner**.
  `partners.walletBalancePaise` has a CHECK (>= 0); `passesPrinted <= maxPasses` is a CHECK too;
- printed campaign ids are stored on `Token.partnerCampaignIds` and on the held `CreditTransaction`
  (`partnerCampaignIds`), so a paid online order mints its passes with them;
- a failed/expired online order refunds the partner wallets and campaign counters once (`REFUND` ledger rows).

Pass views now carry `printedPartners: PrintedPartner[]` next to `printedSponsors`: `POST /events/:id/tokens`,
`…/tokens/bulk` (each token), `GET /events/:id/tokens/:tokenId`, donation-with-passes responses, and public
pass orders. `PrintedPartner = { id (campaign), partnerId, name, message, tagline, websiteUrl, logoUrl }`.
- `GET /public/partners/:id/logo` (public) → the brand's logo image.

### Brand accounts
- `POST /partners/signup` (public, throttled) `{ brandName, contactName, email, mobile, password, gstin?, websiteUrl? }`
  → `{ verificationRequired: true, email, maskedEmail }`. Creates a `User` (no organization) + `Partner(PENDING)`;
  the account is activated with the emailed code (`POST /auth/verify-email`, same as volunteers).
- `GET /auth/me` → adds `partner: { id, name, status } | null`. The frontend routes partner users to `/partner`.
  Partner users have no memberships: every org/event route answers 404 for them.
- Account states: `PENDING` (can edit profile, recharge, request campaigns — nothing prints), `ACTIVE`,
  `SUSPENDED` / `REJECTED` (read-only: write routes → 403 `PARTNER_LOCKED`). A campaign can only be approved
  while its partner is `ACTIVE` (409 `PARTNER_NOT_ACTIVE`) — the super admin approves the account first.

### Partner portal (`/partner/*`, partner accounts only — others get 403 `NOT_A_PARTNER`)
- `GET /partner/me` → `{ partner, wallet: { state: OK|LOW|EXHAUSTED, message, passesLeft }, stats: { approved, requested, paused, passesPrinted, spent } }`
- `PATCH /partner/me` `{ name?, legalName?, gstin?, contactName?, contactEmail?, contactPhone?, websiteUrl?, tagline?, logoDataUrl?, removeLogo? }`
  (logo rules as sponsor logos: PNG/JPEG/WebP ≤ 300 KB, content-sniffed)
- `GET /partner/mandals?q&state&city&page&pageSize` → paged mandals with an upcoming/running festival (ACTIVE or
  DRAFT, ending today or later): `{ id, name, city, state, ratePerPass, events[] }`
- `GET /partner/campaigns?status&page` → paged `Campaign`
- `POST /partner/campaigns` `{ organizationId, eventId?, message (3–120), startDate, endDate, maxPasses? }` → `REQUESTED`;
  `ratePaise` is quoted from the mandal's partner rate now. Start ≥ today, ≤ 366 days, must overlap the festival.
- `POST /partner/campaigns/:id/cancel` (REQUESTED/APPROVED/PAUSED → CANCELLED)
- `GET /partner/wallet/transactions?page` → `{ type: RECHARGE|PASS_PRINT|REFUND|ADJUSTMENT, amount, balanceAfter, tokenCount, note, organization, event }`
- `GET /partner/recharges`, `POST /partner/recharges { amount }`, `POST /partner/recharges/:id/demo-pay { outcome }`
  (demo gateway, same gate as mandal recharge)

`Campaign = { id, status, printing: LIVE|SCHEDULED|EXPIRED|CAP_REACHED|PARTNER_INACTIVE|WALLET_EMPTY|null, message,
startDate, endDate, maxPasses, rate, passesPrinted, spent, estimate (rate × cap | null), organization, event | null,
reviewNote, reviewedAt, approvedAt, createdAt }` (+ `partner` in admin lists).

### Super admin
- `GET /platform/partners?q&status&page` → partners with `login`, `wallet` state and campaign counts by status
- `POST /platform/partners/:id/status` `{ status: ACTIVE|SUSPENDED|REJECTED, note? }` (note required unless ACTIVE;
  rejecting also rejects open requests)
- `POST /platform/partners/:id/adjust` `{ amount: "-50"|"500", reason }` (audited; can't go below 0)
- `GET /platform/partners/:id/transactions?page`
- `GET /platform/partner-campaigns?status&q&partnerId&page`
- `POST /platform/partner-campaigns/:id/review` `{ action: APPROVE|REJECT|PAUSE|RESUME|END, rate?, note? }` —
  `rate` (₹) only with APPROVE, then locked; REJECT needs a note.

## Pass print format (set by the platform)

Partner ads print on passes, so the **super admin** picks the layout per mandal; the mandal can't.
- `PATCH /platform/billing/mandals/:orgId` `{ passPrintFormat: AUTO|A4|THERMAL_80|THERMAL_58|null }` (null = platform default);
  `PUT /platform/billing/settings` `{ defaultPassPrintFormat }` (default `AUTO`).
- `AUTO` resolves per pass: **A4** (PDF-friendly page) when the pass carries 2+ ads (mandal sponsors + platform
  partners printed), otherwise **THERMAL_80**.
- The effective format is returned as `printFormat` on public pass orders, desk/bulk tokens, single-token views and
  donation-with-passes responses. `GET /organizations/:orgId/billing` and `GET /events/:id` return the setting as
  `passPrintFormat`; `passPrintFormat` sent in an event POST/PATCH is accepted but ignored.


## Mandal logo & banner, festival photo gallery

Bytes live behind the `ImageStore` interface (see ARCHITECTURE.md); payloads only ever carry URLs. Uploads are
**multipart/form-data**; the server sniffs the real format from the bytes (PNG / JPEG / WebP only — anything else 400)
and reads width/height from the header. Clients resize before upload (logo 512 px, banner 1920 px wide, photos
1920 px + a 400 px thumbnail, WebP/JPEG ≈0.85).

### Logo & banner — SETTINGS_UPDATE@org
- `PUT /organizations/:orgId/logo` (field `file`, ≤ 512 KB) / `PUT /organizations/:orgId/banner` (≤ 2 MB) →
  `{ logoUrl, bannerUrl }`. Oversize → 413. Replacing deletes the old bytes. Audited.
- `DELETE /organizations/:orgId/logo` | `/banner` → `{ logoUrl, bannerUrl }`.
- `GET /public/organizations/:orgId/logo` | `/banner` — public bytes, `Cache-Control: public, max-age=31536000, immutable`
  (the URL carries `?v=<updatedAt>`).
- Every public `organization` object (`/public/events/:id`, `/public/booking/events[/:id]`, pass orders, donation
  receipts, `GET /organizations/:orgId`) now has `logoUrl` and `bannerUrl` (null when absent) and, on public
  payloads, `landingSlug` (set only while the mandal's paid landing page is live — link the mandal name to `/m/<slug>`).

### Photos
Permissions: `GALLERY_VIEW` (view incl. private photos; Mandal Admin, Treasurer, Report Viewer) and `GALLERY_MANAGE`
(upload/caption/publish/delete; Mandal Admin).
- `GET /events/:eventId/photos?page&pageSize&public=true` — GALLERY_VIEW@event →
  `Paged<Photo> & { usage: { usedBytes, quotaBytes, photos } }`.
  `Photo = { id, eventId, caption, isPublic, width, height, sizeBytes, mimeType, takenAt, createdAt, uploadedById,
  url, thumbUrl, publicUrl, publicThumbUrl }`. `url`/`thumbUrl` need the bearer token (fetch as a blob);
  `publicUrl`/`publicThumbUrl` are set only while `isPublic`.
- `POST /events/:eventId/photos` — GALLERY_MANAGE@event, multipart: `files` (1–10 images, ≤ 3 MB each),
  optional `thumbs` (same count & order, ≤ 300 KB each; without them the full image doubles as the thumbnail),
  optional `meta` = JSON array `[{ caption?, takenAt?, isPublic? }]` per file → `201 { items: Photo[], usage }`.
  Photos are **private by default**. Per-mandal quota **300 MB** (full + thumbnail bytes) → `413 GALLERY_QUOTA_EXCEEDED`
  `{ usedBytes, quotaBytes }`.
- `PATCH /events/:eventId/photos/:photoId` `{ caption?, isPublic? }` — GALLERY_MANAGE@event.
- `DELETE /events/:eventId/photos/:photoId` — GALLERY_MANAGE@event → 204 (bytes deleted).
- `GET /events/:eventId/photos/:photoId/image?size=thumb|full` — GALLERY_VIEW@event, `private, max-age=31536000, immutable`.
- `GET /organizations/:orgId/photos/summary` — GALLERY_VIEW@org → `{ usage, years: [{ year, events: [{ id, name,
  festivalType, startDate, endDate, status, photos, publicPhotos, sizeBytes, coverThumbUrl }] }] }` (newest first).
- `GET /organizations/:orgId/photos?eventId&public=true&page` — GALLERY_VIEW@org → `Paged<Photo>`.
- Public (no login, only for ACTIVE/COMPLETED festivals): `GET /public/events/:eventId/photos?page&pageSize` →
  `Paged<{ id, eventId, caption, width, height, takenAt, url, thumbUrl }>`;
  `GET /public/photos/:photoId/image?size=thumb|full` (404 unless public; `public, max-age=86400`).

## Paid mandal landing page (`/m/<slug>`)

A mandal buys a yearly public page. Price = per-mandal override (`OrgBilling.landingPageYearlyPricePaise`) or the
platform default (`PlatformSettings.landingPageYearlyPricePaise`, ₹999 initially). The page is served only while
`paidUntil > now` **and** `enabled`; otherwise 404.

### Mandal
- `GET /organizations/:orgId/landing-page` — SETTINGS_VIEW@org → `{ state: NOT_ACTIVE|ACTIVE|EXPIRED|DISABLED,
  paidUntil, price, slug, publicPath, demoPayments, content, purchases (latest 5) }`.
- `PUT /organizations/:orgId/landing-page` — SETTINGS_UPDATE@org `{ enabled?, headline? (≤120), about? (≤4000, plain
  text), highlights? (≤6 × ≤80), contactPhone?, contactEmail?, instagramUrl?, facebookUrl?, youtubeUrl?,
  whatsappNumber?, featuredEventIds? (own festivals; empty = all active/upcoming), photoIds? (own PUBLIC photos;
  empty = latest 12 public), themeColor? (saffron|crimson|marigold|peacock|emerald|royal|magenta|indigo) }`.
  Social links must be `https://` on instagram.com / facebook.com, fb.com, fb.me / youtube.com, youtu.be (400 otherwise);
  WhatsApp is a phone number (10 digits get +91; stored as digits, shown as `https://wa.me/<digits>`). Empty string
  clears a field. `paidUntil` is **not** accepted (400 — unknown field).
- `GET /organizations/:orgId/landing-page/preview` — SETTINGS_VIEW@org → the public payload even when not active (`preview: true`).
- `POST /organizations/:orgId/landing-page/purchases` — SETTINGS_UPDATE@org → `{ id, amount, years: 1, status: PENDING, … }`
  (demo gateway; 403 `PAYMENT_UNAVAILABLE` when `BOOKING_DEMO_PAYMENTS` is off).
- `POST /organizations/:orgId/landing-page/purchases/:id/demo-pay` `{ outcome: success|fail }` — idempotent; on
  success `paidUntil = max(now, current paidUntil) + 1 year`. Audited `landing.purchased`.

### Super admin
- `PUT /platform/billing/settings` `{ landingPageYearlyPrice }`; `PATCH /platform/billing/mandals/:orgId` `{ landingPagePrice | null }`.
- `GET /platform/billing/mandals` rows' `billing.landingPage = { price, paidUntil, active }`; `overrides.landingPagePrice`.
- `GET /platform/billing/summary` adds `landingPageEarned`, `landingPagesSold` (PAID purchases); both are part of `totalEarned`.
- `POST /platform/landing-pages/:orgId/grant` `{ years (1–5) | until: YYYY-MM-DD, reason }` (free, audited `landing.granted`);
  `POST /platform/landing-pages/:orgId/revoke` `{ reason }` (sets paidUntil = now, audited); `GET /platform/landing-pages/:orgId`;
  `GET /platform/landing-purchases?page`.

### Public
- `GET /public/landing/:slug` → `{ slug, organization: { id, name, city, state, address, logoUrl, bannerUrl }, theme,
  headline, about, highlights, contact: { phone, email }, social: { instagram, facebook, youtube, whatsapp },
  upcoming: EventCard[], past: [{ year, events: EventCard[] }], photos: PublicPhoto[], sponsors }` where
  `EventCard = { id, name, festivalType, description, location, city, startDate, endDate, status, bookable, fromPrice }`.
  `sponsors` are the mandal-wide (not festival-specific) active sponsors.

## Peak-day pricing

Date-based overrides of slot prices, resolved in one place (`backend/src/common/pricing.ts`) for availability,
order creation and the admin preview.

**Precedence for (slot, date):** only active rules covering the date and the slot (`timeSlotIds` empty = all slots);
any matching `DATES` rule beats every `WEEKENDS` rule; within the winning kind the **highest** resulting price wins
(ties → the oldest rule). A rule is either `fixedPrice` or `upliftPercent` (price = base × (1 + %), rounded to the paisa).
Weekends = Saturday and Sunday of the calendar date.

- `GET /events/:eventId/price-rules` — EVENT_VIEW@event → `PriceRule[] = { id, label, kind: DATES|WEEKENDS, dates[],
  appliesTo: SLOTS|TICKETS|BOTH, timeSlotIds[], programmeItemIds[], fixedPrice | null, upliftPercent | null, isActive, createdAt }`.
  `appliesTo` (default SLOTS) says whether the rule prices day passes, programme tickets or both; `programmeItemIds`
  empty = every ticketed programme on the rule's days. The list for the side a rule doesn't price is dropped on save.
- `POST /events/:eventId/price-rules` — SETTINGS_UPDATE@event `{ label, kind, dates? (DATES: ≥1, all within the
  festival), timeSlotIds?, fixedPrice? | upliftPercent? (exactly one; 1–1000 %), isActive? }`. 400 for dates outside
  the festival, foreign slots, both/neither price, or a weekend rule on a festival with no Sat/Sun. Audited.
- `PATCH /events/:eventId/price-rules/:ruleId` (same fields; sending one price kind clears the other), `DELETE …` → 204.
- `GET /events/:eventId/price-rules/preview` — EVENT_VIEW@event → `{ days: [{ date, weekend, slots: [{ slotId, label,
  basePrice, price, ruleLabel }], tickets: [{ itemId, label, basePrice, price, ruleLabel }] }], truncated }` (first 120 days;
  `tickets` = that day's ticketed programmes, cancelled ones left out).
- Public: `GET /public/booking/events/:id/availability?date` slots now carry `price` (effective), `basePrice`,
  `ruleLabel`; `GET /public/booking/events/:id` adds `peakDates: [{ date, label }]` (days where some slot costs more
  than base). Its `slots[].price` and every `fromPrice` stay the **minimum base price** (catalogue/explore filters
  aren't date-specific).
- `POST /public/booking/orders` charges the effective price: `unitPrice` is the effective per-person price, the GST
  slab is decided on it (₹90 base +20% = ₹108 → 18% with a ₹100 threshold), and commission/settlement follow the
  order amount. Orders return `priceRuleLabel`. Programme tickets use `ticketPrice()` (rules with `appliesTo` TICKETS/BOTH). Desk
  tokens record no money; for desk tickets `GET …/desk-tickets` shows the effective price to collect.

## Registration control: mandal registrations, per-event review & fees, field agents

Nothing is published until the super admin verifies the mandal **and** each event's registration fee is paid.
`Event.approvalStatus` (separate from the operational `status`):
`DRAFT → SUBMITTED → APPROVED_AWAITING_PAYMENT → LIVE`, plus `CHANGES_REQUESTED` (back to the mandal) and `REJECTED`
(also used for a policy unpublish). Only `LIVE` events are listed/bookable (`/public/booking/*`, `/public/events*`,
landing pages, public photos, partner directory), can issue passes (`409 EVENT_NOT_LIVE` on desk/bulk/donation passes),
scan (`403 UNAUTHORIZED`, "not live yet"), or be set `ACTIVE/COMPLETED` (`409 EVENT_NOT_LIVE` — a not-live event may
only be `DRAFT`/`CANCELLED`). Paying the fee makes the event `LIVE` and a `DRAFT` one `ACTIVE`.
Events that existed before this feature are `LIVE` with `approval.legacy = true` (fee 0).

Event payloads (`GET /events/:id`, org event lists) add `approvalStatus` and
`approval: { status, legacy, feeQuoted, fee, feeSource (MANDAL|FESTIVAL_TYPE|GROUP|DEFAULT|ADMIN|LEGACY), submittedAt, reviewedAt, reviewNote, liveAt }`.

**Content policy.** `GET /public/legal/content-policy` → `{ version, rule, declaration, notAllowed[], consequences[] }`.
Every registration and every event submission needs `declarationAccepted: true` (else `400 DECLARATION_REQUIRED`); a
`LegalDeclaration { version, context REGISTRATION|EVENT_SUBMISSION, acceptedById, onBehalf, ipAddress, userAgent, acceptedAt }`
row is stored.

**Fees.** Precedence: mandal override (`OrgBilling.eventFeePaise`) › festival type › catalog group › platform default
(`PlatformSettings.defaultEventFeePaise`, ₹499). Quoted at submission, locked at approval (the super admin may edit it).
- `GET /public/event-fee-quote?festivalType=` → `{ fee, source }` (no mandal override).
- `PUT /platform/billing/settings` adds `defaultEventFee`, `agentReferralFee`, `agentCommissionPercent`;
  `PATCH /platform/billing/mandals/:orgId` adds `eventFee | null`; `GET /organizations/:orgId/billing` adds `eventFee`.
- `GET /platform/event-fee-rates` → `{ defaultFee, groups: [{ group, fee|null }], types: [{ key, label, group, custom, fee|null }] }`;
  `PUT /platform/event-fee-rates` `{ scope: TYPE|GROUP, key, fee: "999" | null }` (null removes; audited).
- `GET /platform/billing/summary` adds `eventFeesEarned`, `eventFeesPaid` (PAID only — waived/refunded excluded; part of
  `totalEarned`), `agentEarningsDue`, `agentPayoutsMade`.

### Festival catalog
- `GET /public/festival-types` = code presets + custom types the super admin added to the catalog (`custom: true`, keys stay UPPER_SNAKE).
- `PATCH /organizations/:orgId` `festivalTypes` is **super admin only** (a mandal sending a different list → `403 FESTIVAL_TYPES_LOCKED`;
  re-sending the same list is ignored). Keys must be presets or approved custom types (`400 UNKNOWN_FESTIVAL_TYPE`).
  `POST /organizations` (super admin) accepts `festivalTypes[]` and `agentId`.
- Event create/update by a mandal: a type outside a non-empty allowed list → `400 FESTIVAL_NOT_ALLOWED` (changing an existing
  event's type is checked too; untouched legacy events keep working). `POST /organizations/:orgId/events` accepts
  `customFestival: { name, group (a catalog group), description? }` instead of `festivalType` ("my event isn't listed"):
  a `CustomFestivalType` (PENDING) is created for this mandal and reviewed with the event. The festival type can't change while
  `SUBMITTED` / `APPROVED_AWAITING_PAYMENT` (`409 EVENT_IN_REVIEW`).
- `GET /platform/custom-festival-types`; `PATCH /platform/custom-festival-types/:key` `{ inCatalog?, label?, status? }`.

### Mandal registration
- `POST /public/mandal-registrations` (rate limited) `{ orgName, state?, city?, address?, contactName, mobile, email, password,
  referralCode?, declarationAccepted, events: [{ festivalType | custom: { name, group, description? }, name, startDate, endDate,
  location?, venueAddress? }] (1–10) }` → `201 { verificationRequired, email, maskedEmail, registrationId }`. Creates the
  applicant user (locked until the emailed code) and a `PENDING_VERIFICATION` registration; `POST /auth/verify-email` moves it to
  `PENDING_REVIEW`. `409 MOBILE_TAKEN | EMAIL_TAKEN`; `400 INVALID_REFERRAL_CODE` (unknown or suspended agent).
- `GET /public/referral/:code` → `{ valid, code, agentName }` (first name only).
- `POST /me/mandal-registrations` — a logged-in user (verified email, not partner/agent) applies; same body minus contact/password.
- `GET /me/mandal-registrations` → `MandalRegistration[] = { id, status, source SELF|AGENT, orgName, …, agent, organization,
  reviewNote, requestedEvents: [{ index, festivalType, custom, name, dates, quotedFee, feeSource }], events: [{ id, name,
  approvalStatus, fee, payment: FeePayment | null }] }`.
- `PATCH /me/mandal-registrations/:id` — only while `CHANGES_REQUESTED`; resubmits (`PENDING_REVIEW`), declaration again.
- `POST /auth/set-password` `{ token, password }` — single-use link (72 h) mailed to the contact of an agent-filed registration;
  sets the password, verifies the email, returns `{ accessToken, user }`. `400 INVALID_LINK`.
- `GET /auth/me` adds `agent: { id, name, code, status } | null` and `mandalRegistrations: [{ id, status, orgName, organizationId, reviewNote, createdAt }]`.

Super admin:
- `GET /platform/mandal-registrations?status&q&page` (oldest first for `PENDING_REVIEW`), `GET /platform/mandal-registrations/:id` (+ `declarations`).
- `POST /platform/mandal-registrations/:id/approve` `{ slug?, extraFestivalTypes?, events?: [{ index, fee?, addToCatalog? }] }` —
  one transaction: Organization (agent attribution from the registration) + billing account, applicant → MANDAL_ADMIN,
  `festivalTypes` = the requested types (+ extras), custom types approved (optionally into the catalog), each event created as
  `APPROVED_AWAITING_PAYMENT` with its fee locked and a pay link (fee 0 → `LIVE`). Emails the contact the pay links.
- `POST …/request-changes` `{ note }`, `POST …/reject` `{ reason }` (both emailed, audited).

### Per-event review (approved mandals)
- `GET /events/:eventId/approval` — EVENT_VIEW@event → `approval + { quote: { fee, source }, customFestival, payments: FeePayment[], canSubmit }`.
- `POST /events/:eventId/submit` — EVENT_UPDATE@event `{ declarationAccepted }` → from `DRAFT|CHANGES_REQUESTED` to `SUBMITTED`
  with the fee quoted (`409 EVENT_ALREADY_SUBMITTED` otherwise).
- Super admin: `GET /platform/event-reviews?status (default SUBMITTED)&q&organizationId`, `GET /platform/events/:eventId/review`,
  `POST /platform/events/:eventId/approve` `{ fee?, addToCatalog? }`, `…/request-changes` `{ note }`, `…/reject` `{ reason }`,
  `…/unpublish` `{ reason }` (LIVE → REJECTED, ACTIVE → DRAFT; audited `event.unpublished_policy_violation`).

### Event fee payment
`FeePayment = { id, amount, status PENDING|PAID|WAIVED|CANCELLED|EXPIRED|REFUNDED, method ONLINE|CASH|BANK_TRANSFER|WAIVER,
paymentReference, note, expiresAt, paidAt, refundedAt, refundReason, payUrl }` — `payUrl` (`<web>/pay/event-fee/<opaque token>`)
is set only while the link can be paid (14 days; one open link and at most one PAID/WAIVED row per event, DB-enforced).
- Public: `GET /public/event-fee/:token` → `{ amount, status, expiresAt, paidAt, event: { name, festivalType, dates, location, city, live },
  organization, demoPayments }`; `POST /public/event-fee/:token/demo-pay` `{ outcome }` (idempotent: a paid link answers PAID again;
  `409 FEE_LINK_EXPIRED | FEE_LINK_CLOSED`; `403 PAYMENTS_UNAVAILABLE` without `BOOKING_DEMO_PAYMENTS`).
- Super admin: `POST /platform/events/:eventId/fee/link` (new link, old one cancelled), `…/fee/email` → `{ sentTo: [masked] }`,
  `…/fee/mark-paid` `{ method: CASH|BANK_TRANSFER, reference, note? }`, `…/fee/waive` `{ reason }`,
  `…/fee/refund` `{ reason }` → `{ unpublished, passesIssued, payments }`: with no passes issued the event returns to
  `APPROVED_AWAITING_PAYMENT` (DRAFT, new link); otherwise the refund is only recorded. All audited (`event_fee.*`).

### Field agents
Agent accounts are users with `agentId` (no memberships → 404 on every org/event route, 403 on `/platform/*` and `/partner/*`).
`/agent/*` routes need an agent account (`403 NOT_AN_AGENT`); writes need `ACTIVE` (`403 AGENT_SUSPENDED`).
- `GET /agent/me` → `{ agent: { id, name, phone, email, code, status, referralLink }, rates: { referralFee, commissionPercent, … },
  stats: { registered, pending, approved, rejected, mandals, liveMandals, liveEvents }, earnings: { earned, reversed, paid, due } }`.
- `GET /agent/mandals?status&q&page` → `Paged<MandalRegistration> & { attributed: [...] }` (registrations filed by / referred to the agent,
  with event + fee status; plus mandals the super admin credited to it).
- `POST /agent/mandal-registrations` `{ orgName, …, contactName, mobile, email, events, declarationAccepted }` → `PENDING_REVIEW`
  (source AGENT, declaration `onBehalf`); the contact is emailed a set-password link.
- `GET /agent/ledger?page`, `GET /agent/payouts?page`.

Earnings (`AgentLedgerEntry`, types EARNED / PAID / REVERSED): a **REGISTRATION** referral (agent override, else
`agentReferralFee`, ₹200) is earned when the mandal pays a fee and has no live referral yet — i.e. its first paid fee
(waivers don't count); a **COMMISSION** (`commissionPercent`, default 0%) on every paid fee. Idempotent: mandal row lock + partial
unique indexes (one live referral per mandal, one commission per payment). A refund reverses what that payment earned.
Suspended agents don't earn.

Super admin:
- `GET /platform/agents?status&q&page` (with stats + earnings), `POST /platform/agents` `{ name, phone, email, code?, referralFee?,
  commissionPercent? }` → `{ agent, temporaryPassword }` (also emailed), `GET /platform/agents/:id` (+ mandals),
  `PATCH /platform/agents/:id` `{ name?, status?, referralFee? | null, commissionPercent? | null, reason? }`,
  `GET /platform/agents/:id/ledger|payouts`, `POST /platform/agents/:id/payouts` `{ amount, paidOn, reference, note? }`
  (`400 PAYOUT_EXCEEDS_DUE`; serialized on the agent row), `POST /platform/organizations/:orgId/agent` `{ agentId | null, reason }`
  (audited attribution). `GET /organizations` (super admin) rows add `agent` and `registration.source`; `GET /users?kind=AGENT`.

## Blogger / influencer referrals

Bloggers sign themselves up, pick festivals to promote, and earn a commission
(paid by the platform) on every **paid** pass booking made through their
per-festival referral code / link. A blogger account (`User.bloggerId`) has no
memberships: every org/event route answers 404, `/blogger/*` answers 403
`NOT_A_BLOGGER` to anyone else. `/auth/me` carries `blogger: { id, name, status }`.

### Public
- `POST /bloggers/signup` — `{ name, email, mobile, password, eventIds[1..10], youtubeUrl?, instagramHandle?, blogUrl?, audience?, city?, bio? }`.
  At least one channel (400 `CHANNEL_REQUIRED`); every event must be platform-LIVE and not over (400 `EVENT_NOT_PROMOTABLE`).
  Account is locked until the emailed code is verified, then `PENDING` until the super admin approves.
- `GET /public/booking/events/:eventId/referral?code=X` → `{ code, bloggerName }`, 404 `REFERRAL_CODE_INVALID` when the
  code isn't an approved promotion of THIS festival with an ACTIVE blogger.
- `POST /public/booking/orders` takes `referralCode?`. An invalid code is ignored (the booking still works); the response has
  `referral: { bloggerName } | null`. A buyer whose mobile (last 10 digits) or email matches the blogger's is not attributed.
- Referral link: `/f/<eventId>?ref=CODE` → the booking page carries the code (remembered 30 days per festival on the device).

### Blogger portal
`read` = any blogger; `write` = PENDING or ACTIVE (403 `BLOGGER_INACTIVE` otherwise).
- `GET /blogger/me` — profile, default commission, earnings `{ earned, reversed, paid, due }`, stats.
- `PATCH /blogger/me` (write) — profile/channels (at least one channel must remain).
- `GET /blogger/promotions` — per festival: status, `code`, `link`, commission, stats (referrals, paid bookings, visitors, gross, commission).
- `POST /blogger/promotions` (write) — `{ eventId }`; 409 `ALREADY_REQUESTED`, `TOO_MANY_PENDING` (10).
- `GET /blogger/ledger`, `GET /blogger/payouts` — paged. Ledger rows show the booking's invoice number and size, never the buyer.

### Super admin
- `GET /platform/bloggers?status&q`, `GET /platform/bloggers/:id`, `PATCH /platform/bloggers/:id/status` `{ status: ACTIVE|REJECTED|SUSPENDED, note? }`
  (ACTIVE = approve / re-activate; only PENDING can be REJECTED, which also rejects its pending requests). Emails the blogger.
- `GET /platform/blogger-promotions?status&q` — review queue.
- `POST /platform/blogger-promotions/:id/review` `{ decision: APPROVE|REJECT|REVOKE, note?, code?, commissionMode?: DEFAULT|PERCENT|FIXED, commissionValue? }`.
  APPROVE needs an ACTIVE blogger and a promotable festival and assigns the code (re-approving a revoked one keeps its code). Emails the blogger.
- `PATCH /platform/blogger-promotions/:id/commission` `{ commissionMode, commissionValue? }` — applies to bookings paid from now on.
- `POST /platform/bloggers/:id/payouts` `{ amount, paidOn, reference, note? }` — 400 `PAYOUT_EXCEEDS_DUE`.
- `POST /platform/referral-ledger/:entryId/reverse` `{ reason }` — for a refund made outside Parvsetu; 409 `ALREADY_REVERSED`.
- `GET /platform/referrals/report?bloggerId&eventId&from&to&format=json|csv` — per promotion: referrals, paid bookings, visitors,
  payments, commission earned / reversed / net; totals + payouts.
- `PUT /platform/billing/settings` takes `referralCommissionMode` (`PERCENT` | `FIXED`) + `referralCommissionValue` (% or ₹).

### Commission rules
- PERCENT = % of the booking's ex-GST ticket value; FIXED = ₹ per paid booking, capped at the ticket value. Free bookings earn nothing.
- Credited in the payment transaction (order row locked), at most once per booking — a partial unique index backs it.
- Reversed (once) when every pass of the booking is cancelled, or by the super admin. A reversed booking never re-earns.
- A suspended blogger or a revoked promotion earns nothing, even for bookings placed before.
- Mandals see `referral: { code, bloggerName }` on `GET /events/:eventId/pass-orders`.

## Anonymous donations (gupt daan)

- `POST /events/:eventId/donations` takes `isAnonymous: true`; `donorName` is then optional and **never stored** (even if sent).
  A named donation without a name → 400 `DONOR_NAME_REQUIRED`. Mobile/email stay optional, used only to deliver the receipt.
- Donations carry `isAnonymous`; `donorName` is `null` for anonymous ones. A CHECK constraint keeps the two consistent.
- Receipts (staff and public `/public/receipts/:id`) carry `isAnonymous` and `eligibleFor80G` (false for anonymous — no name/PAN).
- `PATCH …/donations/:id` takes `makeAnonymous: true` (one-way): erases the name from the donation and from the visitor
  record of its passes. The erased name is not copied into the audit log.

## Stall booking cancellation & refunds; stall rent in reports

- `POST /events/:eventId/stall-bookings/:id/cancel` (STALL_MANAGE) `{ reason (5–500), refund?: "2500" (default: everything paid), refundReference? }`
  → the booking (status `CANCELLED`, `cancelledAt`, `cancelReason`, `refund`, `refundReference`, `creditNoteNo`).
  Only a PAID booking (409 `BOOKING_NOT_PAID`; conditional update, so a double cancel gets 409). Refund > paid → 400 `REFUND_TOO_HIGH`.
  - Stalls are freed immediately.
  - Money: one negative settlement row (`sourceType STALL_REFUND`, `sourceId refund:<bookingId>`): the platform returns its fee
    on the refunded share, the rest comes off the mandal's next payout. The refund itself goes back to the vendor through the gateway
    (demo: recorded only — `refundReference` holds the gateway/UPI reference).
  - A refund on a booking with a GST tax invoice gets a credit note `PREFIX-SCN-YYYY-NNNNN` (per-event counter).
- Vendor booking views show `status: CANCELLED`, the refund and the credit note.
- `GET /events/:eventId/reports/finance` adds `stallRent { total, bookings, stalls, refunds }` (paid + cancelled bookings by payment
  date, net of refunds) and includes it in `balance`; `reports/summary` adds `stallRent` (DONATION_VIEW, like pass sales).
- `GET /events/:eventId/reports/gst` adds `stallRent { totals, invoices, creditNotes }` and `allTotals` (passes + stall rent − credit notes);
  the CSV keeps its columns and adds a leading `type` (`pass` | `stall` | `stall_credit_note`, credit notes negative).
- `GET /organizations/:orgId/reports/annual` adds `stallRent` to income, months and festivals (CSV gets a `stallRent` column).
- Platform billing summary: `stallFeesEarned` / `stallGross` are net of refunds.

## 80G donation tax: registration, eligibility, receipts, Form 10BD / 10BE

**Needs CA review before real filings.** Parvsetu records and reports; it never computes tax. Form 10BE is generated by the
income-tax portal after Form 10BD is filed — Parvsetu tracks its issue.

Permissions: `DONATION_TAX_VIEW` (80G state, year summaries, masked donor IDs) and `DONATION_TAX_MANAGE` (80G registration,
donor IDs, Form 10BD export/filing, Form 10BE issue). Treasurer: both; Report viewer: view; Mandal admin: all.

### Mandal 80G registration
- `GET /organizations/:orgId/tax-profile` (TAX_VIEW) → `{ urn, urnIssuedOn, validFrom, validTo, pan (masked), sectionCode, deductionPercent, status, expired, reviewNote }` or null.
- `PUT /organizations/:orgId/tax-profile` (TAX_MANAGE) `{ urn, urnIssuedOn, validFrom, validTo?, pan, sectionCode? }` → status `SUBMITTED`.
  No status / deduction fields (400 if sent). Changing a VERIFIED profile sends it back to `SUBMITTED` and re-checks every donation.
- Super admin: `GET /platform/tax-profiles?status`, `POST /platform/tax-profiles/:orgId/review` `{ decision: VERIFY|REJECT, deductionPercent?: 50|100, note? }`
  (VERIFY needs the deduction; REJECT needs a note; a VERIFIED profile can be withdrawn with REJECT). Every donation of the mandal is re-evaluated.

### Per donation
- Eligibility is decided by the server only (`tax-rules.ts → evaluate80G`), stored on the donation's tax record and re-evaluated in the
  same transaction as every change: payment confirmed/refunded (incl. webhooks), made anonymous, donor ID added/removed, profile verified/changed.
  Not eligible when: not paid / refunded, anonymous, no VERIFIED profile, donated outside the URN's validity (IST date), cash above
  `tax80GCashLimit` (₹2,000), or no donor ID.
- `POST /events/:eventId/donations` takes `taxId?: { idType: PAN|AADHAAR|PASSPORT|VOTER_ID|DRIVING_LICENSE|RATION_CARD|TIN, idNumber, address? }`
  (ignored for anonymous donations). `PUT …/donations/:id/tax-id` (TAX_MANAGE) adds/replaces it; `POST …/tax-id/clear` removes it.
  An anonymous donation refuses an ID (400 `ANONYMOUS_NO_TAX_ID`); a bad number → 400 `BAD_DONOR_ID`.
- Donor IDs are AES-GCM encrypted; responses show `PAN ••••234F`; the audit log stores masked values only; a keyed hash groups a donor's donations.
- Donations carry `tax: { eligibleFor80G, deductionPercent, financialYear, ineligibleReason, ineligibleLabel, donorId?, idType?, hasDonorId?, donorAddress? }`
  (the ID fields only with TAX_VIEW).
- Receipts: `eligibleFor80G` and `tax80G { urn, urnIssuedOn, deductionPercent, donorId, donorAddress, financialYear }` — a receipt claims 80G only then
  (an 80G number on the payout account alone no longer does).
- `GET …/donations/:id/documents` (TAX_VIEW) — receipt versions: a change to what the receipt says supersedes it with a new version;
  a refund cancels it. Never deleted.

### Form 10BD / 10BE (per mandal, per financial year "2026-27")
- `GET /organizations/:orgId/tax/year?fy=` (TAX_VIEW) — totals, ineligible breakdown, anonymous total with the s.115BBC threshold
  (information only), current filing, earlier filings, and per-donor rows (masked ID, amount, receipts, Form 10BE status:
  `AWAITING_10BD` | `READY` | `ISSUED`). Due date from `tax10BDDueMonthDay` (31 May).
- `…?fy=&format=csv` (TAX_MANAGE + REPORT_EXPORT; audited) — the portal's Form 10BD columns, one row per donor and mode of receipt,
  with the FULL donor ID. 409 `NO_VERIFIED_80G` without a verified profile.
- `POST /organizations/:orgId/tax/years/:fy/form-10bd` (TAX_MANAGE) `{ ackNumber, filedOn }` — records the filing; a later one supersedes
  it (correction). A change to a filed donation (refund, ID, anonymity) marks the filing `REVISION_NEEDED`.
- `POST /organizations/:orgId/tax/years/:fy/form-10be` (TAX_MANAGE) `{ donorKey, certificateNumber, issuedOn }` — only after a current
  `FILED` 10BD that includes all the donor's donations (409 `FILE_10BD_FIRST` / `NOT_IN_FILED_10BD`); re-issue = new version.
- Platform settings: `tax80GCashLimit` (₹), `tax10BDDueMonthDay` (MM-DD).

## Instagram photo import (landing pages)

Setup and behaviour: `docs/INSTAGRAM.md`. Off (503 `INSTAGRAM_NOT_CONFIGURED`) until `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET` are set.

- `GET /organizations/:orgId/instagram` (SETTINGS_VIEW) → `{ configured, simulated, connection: { username, profileUrl, accountType, status ACTIVE|EXPIRED, connectedAt, tokenExpiresAt, lastSyncAt, lastSyncError } | null, counts { pending, approved, rejected }, usage }`.
- `POST /organizations/:orgId/instagram/connect` (SETTINGS_UPDATE) → `{ url }` — send the browser there (Instagram login).
- `POST /instagram/callback` (logged in) `{ code, state }` → `{ organizationId, username, added, skippedVideos, pending }`. The state is HMAC-signed
  (org, user, 10 min); 400 `INSTAGRAM_BAD_STATE` / `INSTAGRAM_STATE_EXPIRED`, 403 `INSTAGRAM_WRONG_USER`, 409 `INSTAGRAM_IN_USE` (account connected to another mandal).
- `POST /organizations/:orgId/instagram/sync` (SETTINGS_UPDATE) → `{ added, skippedVideos, pending }`; 409 `INSTAGRAM_NOT_CONNECTED` / `INSTAGRAM_EXPIRED`.
- `POST /organizations/:orgId/instagram/disconnect` (SETTINGS_UPDATE) `{ removePhotos? }`.
- `GET /organizations/:orgId/instagram/media?status=PENDING|APPROVED|REJECTED` (SETTINGS_VIEW), paged.
- `GET /organizations/:orgId/instagram/media/:id/image` (SETTINGS_VIEW) — the stored copy, or for a pending photo a fresh copy from Instagram (not kept).
- `POST /organizations/:orgId/instagram/media/approve` (SETTINGS_UPDATE) `{ ids[≤30] }` → `{ results: [{ id, ok, error?, code? }], status }` — per photo
  (`NOT_PENDING`, `INSTAGRAM_POST_GONE`, `PHOTO_TOO_LARGE`, `GALLERY_QUOTA_EXCEEDED`).
- `POST …/media/reject` (pending → not shown; approved → removed from the page, stored copy deleted), `POST …/media/restore` (back to the queue).
- Public: `GET /public/instagram/:id/image` (approved only, cached a day); the landing payload has `instagram: { username, profileUrl, photos[≤24] } | null`
  and a layout section `instagram` (GRID | CAROUSEL).
- Meta: `POST /public/instagram/deauthorize`, `POST /public/instagram/data-deletion` (form field `signed_request`, HMAC-SHA256 with the app secret).
- Approved photos count toward the mandal's 300 MB (`usage.breakdown.instagramBytes`).

## Notifications (web push)

Works in Chrome / Android / desktop, and on iPhone once Parvsetu is on the home screen (iOS 16.4+). No setup: the API makes
its own VAPID key pair on first use (`push_keys`, private key encrypted). Sending is best-effort and never fails the action
that triggered it; endpoints the push service reports gone (404/410) are deleted. Payload: `{ title, body, url, tag }` —
the service worker (`public/sw.js`) shows it and opens `url` on tap.

- `GET /public/push/key` → `{ publicKey }` (the application server key for `PushManager.subscribe`).
- `POST /public/booking/orders/:orderId/push` `{ k, subscription: { endpoint (https), keys { p256dh, auth }, lang? } }` — visitor:
  remind this phone about the pass (404 with a wrong access key). One reminder per order, about 3 hours before its window starts
  (every 10 minutes the API claims due orders with a conditional update, so it never sends twice), in the subscription's language.
- `POST /push/subscriptions` (signed in) `{ endpoint, keys, lang? }` — this phone gets the user's alerts;
  `GET /push/subscriptions/status?endpoint=` → `{ subscribed }`.
- `POST /public/push/unsubscribe` `{ endpoint }` — turns notifications off on that phone.
- Alerts sent today: new Instagram photos to review (the admin who connected), blogger account / festival promotion decisions
  (every login of the blogger), stall booking cancelled by the mandal (every login of the vendor), pass reminders (visitors).

## Festival programme / line-up

What happens on each day of a multi-day festival (Durga Puja's ten days, Navratri's nine nights): performances, pujas,
competitions, chief guests, with artists, posters and a video link. Shown on `/f/<eventId>` under **Programme & line-up**
(star line-up strip, one tab per day, Indoor / Outdoor filter, "Book passes for this day" → `/book/<id>?date=YYYY-MM-DD`).

- `GET /events/:eventId/programme` (EVENT_VIEW) → `{ startDate, endDate, timezone, days: [{ date, inRange, title, subtitle, items[] }] }` —
  every festival day, plus any day left outside the range after the festival dates changed (`inRange: false`, never public).
- `PUT /events/:eventId/programme/days/:date` (EVENT_UPDATE) `{ title?, subtitle? }` — day heading ("Maha Ashtami"); both empty removes it.
- `POST /events/:eventId/programme/items` (EVENT_UPDATE) `{ date, startTime HH:mm, endTime?, title, category?, description?, setting? INDOOR|OUTDOOR|null,
  stage?, language?, ageLimit?, videoUrl?, isHeadline?, status? SCHEDULED|CANCELLED, statusNote?, isPublished?, sortOrder?, guests?[≤10] }`.
  `category`: PERFORMANCE | PUJA | CULTURAL | COMPETITION | CHIEF_GUEST | WORKSHOP | OTHER. `guests[]`: `{ id?, name, role?, bio?, instagramUrl? }`.
  `videoUrl` must be a YouTube video/short/live or an Instagram reel/post link (stored normalised); `instagramUrl` takes `@handle` or a profile link.
  The date must be inside the festival; at most 200 items per festival.
- `PATCH /events/:eventId/programme/items/:itemId` — same fields, all optional. A `guests` list replaces the old one: rows with an `id` are
  updated (and keep their photo), missing ones are deleted with their photo, rows without `id` are added. Guests come back in the order sent.
- `DELETE /events/:eventId/programme/items/:itemId` → 204 (poster and artist photos deleted too).
- `POST /events/:eventId/programme/days/:date/copy-to/:to` → `{ copied }` — copies items and guests (no images) as unpublished, non-headline drafts.
- `PUT …/items/:itemId/poster` (multipart `file`, ≤ 2 MB) and `PUT …/items/:itemId/guests/:guestId/photo` (≤ 512 KB) → the item;
  `DELETE` the same paths to remove. PNG / JPEG / WebP, sniffed. Both count toward the mandal's 300 MB
  (`usage.breakdown.programmeBytes`; 413 `GALLERY_QUOTA_EXCEEDED`).
- Organiser image URLs (`/events/:eventId/programme/images/poster|photo/:id`, EVENT_VIEW) work for drafts too.
- Public: `GET /public/events/:eventId/programme` → `{ startDate, endDate, timezone, days: [{ date, dayNumber, title, subtitle, items[] }],
  headliners: [{ itemId, date, startTime, title, category, name, role, photoUrl }] }` — LIVE + ACTIVE/COMPLETED festivals only (else 404),
  published items only, empty days left out. Items carry `video: { provider YOUTUBE|INSTAGRAM, url, embedUrl } | null` and `posterUrl`.
  Headliners are the guests of non-cancelled headline items. Images: `GET /public/programme/items/:id/poster`,
  `GET /public/programme/guests/:id/photo` (published items of public festivals only, cached a day).

## Festival page addresses & search engines

Every festival has a readable public address `/f/<slug>` (e.g. `/f/shree-durga-mandal-durga-puja-2026`). Rules (`common/event-slug.ts`):
6–80 characters, `a-z 0-9` and single hyphens, must contain the festival's start year as its own word (the same festival repeats
every year), not only numbers, not a reserved word. New festivals get mandal + name + year automatically; the seed backfills older ones.

- `GET /events/:eventId/slug/check?slug=` (EVENT_UPDATE) → `{ slug (normalised), current, year, valid, available, reason, suggestion }`.
- `PUT /events/:eventId/slug` (EVENT_UPDATE) `{ slug }` → `{ slug }`; 400 `SLUG_INVALID`, 409 `SLUG_TAKEN`. The previous address becomes an
  alias (`EventSlugAlias`): it still opens the page and no other festival can take it; the festival itself can take it back.
- `GET /public/events/:idOrSlug` accepts the id, the current slug or an old one; `slug` in the answer is the current address.
  `GET /events/:eventId` and landing-page event cards include `slug`.
- `GET /public/sitemap` → `{ festivals: [{ path, updatedAt, upcoming }], mandals: [{ slug, updatedAt }] }` — public festivals and live
  landing pages only; the site serves it as `/sitemap.xml` (plus `/robots.txt`, which keeps the organiser app, checkout, passes and
  receipts out of search engines).
- The festival page carries a canonical link, `hreflang` alternates (`?lang=hi` …) and schema.org `Event` JSON-LD (dates, place,
  organiser, ticket price range, headline artists from the programme). An old `/f/<id>` link switches the browser bar to the
  address without a reload, keeping `?ref=` and `#day-…`.

## Competitions (swimming, dhunuchi, rangoli, drawing, garba, quiz…)

A festival runs competitions; each has categories (age group / gender / event) with their own fee and spots. Visitors enter without
an account and **pay online only** (same gateways as passes; free categories confirm at once). Rules in `competitions.rules.ts`.

Organiser (`/events/:eventId/…`; set-up, entries and results need EVENT_UPDATE — check-in also TOKEN_SCAN):
- `GET competitions` (EVENT_UPDATE or TOKEN_SCAN) → competitions with categories and counts (`taken` = paid + unexpired unpaid, `paid`, `checkedIn`).
- `POST competitions` / `PATCH competitions/:id` `{ name, kind SWIMMING|RUNNING|DANCE|ART|QUIZ|SPORTS|OTHER, resultType TIME|SCORE|RANK, date, startTime,
  venue?, setting? INDOOR|OUTDOOR, lanes? 2–12, description?, rules?, safetyDeclaration?, registrationOpen?, registrationClosesAt?, isPublished?,
  resultsPublished? (PATCH), categories?[{ id?, name, gender ANY|MALE|FEMALE, minAge?, maxAge?, fee, capacity?, isActive? }] }`. The date must be in
  the festival. A category list replaces the old one; a removed category that has entries is kept inactive (`keptInactive` in the answer).
  `resultType` can't change once results exist (409 `RESULTS_RECORDED`).
- `DELETE competitions/:id` → 204; 409 `HAS_PAID_ENTRIES` once anyone has paid (money records stay).
- `GET competitions/:id/entries?categoryId&status&q&page` (q = name, phone or bib) and `GET competitions/:id/entries.csv`.
- `POST competitions/:id/check-in` `{ entryId | bibNo, checkedIn? }` → `{ alreadyCheckedIn, entry }`; paid entries only (409 `ENTRY_NOT_PAID`).
  The entrant's QR is `PVS-CMP:<entryId>`.
- `POST competitions/:id/heats` `{ categoryId, onlyCheckedIn? (default true), firstHeat? }` → `{ heats, entries }` — evenly sized heats (7 swimmers,
  6 lanes → 4 + 3), middle lanes first, repeatable shuffle.
- `PATCH competition-entries/:entryId/result` `{ resultStatus FINISHED|DNF|DNS|DQ, time? "m:ss.hh", score?, rank? (RANK type), note?, heat?, lane? }`;
  TIME / SCORE places are recomputed for the whole category (ties share a place). `DELETE …/result` clears it.
- `POST competition-entries/:entryId/cancel` `{ reason, refund? (default all), refundReference? }` — paid → CANCELLED; negative `COMPETITION_REFUND`
  settlement (platform fee returned pro rata), credit note when the entry had GST.

Public (no login):
- `GET /public/events/:eventId/competitions`, `GET /public/competitions/:id` — published competitions of public festivals: categories with fee,
  `spotsLeft`, `full`, `entrants`, `closedReason`, `gstOnFees`; once results are published, per-category results with names shortened
  (“Riya S.”).
- `POST /public/competitions/entries` `{ categoryId, participantName, dateOfBirth, gender MALE|FEMALE|OTHER, phone, email?, city?, guardianName?,
  guardianPhone?, guardianConsent?, emergencyName, emergencyPhone, acceptDeclaration }` → entry + `accessKey`. Age is taken on the competition
  day. Errors: `REGISTRATION_CLOSED`, `NOT_ELIGIBLE`, `GUARDIAN_REQUIRED` (under 18), `DECLARATION_REQUIRED`, `ALREADY_ENTERED`, `CATEGORY_FULL`,
  `PAYOUTS_NOT_READY`, `NO_PAYMENTS`. An unpaid entry holds the spot 15 minutes (never oversold: row lock on the category).
- `GET /public/competitions/entries/:id?k=`, `POST …/demo-pay { k, outcome }` (demo gateway), `GET …/certificate?k=` (after results are published,
  for paid entrants who checked in or have a result; WINNER for places 1–3, else PARTICIPATION).
- Paid: bib number (per competition), invoice `PREFIX-CMP-YYYY-NNNNN`, `COMPETITION_ENTRY` settlement with the platform fee
  (`PlatformSettings.competitionCommissionBps`, default 5% of the fee before GST). GST (18%, CA review) is added only when the festival
  charges GST. Entry rate limit: `COMPETITION_ENTRY_RATE_LIMIT_PER_MIN` (default 10).

## Art gallery

Artworks shown at a festival: `DISPLAY` (shown only) or `SALE` (price, `AVAILABLE` | `RESERVED` | `SOLD`). **No money moves through
Parvsetu** — buyers send an enquiry, the mandal follows up and marks the piece sold. Images count toward the 300 MB image quota
(`usage.breakdown.artworkBytes`).

- `GET /events/:eventId/artworks` (GALLERY_VIEW) → artworks with `enquiries` / `newEnquiries` counts.
- `POST` / `PATCH /events/:eventId/artworks[/:id]` (GALLERY_MANAGE) `{ title, artistName, artistBio?, artistInstagram? (@handle or profile link),
  medium?, widthCm?, heightCm?, depthCm?, year?, description?, mode DISPLAY|SALE, price? (required for SALE), saleStatus?, isFeatured?, isPublished?,
  sortOrder? }`. A DISPLAY piece never keeps a price or a sale status; `soldAt` is set when it becomes SOLD and cleared otherwise.
- `DELETE /events/:eventId/artworks/:id` → 204 (image and enquiries deleted).
- `PUT /events/:eventId/artworks/:id/image` (multipart `file` ≤ 2 MB + optional `thumb` ≤ 300 KB), `DELETE …/image`;
  `GET …/image?size=thumb|full` (GALLERY_VIEW, works for hidden pieces).
- `GET /events/:eventId/artwork-enquiries?status=NEW|CONTACTED|CLOSED` and `PATCH …/artwork-enquiries/:id { status, note? }` (GALLERY_MANAGE —
  enquiries hold names and phone numbers).
- Public: `GET /public/events/:eventId/artworks` (published pieces of public festivals), `GET /public/artworks/:id/image?size=`,
  `POST /public/artworks/:id/enquiries { name, phone, email?, message?, website (honeypot, leave empty) }` → `{ ok }` (`duplicate: true` when
  the same phone already has an open enquiry on that piece). 400 `NOT_FOR_SALE` / `ARTWORK_SOLD`. Rate limit
  `ART_ENQUIRY_RATE_LIMIT_PER_MIN` (default 5).

## Online sales window (selling before the festival)

Passes can be bought for any festival day as soon as the festival is LIVE (approval + fee) and public booking is on — the festival
does not have to have started. Optionally the mandal sets `bookingOpensAt` / `bookingClosesAt` (ISO date-times on `POST` / `PATCH
/events/:eventId`; null clears; closing must be after opening, also a DB check):

- Outside the window `POST /public/booking/orders` → 409 `SALES_NOT_OPEN` (with `opensAt`) or `SALES_CLOSED`. Desk issuing is never limited.
- `GET /public/events/:id`, `GET /public/booking/events[/:id]` carry `bookingOpensAt`, `bookingClosesAt`, `salesState` (`NOT_YET` | `OPEN` |
  `CLOSED`). The festival / booking pages and explore cards re-check the window in the browser every 30 s, so a cached page switches
  from “Passes on sale from …” to the Book button at the opening time.

## Super-admin alerts

Every ~2 minutes (`ALERT_INTERVAL_MS`) the API checks every review queue for items that arrived since the last check
(`PlatformSettings.alertsCheckedAt`) and, if there are any, sends ONE email to every active super admin plus
`PlatformSettings.alertEmails`, and a web push to super admins' phones (tag `platform-alerts`, opens `/platform#<tab>`).
Queues: mandal registrations in review, festivals submitted, payout/KYC and 80G details to verify, new partners and partner campaigns,
blogger sign-ups and promotion requests, unresolved review reports. The round's window is claimed with a conditional update, so
nothing is announced twice; the very first round only sets the marker (no flood of old items after a deploy). `PLATFORM_ALERTS=off` disables it.

- `GET /platform/pending` (super admin) → `{ registrations, reviews, reported, payouts, tax, partners, bloggers, total }` — tab badges and
  the "Waiting for you" strip.
- `GET` / `PUT /platform/alert-settings` `{ alertEmails }` — extra comma-separated addresses (e.g. a team inbox).

### Super admin directory (home screen)

The super admin home (`/dashboard`) is a searchable directory instead of one long list, so it stays usable at thousands of rows.
A festival's place is its venue's state/city, falling back to its mandal's.

- `GET /platform/directory/overview` → `{ totals: { mandals, festivals, liveNow, upcoming, drafts, waitingReview }, states: [{ state, mandals, festivals }] }`
  (states that have data, busiest first). "Today" is the IST calendar date.
- `GET /platform/directory/cities?state` → `[{ city, count }]` — cities with mandals or festivals, busiest first.
- `GET /platform/directory/events?q&state&city&festivalType&status&approvalStatus&when=live|upcoming|past&organizationId&sort=recent|soonest|name&page&pageSize`
  → paged `{ id, name, slug, festivalType, status, approvalStatus, startDate, endDate, city, state, organization: { id, name, city, state } }`.
- `GET /organizations` also takes `city` (case-insensitive) next to `state`.
- `GET /auth/me` events carry `assignmentRole: { id, key, name } | null` — the festival-level role from a volunteer assignment (used by `/guide`).

## One-time codes (email)

The OTP email puts the code in the subject and the hidden preview line, shows it large (long-press to copy) and has a
"Verify automatically" / "Set a new password" button linking to `/verify-email?email=…#code=…` or `/forgot-password?identifier=…#code=…`.
The code travels in the URL fragment, which browsers never send to a server; the page reads it, removes it from the address bar and
fills the boxes (verification then submits by itself). The code boxes accept paste of a whole code, offer "Paste code" (clipboard)
and submit as soon as the 6th digit is entered.

## Email delivery

`MailService.send()` queues the email and returns at once; delivery runs in the background (15 s HTTP timeout, 10/10/20 s SMTP
timeouts) and failures are only logged. Transport, first match: `MAIL_TRANSPORT=memory` (tests) → `MAIL_RELAY_URL` (frontend relay,
below) → `BREVO_API_KEY` (Brevo HTTPS API)
→ `RESEND_API_KEY` (Resend HTTPS API) → `SMTP_HOST` → log only. Use an HTTPS API on hosts that block outgoing SMTP ports (Render's free
plan blocks 25/465/587 — SMTP then hangs until the timeout and nothing is delivered). `MAIL_FROM` ("Name <email>") must be a sender
the provider has verified.

**Gmail via the Vercel relay (production setup, free).** Vercel allows outgoing SMTP, Render's free plan doesn't, so the frontend
exposes `POST /api/mail` (`frontend/src/app/api/mail/route.ts`): `Authorization: Bearer <MAIL_RELAY_SECRET>`, body
`{ to, subject, text, html }`, sent from the relay's own `MAIL_FROM`. Set on **Vercel**: `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`,
`SMTP_USER`, `SMTP_PASS` (Gmail app password), `MAIL_FROM`, `MAIL_RELAY_SECRET`. On **Render**:
`MAIL_RELAY_URL=https://<frontend domain>/api/mail` and the same `MAIL_RELAY_SECRET`. Gmail allows ~500 recipients/day.

## Pass refunds (organiser cancels a paid online booking)

- `POST /events/:eventId/pass-orders/:orderId/cancel` — DONATION_UPDATE@event `{ reason (5–500), refund?: "250",
  refundReference? }` → the admin row. Only a `PAID` order (409 `ORDER_NOT_PAID` otherwise, also on a second cancel).
  - Unused passes → CANCELLED; used ones stay USED.
  - Default refund (no `refund`): everything when no pass was used, else the unused share pro rata by people.
    More than was paid → 400 `REFUND_TOO_HIGH`.
  - One negative settlement row (`sourceType PASS_REFUND`, `sourceId refund:<orderId>`): the platform returns its
    commission pro rata, the rest comes off the mandal's next payout.
  - A refund on a GST invoice gets a credit note `<PREFIX>-PCN-<year>-<seq>` (event counter `passCreditNoteSeq`).
  - The blogger commission for the booking is reversed; the buyer's phone gets a push.
  - With no `refundReference`, the refund goes back through the order's gateway when it can (demo: always) and the
    reference is filled in; otherwise it stays "to send".
- `POST /events/:eventId/pass-orders/:orderId/refund-sent` — DONATION_UPDATE@event `{ refundReference (3–200) }`: the
  refund was paid outside Parvsetu. 409 `NO_REFUND_DUE` when nothing is waiting.
- Rows (admin list and the buyer's `GET /public/booking/orders/:id`) carry `refund: null | { cancelledAt, reason, amount,
  state: NONE|TO_SEND|SENT, reference, refundedAt, creditNoteNo }`; order `status` gains `CANCELLED`.
- Cancelling a ticketed programme (`PATCH …/programme/items/:id { status: CANCELLED }`) cancels every paid booking for
  it with a **full** refund, closes unpaid checkouts and cancels desk tickets. Saving it as cancelled again finishes a
  run that was cut short.
- Finance, GST register and the yearly P&L count pass sales net of refunds and list pass credit notes.

## Programme tickets at the desk

- `GET /events/:eventId/desk-tickets?date=YYYY-MM-DD` — TOKEN_CREATE@event → `[{ id, title, startTime, endTime, stage,
  isPublished, price, basePrice, ruleLabel, validFrom, validUntil, cancelled, ended, remaining }]` — the ticketed
  programmes on that date, `price` per person with peak rules applied (what the desk collects), `remaining` null = no
  limit. 400 for a date outside the festival.
- `POST /events/:eventId/tokens` and `…/tokens/bulk` take `{ programmeItemId }` as a validity form (instead of a slot,
  dates or a duration): valid from the programme's start to its end. Capacity is shared with online sales (409 when
  full); a cancelled programme is refused.

## Set-up checklist ("Get your mandal ready")

- `GET /organizations/:orgId/setup-checklist` — SETTINGS_UPDATE@org → `{ steps: [{ key, title, hint, done, optional,
  status?, link: { kind: 'org', tab } | { kind: 'event', eventId, tab } }], done, total, complete, dismissed, canDismiss }`.
  Steps (in go-live order): profile, payout, festival, slots, review, active, team; optional: booking, sponsors. Every
  step is computed from the data on each read. `complete` = every required step done.
- `PUT /organizations/:orgId/setup-checklist/dismissed` — SETTINGS_UPDATE@org `{ dismissed: boolean }` → the checklist.
  Per member (`OrganizationMember.setupChecklistDismissedAt`); 400 for a non-member (e.g. a super admin helping out).
