# Technical Design Document — Pantry, Fridge & Emergency Supplies App

| Field | Value |
| :--- | :--- |
| **Document Version** | 1.3 (Household Build Specification) |
| **Status** | Ready to build |
| **Date** | December 18, 2026 |
| **Audience for v1** | One household (private use, not a public release) |
| **Target Platforms** | **v1: Android only.** Built with React Native + Expo (TypeScript) so iPhone can be added later from the same codebase (see Section 12, Backlog) |
| **Backend** | Supabase (Postgres + Auth + Realtime + Storage + Edge Functions) on personal accounts |
| **Sync Model** | Offline-first local SQLite with an event-based sync to Supabase |
| **Builders** | Two people, each using their own Claude Code account (see Section 10) |

### What changed from v1.1

v1.3 makes v1 **Android only** and moves iPhone support to the backlog (Section 12). Everything else below is unchanged from v1.2.

| Area | v1.1 | v1.3 |
| :--- | :--- | :--- |
| Audience | Public multi-household product | One household; public-product hardening deferred |
| Clients | Two native apps (Swift + Kotlin) | One Expo / React Native codebase, shipped to Android only in v1; iPhone in backlog |
| Sign-in | Apple and Google | Google only in v1; Sign in with Apple moves to the iPhone backlog item |
| Backend | Custom Go or NestJS service | Supabase on personal accounts |
| Quantity sync | Deltas mixed with an undefined "set" | Defined ordering rule for photo sets vs. deltas (Section 2.3) |
| Clocks | Server-assigned `updated_at` | Hybrid Logical Clocks (HLC) stamped on the device |
| Grocery list sync | No conflict rules | Full conflict and merge rules (Section 2.4) |
| Units | `pct_remaining` mixed with counts | Quantities always in packages; fill level is a fraction of a package |
| Which lot is used | Undefined | Earliest date first (FIFO), split across lots automatically |
| Vision "not seen" | Treated as consumed | Treated as unconfirmed unless the spot is visibly empty |
| Dates | One `expiry_date` | `date_value` + `date_type` (best-before vs. hard expiry) |
| Rotation vs. readiness | Rotation lowered readiness and triggered drift alerts | Rotation is a swap; readiness holds until the replacement is checked in |
| Drip pacing | "Per trip" (undefined) | Rolling cap: N emergency items stay on the list until bought |
| Non-food essentials | Tracked twice (checklist and inventory) | Consumables tracked in inventory; checklist reads from it |
| Presets | Federal, BC, North Shore hardcoded | BC + federal in v1; region registry ready for location-based presets |
| Notifications | Server push engine | Computed on device as local notifications; state synced to avoid duplicates |
| MCP / API | OAuth 2.1, public scopes | Personal access tokens, rate limits, source tags and undo |

---

## 1. Product Summary & Principles

The app is the household's **daily grocery app**, with the long-term purpose of **building and maintaining an emergency supply without waste or expired stockpiles**. It combines a shared grocery list, pantry and fridge tracking, expiry prevention and an emergency-readiness engine that feeds needed supplies into regular shopping.

### Principles
* **Preparedness on autopilot.** The household picks a build pace at onboarding. Emergency items flow onto the normal grocery list at that pace.
* **Use what we have first.** Every workflow prefers using stock before it expires and rotating long-term stock into daily use before buying duplicates.
* **Low-effort capture.** Photo capture with before/after diffing is the primary way to update stock. Barcode scanning and receipt reading are fast fallbacks. Manual entry always works.
* **Offline is normal.** The full inventory, grocery list, emergency checklist and preparedness guides work with no network, indefinitely. This matters in store dead zones and during outages.
* **Open to assistants.** Inventory is queryable by AI assistants and recipe tools through a small MCP server and REST API.

### 1.1 v1 Scope
1. Shared grocery list with store/aisle grouping, recurring staples, emergency item injection, duplicate-purchase warnings, and one-tap check-in to inventory.
2. Inventory by zone and tier, with FIFO rotation and expiry prevention.
3. Onboarding build-pace selector (`ONE_BIG_BUY`, `OVER_TIME`, `DRIP`) and a non-food essentials checklist.
4. AI photo capture with before/after visual diffing and a review step.
5. Barcode scanning and receipt reading.
6. Emergency readiness engine with BC and federal presets, and a region registry ready for location-based presets.
7. MCP server and REST API for recipe queries and adding to the grocery list.
8. Printable / PDF emergency kit list for use when phones are dead or networks are down.

### 1.2 Not in v1
* **iPhone / iOS.** Anyone in the household on an iPhone waits for the backlog item in Section 12.
* Public App Store / Play Store release, billing, multi-household support, penetration testing.
* Automated grocery checkout (export and share only).
* Smart-fridge cameras, weight sensors or other hardware.
* Nutrition and calorie logging (calories are used only to estimate emergency food days).
* Automatic preset selection from device location (designed for in Section 3.4.1, built in v2).

---

## 2. System Architecture

### 2.1 Components

| Layer | Technology | Responsibility |
| :--- | :--- | :--- |
| **Mobile app** | Expo (React Native, TypeScript), Expo Router, `expo-sqlite` with Drizzle ORM, `expo-camera` (barcode), `expo-image-manipulator`, `expo-notifications`, `expo-print` | All UI, local database, outbox, camera, barcode, image preprocessing, local notifications, PDF kit list |
| **Shared domain logic** | `packages/core` (pure TypeScript, no React, no I/O) | Event merge and quantity calculation, FIFO lot selection, readiness math, pacing, duplicate detection, usage-rate (EWMA) estimates. Fully unit tested. Used by the app and by Edge Functions. |
| **Contracts** | `packages/contracts` (Zod schemas) | Single definition of events, API payloads, vision JSON output, and MCP tool schemas |
| **Auth** | Supabase Auth: Sign in with Google (Sign in with Apple added with iPhone support) | Sessions stored in secure storage (`expo-secure-store`) |
| **Database** | Supabase Postgres 16 with Row-Level Security | Household-scoped tables, event ledger, sync cursor (`server_seq`) |
| **Sync API** | Postgres functions called by RPC: `sync_push`, `sync_pull` | Idempotent batched writes keyed by `client_op_id`; incremental pulls by cursor |
| **Realtime** | Supabase Realtime (broadcast on a household channel) | "Something changed" nudge that triggers an immediate `sync_pull` on other devices |
| **Photo storage** | Supabase Storage, private bucket, signed upload URLs | Preprocessed zone snapshots and item crops; retention rules |
| **Vision pipeline** | Edge Function `analyze-snapshot` + model adapter | Detection, label/date reading, before/after diff, strict JSON output |
| **Product lookup** | Edge Function `lookup-barcode` with a cache table | Open Food Facts first, then household history; fills names, categories, package size, calories |
| **MCP / REST** | Edge Function `mcp` + REST routes | Read inventory and readiness; append to grocery list |

### 2.2 Offline-First Model
* The app always reads from and writes to local SQLite. Writes apply immediately and append a row to a local `pending_ops` outbox.
* A sync loop runs on app open, on app resume, after any local write (debounced 2 s), on a Realtime nudge, and every 15 minutes in the foreground.
* `sync_push` sends the outbox in batches. The server is idempotent on `client_op_id`, so a retry never double-applies.
* `sync_pull?since_seq=` returns every row changed since the cursor, including tombstones. Each synced table carries a `server_seq BIGINT` assigned from a single sequence on every server write.
* Every event and editable field is stamped on the device with a **Hybrid Logical Clock (HLC)** timestamp: `(wall_ms, counter, device_id)`. HLC ordering is used for all conflict decisions. Server time is never used to decide who wins.
* Deletes are soft (`deleted_at`) and tombstones are kept 90 days.

### 2.3 Quantity Rules (the core of sync correctness)

Quantities are never overwritten directly. Each lot's quantity is derived from its events.

**Event types**

| Event | Meaning | Fields |
| :--- | :--- | :--- |
| `ADD` | New stock in (purchase, gift) | `delta_qty > 0` |
| `CONSUME` | Used up | `delta_qty < 0` |
| `ADJUST` | Manual correction up or down | `delta_qty` (±) |
| `SET` | Absolute count observed (photo review, stock-take) | `set_qty` |
| `TRANSFER` | Move between zones | `from_lot_id`, `to_lot_id`, `qty` (one event, applied atomically to both lots) |
| `EXPIRE` | Thrown out as wasted | `delta_qty < 0` |

**Derivation rule (deterministic on every device and on the server):**
1. Sort a lot's events by `occurred_at` HLC.
2. Find the latest `SET` event.
3. Quantity = that `SET` value + the sum of all deltas whose `occurred_at` is **after** the `SET`. With no `SET`, quantity = sum of all deltas.
4. Clamp at 0 and record a `clamped` flag for review if the raw value goes negative.

Why this works: if one person eats a yogurt at 9:00 while offline and the other photographs the fridge at 10:00, the photo already reflects the missing yogurt. When the 9:00 event syncs later, it sorts before the 10:00 `SET` and is absorbed instead of double-counted. A yogurt eaten at 10:30 sorts after the `SET` and is still subtracted.

`TRANSFER` is applied as a negative to `from_lot` and a positive to `to_lot` using the same `occurred_at`, so both lots stay consistent under the rule above.

### 2.4 Conflict Rules for Everything Else

| Data | Rule |
| :--- | :--- |
| Metadata fields (name, zone, notes, dates, par level) | Last-write-wins **per field** by HLC |
| Grocery item `is_checked` | Last-write-wins by HLC; checking an item records `checked_by` and `checked_at` |
| Grocery item `target_qty` | Last-write-wins by HLC |
| Two people add the same item offline | On sync, unchecked items with the same `catalog_item_id` (or the same normalized name when there is no catalog item) on the same list are merged: keep the earliest row, set `target_qty` to the larger value, keep every reason badge, and tombstone the other row with `merged_into_id` |
| Item deleted on one device, edited on another | Delete wins if its HLC is later; otherwise the edit revives the row |
| Checklist items | Same as metadata: per-field last-write-wins |

### 2.5 Which Lot Gets Used (FIFO)
When a quantity change names a catalog item but not a specific lot (barcode "used one", photo diff, MCP, quick consume), the change is split across that item's lots in the same zone, **earliest `date_value` first**, then oldest `created_at`. A user can always pick a specific lot instead. The same rule decides which lot a rotation moves out of long-term storage.

---

## 3. Feature Specifications

### 3.0 Daily Loop: Plan → Shop → Stock → Use → Rotate

**Home screen** opens to:
1. **Grocery list** — everyday items plus emergency items, each emergency item badged by reason.
2. **Use first** — items nearing their date in daily zones.
3. **Readiness banner** — e.g. `Ready for 6 of 14 days · Water is the bottleneck` plus the emergency items currently on the list.

**Grocery list**
* Grouped by store type (`GROCERY`, `PHARMACY`, `HARDWARE`, `OTHER`) and then by aisle. Each household stores its own aisle order per store (`store_aisles` table).
* Shared check-off with Realtime updates; quick-add autocomplete from `catalog_items`; recurring staples (`staples` table) that re-add on a set interval or when stock drops below par.
* Reason badges: `LOW_STOCK`, `STAPLE`, `EXPIRY_REPLACEMENT`, `EMERGENCY_BUILD`, `EMERGENCY_GAP`, `RECIPE`, `MANUAL`, `API`. Emergency items can be snoozed (removed for 7, 14 or 30 days) or swapped for an alternative.
* **Check-in:** checking off an item offers one tap to add it to inventory in its default zone, with a date from the shelf-life heuristic. Check-in of an emergency item also updates the checklist (Section 3.4.3) because the checklist reads from inventory.

**Duplicate-purchase warning.** Whenever an item is added (manually, by barcode, by recipe or by MCP), the app checks every zone for usable stock. If found, a non-blocking banner offers to move it to daily use instead, for example: "2 cans in Long-Term Pantry, best before in 45 days. Move one to the daily pantry instead?"

**Waste tracker.** Calculated from events: items used before their date, items rotated from storage, items wasted (`EXPIRE`), and a simple waste rate shown monthly.

### 3.1 AI Photo Capture & Before/After Diffing

Physical storage is grouped into **zones** ("Fridge top shelf", "Basement rack A", "Emergency bin 1"). Each zone has a tier: `DAILY_FRIDGE`, `FREEZER`, `DAILY_PANTRY`, `LONG_TERM`, `EMERGENCY_KIT`.

#### 3.1.1 Capture
* Optional ghost overlay of the previous photo of the same zone to keep framing consistent.
* On-device preprocessing: strip EXIF (including GPS), fix orientation, resize longest edge to 1568 px, compress to JPEG ~300 KB, compute a perceptual hash to warn about accidental duplicates.
* Upload to Storage with a signed URL. The app creates a local `photo_snapshots` row with `status = PROCESSING` and works normally while analysis runs.
* Offline capture is allowed. Photos queue in the outbox and upload when the network returns.

#### 3.1.2 Analysis Pipeline
1. The client calls `analyze-snapshot`. The function returns `202` immediately and keeps working in the background (`EdgeRuntime.waitUntil`). Status changes reach the app through Realtime.
2. The function sends the model: snapshot `T`, the previous snapshot `T-1` for the zone (if any), and a JSON summary of the zone's current stock (catalog item IDs, names, package units, current quantities).
3. The model must return JSON that validates against the `packages/contracts` schema. One retry with the validation error attached; after that the snapshot is marked `FAILED` with a "Review manually" option.

**Output per detected item**

| Field | Type | Notes |
| :--- | :--- | :--- |
| `catalog_item_id` | UUID or null | Null for a new item |
| `canonical_name`, `brand` | string, string or null | |
| `category` | enum | `produce`, `dairy`, `protein`, `canned`, `dry_goods`, `beverage`, `hygiene`, `medical`, `tools`, `water`, `other` |
| `estimated_packages` | number | Count of packages, decimals allowed for open items (0.5 = half a jar) |
| `fill_level` | enum | `full` 1.0, `mostly_full` 0.75, `half` 0.5, `low` 0.2, `empty` 0. Applies to the one open package. |
| `visible_date` | ISO date or null | Only when printed and legible |
| `visible_date_type` | enum or null | `BEST_BEFORE`, `EXPIRY`, `PACKED_ON` |
| `bounding_box` | `[ymin, xmin, ymax, xmax]` 0–1000 | |
| `confidence` | 0.0–1.0 | |
| `diff_action` | enum | `UNCHANGED`, `DECREASED`, `INCREASED`, `ADDED`, `CONSUMED`, `NOT_VISIBLE` |
| `prior_spot_visibility` | enum | `VISIBLE_EMPTY`, `OCCLUDED`, `OUT_OF_FRAME`, `NOT_APPLICABLE` |
| `delta_packages` | number | |

**"Not seen" is not "eaten."** The model may only return `CONSUMED` when `prior_spot_visibility = VISIBLE_EMPTY`. An item that was in `T-1` but is hidden or out of frame in `T` must be `NOT_VISIBLE`. `NOT_VISIBLE` items are listed in the review sheet under "Couldn't see these" and never change stock unless the user taps them.

#### 3.1.3 Review Sheet
* Nothing changes stock without review.
* `confidence ≥ 0.85`: pre-checked. `0.55–0.85`: unchecked, shown with a crop for one-tap confirm. `< 0.55`: collapsed under "Possible items". `NOT_VISIBLE`: separate section, unchecked.
* "Accept all high-confidence" button.
* Applying writes one `SET` event per touched catalog item (split across lots by FIFO) with `source = PHOTO_DIFF` and `snapshot_id`. New items create a `catalog_items` row and a lot.

#### 3.1.4 Usage Rate & Restock Suggestions
* Daily usage rate per catalog item: exponentially weighted moving average over `CONSUME` events, and over decreases implied by successive `SET` events, from the last 30–90 days. Outliers are clamped. Transfers out of emergency/long-term zones are ignored.
* `days_of_supply = usable_qty / max(daily_usage_rate, floor)`
* `suggested_restock = max(0, par_level + buffer_days × daily_usage_rate − current_qty)`
* "Add suggested items to list" on Home and on each zone.

#### 3.1.5 Model & Cost Controls
* A single `VisionModel` adapter interface in the Edge Function so the model can be swapped. Start with a fast multimodal model for routine diffs; retry on a stronger model only when label/date reading confidence is below 0.60.
* Use providers' zero-retention / no-training API terms.
* Household budget guard: a configurable monthly cap (default USD $15) and a daily cap of 30 scans. When either is hit, photo analysis pauses and the app falls back to manual review of the photo.
* Every call logs model, tokens, cost estimate and latency to `vision_runs`.

### 3.2 Barcode Scanning & Receipt Reading
* **Barcode:** `expo-camera` barcode scanning (UPC-A, UPC-E, EAN-13, EAN-8). Lookup order: local catalog → server cache → Open Food Facts via `lookup-barcode`. Fills name, brand, category, package size and unit, and calories per package when available. Date defaults come from a category shelf-life table (e.g. milk +7 days, canned beans +24 months), adjustable with one scroll wheel.
* **Receipts:** the photo is cropped on device to the item lines, then sent to `parse-receipt`, which returns normalized candidates (e.g. `ORG BNS BLK 15OZ` → Organic Black Beans, 425 g, 1 can). The function discards anything that looks like card or payment data before saving. Candidates appear in a batch screen for zone assignment. Items already on the grocery list are matched and checked off.

### 3.3 Dates, Expiry, FIFO Rotation & Notifications

#### 3.3.1 Dates
Every lot has `date_value` and `date_type`:
* `BEST_BEFORE` — quality date (most Canadian food labels). Passing it shows "Past best-before, check before use"; it is **not** counted as waste unless the user marks it `EXPIRE`.
* `EXPIRY` — hard date (medications, infant formula, some supplements). Passing it moves the lot to "Replace" and removes it from readiness.
* `PACKED_ON` — converted to an estimated best-before using the category table.
* `NONE` — durables and items without dates.

#### 3.3.2 Rotation Is a Swap
FIFO rotation keeps emergency stock fresh without dropping readiness:
1. When a `LONG_TERM` or `EMERGENCY_KIT` lot reaches its rotation window (60–90 days before the date for canned and dry goods; 30 days for water, batteries and medications), the app adds a replacement to the grocery list with reason `EXPIRY_REPLACEMENT`.
2. The old lot **keeps counting toward readiness** until either the replacement is checked in or the old lot's date passes.
3. When the replacement is checked in, the app offers "Move the old one to the daily pantry" (a `TRANSFER`).
4. Readiness drift alerts ignore lots that are mid-swap.

#### 3.3.3 Notification Rules

| Type | Trigger | Default lead time | Action |
| :--- | :--- | :--- | :--- |
| Use first | Daily-zone lot nearing its date | 2–3 days fresh/dairy; 7–14 days packaged | "Find a recipe" / "Mark used" |
| Rotate | Long-term or kit lot in its rotation window | See 3.3.2 | "Add replacement to list" |
| Use existing first | Grocery list opened while similar items are near their date at home | On list open | "Use what we have" |
| Low stock | `qty ≤ par_level` or `days_of_supply ≤ lead_time_days` | Daily digest | "Add to list" |
| Wasted follow-up | Lot marked `EXPIRE` | Immediately, single tap | "Lower the par level" |
| Readiness drift | Water or food days drop more than 10% below target (excluding mid-swap lots) | Immediately + monthly summary | "Review gaps" |

**How notifications are delivered (household version):**
* Rules are evaluated **on each device** from local data, so they work offline. They are scheduled as local notifications through `expo-notifications`.
* Default is one morning digest at a configurable time, plus immediate alerts only for readiness drift.
* A synced `notification_states` table records `(household_id, rule_key, lot_id)` with `status` (`OPEN`, `ACTED`, `SNOOZED`), `acted_by` and `snoozed_until`. When one person acts on a notification, the other device sees the state on its next sync and cancels its local notification.
* Per-person quiet hours and snooze (3 days, 1 week, 1 month).

### 3.4 Emergency Preparedness Engine

#### 3.4.0 Onboarding & Build Pace
Onboarding order: household members (adults, children, infants), pets with weights, special medical or dietary needs, region (Section 3.4.1), target days, then build pace.

| Pace | Behaviour |
| :--- | :--- |
| `ONE_BIG_BUY` | Generates the full prioritized gap list at once, grouped by store type, as a separate list named "Emergency kit build" that can be shopped in one trip. |
| `OVER_TIME` | Splits the gap into weekly or bi-weekly bundles by theme (e.g. Water → Shelf-stable protein → Power, light & first aid), paced by `target_completion_date` or `budget_per_bundle_cents`. Each bundle is added to the main list on its scheduled date. |
| `DRIP` | **Rolling cap.** The main grocery list always holds up to `drip_items_on_list` (default 2) unchecked `EMERGENCY_BUILD` items. They stay until bought (or snoozed). When one is checked in, the next highest-priority gap item is added. No "trip" concept is needed. |

Priority order for gaps: water → manual can opener → high-calorie shelf-stable food → light and power (flashlight, batteries, radio) → first aid and medications → sanitation → documents and cash → everything else. Ties break on lowest cost first.

Pace can be changed, paused or resumed from Settings or the Emergency tab. Pausing removes nothing already on the list; it only stops new injections.

#### 3.4.1 Presets & Region Registry

**v1 presets** (bundled as versioned JSON, cached offline):

| Code | Source | Key values |
| :--- | :--- | :--- |
| `CA_FED` | [Get Prepared Canada — emergency kit checklist](https://www.canada.ca/en/services/policing/emergencies/preparedness/get-prepared/emergency-kits/get-kit.html) | At least 3 days (72 hours); 4 L of water per person per day for drinking, cooking and hygiene |
| `CA_BC` | [PreparedBC — emergency kit and grab-and-go bag](https://www2.gov.bc.ca/gov/content/safety/emergency-management/preparedbc/build-an-emergency-kit-and-grab-and-go-bag) | 3-day to 1-week food supply; 4 L of water per person per day; pets about 30 mL of water per kg of body weight per day; home kit plus grab-and-go bag |

Figures were checked against the official pages on December 18, 2026. Each preset JSON stores its `source_url`, `checked_on` date and `version`.

**Region registry (built in v1, used automatically in v2):**
* `regions` table: `code` (e.g. `CA`, `CA-BC`, `CA-BC-NSH`), `parent_code`, `name`, optional `boundary` (GeoJSON, v2).
* `preset_packs` table: `code`, `region_code`, `version`, `source_url`, `checked_on`, `payload JSONB` (water rule, food days range, pet rule, checklist items, kit types).
* **Resolution rule:** walk from the household's region up to the country. Numeric targets (days, water per person) come from the **most specific** pack that defines them. Checklist items are the **union** of all packs on the path, de-duplicated by `preset_item_key`.
* **v1:** the household picks its region from a list during onboarding (default `CA-BC`).
* **v2:** suggest the region from coarse device location (reverse-geocoded on device, never stored as coordinates), with the user confirming. Municipal packs (e.g. North Shore Emergency Management's up-to-two-weeks guidance) are added as data, with no code change.

**Target days** selector: 3, 7, 14, 21, 30 or custom. The preset sets the default (BC: 7).

#### 3.4.2 Readiness Calculation

**Water (litres needed):**
```text
water_needed_L = (people × 4.0 × target_days × heat_multiplier)
               + Σ(pet_weight_kg × 0.03 × target_days)
```
`heat_multiplier` defaults to 1.0; a "hot weather" toggle sets 2.0. Infants count as people.

**Water days available** = usable water litres in `EMERGENCY_KIT` and `LONG_TERM` ÷ daily need.

**Food days available** = Σ(usable packages × kcal per package) in `EMERGENCY_KIT` and `LONG_TERM` shelf-stable lots ÷ household daily kcal target. Optional toggle to include shelf-stable `DAILY_PANTRY` items (off by default). When calories are missing, a category default is used and the item is flagged "estimated".

**Usable** means: not past an `EXPIRY` date, and not past a `BEST_BEFORE` date by more than the category's grace period.

**Headline number:** `days_ready = min(water_days, food_days)`, shown against `target_days`.

**Essentials score:** required checklist items satisfied ÷ required checklist items, shown as a percentage.

**Bottleneck line:** the lowest category, e.g. `Food 14 days · Water 6 days · First aid missing`.

**Gap list:** every shortfall becomes a candidate for the pacing engine (Section 3.4.0) or for the one-tap "Add all missing to list".

#### 3.4.3 Non-Food Essentials (one source of truth)
Kits: `HOME`, `GRAB_AND_GO`, `VEHICLE`, `WORKPLACE`.

Categories: power and light, health and sanitation, tools and safety, documents and cash, pet.

* **Consumables** (batteries, medications, bottled water, candles, fuel) are **inventory items** in `EMERGENCY_KIT` zones. Their checklist row links to a `catalog_item_id` and reads its current quantity and date from inventory. There is no separate count to keep in sync.
* **Durables** (whistle, can opener, flashlight, radio, first-aid kit case) are checklist-only with a `next_review_date` for a yearly check.
* **Documents** are a yes/no confirmation only (e.g. "Copies of ID in the waterproof folder: Yes"). No scans or document numbers are ever uploaded.
* Every unmet item has "Add to list", tagged with its store type.

#### 3.4.4 Offline & Outage Kit
* "Print or save kit list" generates a PDF (via `expo-print`) of every kit, item, location and date, plus the household emergency plan and contacts. The app reminds the household to print a fresh copy after any change to the kit, at most monthly.
* All preset guides are bundled with the app and readable offline.

### 3.5 MCP Server & REST API
* Each person can create a **personal access token** in Settings with chosen scopes: `inventory:read`, `grocery:write`, `emergency:read`. Tokens are stored hashed and can be revoked.
* **MCP tools**
  * `inventory.search(query, zones?, include_expiring_days?)` — available items, quantities, units and nearest dates.
  * `inventory.get_expiring(days_ahead, tiers?)` — items to use or rotate.
  * `grocery.list_items(list_id?)` — current list.
  * `grocery.add_items(items[], source_note)` — appends items. De-duplicates against unchecked items, warns when stock exists at home, and tags every row `reason = API` with the token label and `source_note`.
  * `emergency.get_readiness()` — days by category, expiring kit items, unmet checklist items.
* **Safety:** max 60 writes per hour per token; max 25 items per call; all items added by one call share a `batch_id` and can be undone together from the list screen ("Added by Claude · Undo").
* **Exports:** plain text / Markdown share sheet and CSV.

---

## 4. Data Model (Supabase Postgres)

Every household table has `household_id UUID NOT NULL`, RLS enabled, and a policy limiting access to members of that household. Every synced table also has `server_seq BIGINT` (from one global sequence, updated on every write), `hlc TEXT` for last edit, and `deleted_at TIMESTAMPTZ`.

| Table | Purpose | Key columns |
| :--- | :--- | :--- |
| `households` | Tenancy boundary | `id`, `name`, `region_code`, `timezone` |
| `profiles` | Person linked to Supabase Auth user | `id` (= `auth.users.id`), `display_name`, `notification_prefs JSONB`, `quiet_hours` |
| `household_members` | Membership | `(household_id, user_id)`, `role` (`OWNER`, `EDITOR`, `VIEWER`) |
| `household_invites` | Invite by link or code | `id`, `household_id`, `code_hash`, `role`, `expires_at`, `accepted_by` |
| `storage_zones` | Physical locations | `id`, `name`, `tier`, `sort_order`, `latest_snapshot_id` |
| `catalog_items` | Household item dictionary | `id`, `name`, `brand`, `barcode`, `category`, `package_size`, `package_unit` (`count`, `g`, `ml`), `kcal_per_package`, `par_level_packages`, `default_zone_id`, `shelf_life_days_default`, `daily_usage_rate`; UNIQUE `(household_id, barcode)` where barcode not null |
| `inventory_lots` | A batch of one item in one zone | `id`, `catalog_item_id`, `zone_id`, `date_value DATE`, `date_type`, `opened_at`, `cached_qty_packages NUMERIC(10,3)` (derived, for fast reads), `swap_pending_for_list_item_id` |
| `inventory_events` | Immutable ledger | `id`, `lot_id`, `to_lot_id` (TRANSFER only), `event_type`, `delta_qty`, `set_qty`, `source` (`MANUAL`, `BARCODE`, `RECEIPT`, `PHOTO_DIFF`, `API`), `snapshot_id`, `actor_user_id`, `occurred_at_hlc`, `client_op_id UNIQUE` |
| `photo_snapshots` | Zone photos | `id`, `zone_id`, `object_key`, `phash`, `status` (`UPLOADED`, `PROCESSING`, `READY`, `FAILED`), `captured_at`, `delete_after` |
| `diff_proposals` | AI output awaiting review | `id`, `snapshot_id`, `previous_snapshot_id`, `model_output JSONB`, `status` (`PENDING`, `ACCEPTED`, `PARTIAL`, `DISMISSED`), `reviewed_by`, `reviewed_at` |
| `vision_runs` | Cost and quality log | `id`, `snapshot_id`, `model`, `input_tokens`, `output_tokens`, `cost_estimate_cents`, `latency_ms`, `validated BOOL` |
| `grocery_lists` | Lists | `id`, `name`, `kind` (`MAIN`, `EMERGENCY_BUILD`) |
| `grocery_list_items` | List rows | `id`, `list_id`, `catalog_item_id`, `name`, `normalized_name`, `target_qty`, `unit`, `reasons TEXT[]`, `store_type`, `aisle`, `is_checked`, `checked_by`, `checked_at`, `snoozed_until`, `batch_id`, `source_note`, `merged_into_id` |
| `stores` / `store_aisles` | Aisle order per store | `stores(id, name, store_type)`; `store_aisles(store_id, aisle, sort_order)` |
| `staples` | Recurring items | `id`, `catalog_item_id`, `interval_days`, `last_added_at`, `add_when_below_par BOOL` |
| `emergency_profiles` | Readiness settings | `household_id` PK, `region_code`, `target_days`, `build_pace`, `drip_items_on_list` (default 2), `target_completion_date`, `budget_per_bundle_cents`, `adults`, `children`, `infants`, `pet_weights_kg NUMERIC[]`, `heat_multiplier`, `daily_kcal_target`, `include_daily_pantry BOOL`, `paused BOOL` |
| `emergency_checklist_items` | Kit checklist | `id`, `preset_item_key`, `kit_type`, `category`, `item_type` (`CONSUMABLE`, `DURABLE`, `DOCUMENT`), `catalog_item_id` (consumables), `required_qty`, `is_confirmed` (durables, documents), `next_review_date`, `store_type`, `label` |
| `regions` | Region hierarchy | `code` PK, `parent_code`, `name`, `boundary` (v2) |
| `preset_packs` | Versioned guidance | `code`, `region_code`, `version`, `source_url`, `checked_on`, `payload JSONB` |
| `notification_states` | Cross-device notification state | `(household_id, rule_key, lot_id)`, `status`, `acted_by`, `snoozed_until` |
| `api_tokens` | MCP/REST tokens | `id`, `user_id`, `label`, `token_hash`, `scopes TEXT[]`, `last_used_at`, `revoked_at` |
| `barcode_cache` | Shared lookup cache (not household-scoped) | `barcode` PK, `payload JSONB`, `source`, `fetched_at` |

---

## 5. Server Functions & Endpoints

| Function | Type | Purpose |
| :--- | :--- | :--- |
| `sync_push(ops[])` | Postgres RPC | Apply batched events and field patches; idempotent on `client_op_id`; recompute `cached_qty_packages`; apply grocery merge rules; broadcast a Realtime nudge |
| `sync_pull(since_seq, limit)` | Postgres RPC | Return changed rows and tombstones with `server_seq > since_seq` |
| `create_snapshot_upload(zone_id)` | Edge Function | Create `photo_snapshots` row; return signed upload URL (15-minute expiry) |
| `analyze-snapshot(snapshot_id)` | Edge Function | Vision analysis and diff; returns 202; writes `diff_proposals` and `vision_runs` |
| `apply_diff(proposal_id, selections[])` | Postgres RPC | Write the selected `SET` / `ADD` events atomically |
| `parse-receipt(image)` | Edge Function | Return normalized item candidates |
| `lookup-barcode(code)` | Edge Function | Cache → Open Food Facts |
| `readiness()` | Shared `packages/core` function | Runs on device for the UI; also exposed through MCP |
| `generate_build_plan()` | Shared `packages/core` function | Gap list ordered by priority and grouped for the chosen pace |
| `mcp` | Edge Function | MCP server (Section 3.5) |

---

## 6. Security & Privacy (household scope)

* RLS on every household table; Edge Functions use the caller's JWT, never the service key, except for `barcode_cache` writes.
* Photos: EXIF and GPS stripped on device; private bucket; signed URLs expire in 15 minutes. Default retention keeps the latest 3 snapshots per zone and deletes older ones; option to delete each photo right after review.
* Vision and receipt calls use zero-retention API terms. Receipt text is filtered for card-like numbers before storage.
* No document scans or ID numbers stored anywhere — checklist confirmations only.
* All accounts used to build and run the app are **personal** (personal GitHub, personal Supabase org, personal Expo account). Nothing goes under Head Above Digital accounts.
* Secrets (model API keys) live only in Supabase Edge Function secrets, never in the app bundle.

---

## 7. Non-Functional Targets

| Target | Value |
| :--- | :--- |
| Local read/write | < 50 ms p95 |
| Offline | 100% of inventory, list, checklist and guides usable offline |
| Sync between two online phones | < 3 s p95 |
| Photo analysis | < 20 s p95 from upload to review sheet (no user wait; the app stays usable) |
| Barcode lookup | < 300 ms cached, < 1.5 s uncached |
| Vision cost | Within the monthly cap (default USD $15) |
| Accessibility | Screen-reader labels on every control, dynamic text sizes, 4.5:1 contrast |

---

## 8. Testing

* **`packages/core` unit and property tests** (Vitest + fast-check), required before any UI work depends on them:
  * Quantity derivation: random event sets in random arrival orders must give the same result; `SET` absorption (the 9:00 / 10:00 / 10:30 yogurt case); `TRANSFER` balance; clamping.
  * Grocery merge rules: concurrent adds, delete vs. edit.
  * FIFO split across lots with equal and missing dates.
  * Readiness math: water, pets, heat toggle, calorie defaults, usable-date rules, mid-swap lots.
  * Pacing: rolling drip cap, bundle scheduling, priority order, pause/resume.
* **Sync integration tests:** two simulated clients against a local Supabase (`supabase start`) editing offline and reconnecting in both orders.
* **Vision golden set (household-sized):** 40–60 before/after photo pairs from our own fridge, pantry and bins, collected during Phase 1. Targets: item recall ≥ 0.85 on packaged goods; `CONSUMED`/`INCREASED`/`UNCHANGED` F1 ≥ 0.80; zero `CONSUMED` results for items that were only hidden; legible date reading ≥ 0.90. Re-run before changing the prompt or model; log cost and latency per run.
* **Device tests:** Android builds via EAS, tested on real Android phones every phase. Keep code free of Android-only shortcuts where a cross-platform Expo API exists, so the iPhone backlog item stays cheap.

---

## 9. Delivery Phases

Timeline assumes two builders working evenings and weekends in parallel lanes (Section 10).

| Phase | Weeks | Lane A (data & backend) | Lane B (app & experience) | Exit criteria |
| :--- | :--- | :--- | :--- | :--- |
| **0. Foundation** | 1 | Repo, CI, Supabase project, schema migration, RLS, Google auth | Expo app shell, navigation, design tokens, sign-in screen | Both people sign in on Android phones and see the same empty household |
| **1. Core loop** | 2–4 | `packages/core` quantity + merge + FIFO; local SQLite; outbox; `sync_push`/`sync_pull`; Realtime nudge | Grocery list (stores, aisles, staples, check-in), inventory and zones screens, duplicate warning, Use First list | Two phones edit list and inventory offline and converge on reconnect; we use it for real groceries |
| **2. Emergency** | 5–6 | `regions`, `preset_packs`, readiness and pacing in `packages/core` | Onboarding, Emergency tab, checklist, readiness banner, PDF kit list, local notifications and synced notification state | BC preset produces correct water/food/pet numbers; drip keeps 2 items on the list until bought |
| **3. Capture** | 7–8 | `lookup-barcode`, `parse-receipt`, `barcode_cache` | Barcode scanner, receipt batch screen | Scanning a can adds the right item; a receipt checks off matching list items |
| **4. Vision** | 9–11 | Storage upload flow, `analyze-snapshot`, model adapter, schema validation, cost guard, golden-set runner | Capture screen with ghost overlay, review sheet, usage-rate restock suggestions | Golden-set targets met; monthly cost within cap |
| **5. MCP & polish** | 12 | `mcp` function, tokens, rate limits, undo batches | Settings for tokens, exports, accessibility pass | Claude can read the pantry and add to the list; undo works |

---

## 10. Building With Two Claude Code Accounts

Two people (Matt and Naomi) each run their own Claude Code account against **one shared repository**. Parallel work only stays fast if the two sessions rarely touch the same files.

### 10.1 Setup
1. Matt creates a private repo on his **personal** GitHub account and adds Naomi's GitHub account as a collaborator.
2. Each person clones the repo on their own computer and runs Claude Code in it with their own Claude account. No credentials are shared between accounts.
3. Both use the same personal Supabase project. Each person develops against a **local** Supabase (`supabase start`) and only CI or Lane A applies migrations to the hosted project.
4. Expo: one personal Expo account owns the project; the other person is added as a member for EAS builds.
5. Android installs: EAS builds an APK that installs directly on each phone (free). Google Play internal testing is optional and needs a one-time Play Console registration. No Apple account is needed for v1.

### 10.2 Repository Layout
```text
/apps/mobile          Expo app (Lane B owns)
/packages/core        Pure TypeScript domain logic (Lane A owns sync/quantity/merge; Lane B owns readiness/pacing)
/packages/contracts   Zod schemas — changed only by pull request reviewed by both
/supabase/migrations  SQL migrations (Lane A only)
/supabase/functions   Edge Functions (Lane A)
/docs/SPEC.md         This document
/docs/DECISIONS.md    Short log of decisions made during the build
/CLAUDE.md            Shared instructions both Claude Code sessions read first
```

### 10.3 Lanes
* **Lane A — data & backend:** migrations, RLS, sync functions, local database and outbox, quantity and merge logic, Edge Functions, vision pipeline, MCP.
* **Lane B — app & experience:** every screen, camera and scanner UI, review sheet, notifications, readiness and pacing logic, onboarding, PDF export.
* Lane B starts against an in-memory repository that implements the same interface as Lane A's real one, so Lane B never waits on sync work. The swap to the real repository happens at the end of Phase 1.
* Who takes which lane is up to the two builders; the lanes are sized to be roughly equal.

### 10.4 Rules That Prevent Collisions
* **Contracts first.** Phase 0 ends with `packages/contracts` and the first migration merged. Any later change to contracts is its own small pull request, approved by the other person, merged before work that depends on it.
* **Only Lane A writes migrations**, so migration numbering never collides. Lane B asks for schema changes with a GitHub issue labelled `schema`.
* **Short branches.** One branch per issue (`a/sync-pull`, `b/grocery-aisles`), merged within 1–2 days. Rebase on `main` before opening a pull request.
* **Cross-review.** Each pull request is reviewed by the other person's Claude Code session ("review PR #12 against docs/SPEC.md and CLAUDE.md"), then approved by that person.
* **CI must pass:** type-check, lint, `packages/core` tests, migration apply against a fresh local database.
* **GitHub Issues as the work queue,** labelled `lane-a`, `lane-b`, `schema`, `bug`, with the phase as a milestone. Each Claude Code session starts by reading its open issues.
* **Decisions get written down.** Anything decided during the build that changes this spec goes in `docs/DECISIONS.md` in the same pull request, so both sessions stay aligned.

### 10.5 What `CLAUDE.md` Should Contain
* Read `docs/SPEC.md` and `docs/DECISIONS.md` before starting.
* Stay inside your lane's folders; open an issue instead of editing the other lane's files.
* Never change `packages/contracts` or add a migration without a dedicated pull request.
* All quantity changes go through events; never write `cached_qty_packages` directly.
* Run `pnpm test` and `pnpm typecheck` before every commit.
* Personal accounts only; never use business accounts or keys.

---

## 11. Decisions Still Open

1. **Local database layer:** `expo-sqlite` + Drizzle with the custom sync above (recommended, full control), or PowerSync with Supabase (less sync code, adds a service).
2. **Vision model:** benchmark two fast multimodal models on the first 20 golden pairs in Phase 4 and pick on accuracy per dollar.
3. **Calorie data:** Open Food Facts per barcode where available vs. category defaults only for v1.
4. **Lane assignment:** which builder takes Lane A and which takes Lane B.

---

## 12. Backlog

### 12.1 iPhone Support
The codebase is already cross-platform, so this is mostly signing, sign-in and notifications rather than new features. Pick one route when it's needed:

| Route | Cost | What it takes | Trade-offs |
| :--- | :--- | :--- | :--- |
| **Apple Developer Program** | USD $99 / year | EAS iOS build, TestFlight install, add Sign in with Apple | Smoothest; full push notifications and sign-in options |
| **Free Apple ID signing** | Free | Install from a Mac with Xcode (`npx expo run:ios --device`); optionally SideStore to automate refresh | App must be re-signed every 7 days; no Sign in with Apple or push (local notifications still work) |
| **Web build added to Home Screen** | Free | Expo web export as an installable web app; JavaScript barcode library; server-sent web push (VAPID) from a Supabase scheduled job running the same notification rules | Needs iOS 16.4+ and launch from the Home Screen icon; no on-device scheduled notifications; push needs a network connection |

Work items when this starts:
* Add Sign in with Apple (paid route) or confirm Google sign-in on iOS.
* Verify camera, barcode, SQLite and notification modules on iOS.
* For the web route: move the morning digest to a server job with web push for iPhone users only; Android keeps on-device notifications. The synced `notification_states` table already prevents duplicate alerts across devices.

### 12.2 Location-Based Presets
Automatic region suggestion from coarse device location, plus municipal preset packs (see Section 3.4.1).
