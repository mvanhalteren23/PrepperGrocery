# Decisions Log

Record anything decided during the build that refines or changes `docs/SPEC.md`. Newest first. One entry per decision.

Format:

```text
## YYYY-MM-DD — Short title
- Decision:
- Why:
- Spec sections affected:
- Decided by:
```

---

## 2026-12-24 — Phase 5 screens
- Decision:
  - **Undo/Keep banner** on the list for each batch an assistant added. The item screen shows who added it and why.
  - **Connect Claude** (Settings): name, three permissions, token shown once. Making and turning off tokens needs a connection.
  - **Sharing:** the list goes out as text, a Markdown checklist or CSV; the inventory as CSV. Cells that look like formulas are defused, since names can come from scans or an assistant.
  - **Accessibility pass:** every screen was checked with axe (WCAG 2.2 AA) in light and dark. Green and grey text were darkened to meet contrast, "Use 1" in a zone is now reachable with a screen reader, and repeated buttons say which item they act on. TalkBack on a real phone is still to do.
- Spec sections affected: 3.5, 9 (phase 5)
- Decided by: Claude, for Matt to confirm

## 2026-12-24 — MCP server
- Decision:
  - Tool names use underscores (`inventory_search`, not `inventory.search`), because Claude's tool names can't contain dots.
  - Built on the official MCP SDK v2. It serves the 2026-07-28 protocol and older clients from the same address, with no sessions.
  - Each call loads the household into the phones' own engine and uses the same rules, so readiness, dates and stock warnings always match the app.
  - An item **already on the list is left alone** (the app would raise its quantity), so undoing a call never changes a row someone else made. If a person asks for an assistant's item themselves, undo leaves it and only drops the assistant's tag.
  - The undo prompt stays until someone taps Undo or Keep, on every phone. The connection's name and note are stored in `source_note` as `api:<name>` / `api-kept:<name>`.
  - `grocery_add_items` reports stock at home even without `inventory:read`, since SPEC 3.0 needs the warning.
  - The bundle is separate from the other functions, so barcode lookups don't load the SDK.
- Known limit: Claude Code accepts a token header. On claude.ai, header tokens for custom connectors are a limited beta; without that, OAuth sign-in would be needed (backlog).
- Spec sections affected: 3.5, 5
- Decided by: Claude, for Matt to confirm

## 2026-12-24 — Access tokens for the Claude connection
- Decision:
  - The phone makes the token and sends **only its SHA-256**, so the token itself never reaches the server's database. It is shown once.
  - A token has no signed-in user, so the `mcp` function runs as the service role but may call only three database functions (`mcp_authenticate`, `mcp_read`, `mcp_add_items`). Each checks the token, its scope and the owner's current membership, and can touch only that household. **The one write allowed is adding a grocery row**, passed through `sync_push` so merging matches the phones. This is a deliberate exception to "functions use the caller's JWT" (SPEC 6).
  - The limit of 60 writes an hour counts **items**, not calls. A row that merges or is refused is handled by the same sync rules.
  - A token stops working when it is revoked, or when its owner leaves the household; a viewer's token can't add.
- Spec sections affected: 3.5, 6
## 2026-12-24 — Installable Android builds
- Decision: GitHub Actions builds two APKs (workflow "Android APK"): the real app, and **Pantry (sample)** with its own app id, which needs no sign-in and saves nothing. Each is started on an Android 14 emulator and the build fails if it crashes or never shows its first screen. APKs are kept as workflow artifacts for 30 days.
- They are signed with the standard React Native debug key, so new builds install over old ones. That key is public, so a private key is needed before the app is shared outside the household or goes on the Play Store.
- Why: free, and doesn't need an Expo account or a computer set up for Android.
- Spec sections affected: 10
- Decided by: Claude, for Matt to confirm

## 2026-12-23 — Hosted Supabase project
- Decision: the hosted project is `preppergrocery` (ref `mubasyhvvaadebxispqu`) in Matt's personal Supabase org, free plan, US West (Oregon), Postgres 17. All migrations were loaded from the repo at a pinned commit and checked by SHA-256. A hardening migration follows Supabase's security advisor: no TRUNCATE for signed-in users, no privileged functions for signed-out visitors, pinned search paths.
- Why: Matt chose Oregon for speed and paused `room-1046` to stay within the free plan's two active projects. A free project can be paused after about a week without activity.
- Spec sections affected: 6
- Decided by: Matt (region, pausing), Claude (hardening)

## 2026-12-23 — Phase 3 scan and receipt screens
- Decision:
  - **One scan screen** does everything: put away, use one, or add to the list. The zone stays selected between scans. A product number can always be typed instead.
  - A scanned product that looks like something the household already has can be **linked to it** rather than added again. An item holds one barcode, so a second brand linked to the same item is looked up again each time.
  - When a product can't be found or the phone is offline, naming it once is enough: the barcode is remembered.
  - **Receipts:** the person drags two lines so only the products are sent, and always reviews the result. Nothing is stocked without a tap. Temporary photo files are deleted from the phone after reading.
  - Receipt dates are estimated from the kind of food (there's no date on a receipt).
  - Date entry keeps the existing day/week buttons instead of a scroll wheel (SPEC 3.2).
- Spec sections affected: 3.2
- Decided by: Claude, for Matt to confirm

## 2026-12-23 — Phase 3 barcode and receipt logic
- Decision:
  - Edge Function logic lives in **`packages/server`** (tested without a server) and is bundled into `supabase/functions/_shared/pantry-server.js`; the functions are thin wrappers. Run `pnpm build:functions` after changing it. CI checks the bundle and typechecks the functions with Deno.
  - **Barcodes** are stored as 13 digits (UPC-A gets a leading zero, UPC-E is expanded) or 8 for EAN-8. Codes a store prints itself (weighed meat, deli) carry a price, so they are never remembered or looked up.
  - **Product cache:** 90 days if found, 7 days if not. Outages are never cached, and an old answer is used if the service is down.
  - **An item the household already has** keeps its own name and details; a lookup only fills gaps.
  - **Receipt photos are never stored.** They go to the model and are dropped. Lines with a masked or valid card number, or payment words with a number, are removed on the server; every other number of 7+ digits is blanked.
  - **Receipt matching:** close names (score 0.8+) tick the list item. Weaker matches ("Almond milk" / "Milk") are only suggested. Lines the model is under 55% sure about start unticked.
  - **Receipt model:** Claude Haiku 5.5 behind the `VisionModel` adapter; `RECEIPT_MODEL` changes it. A model with no known price is logged as expensive, so the cap errs on the safe side. The model for photo diffs is still open (SPEC 11.2).
- To settle when the key is added: the API account's data-retention terms (SPEC 3.1.5 asks for zero retention, which may need to be requested).
- Spec sections affected: 3.1.5, 3.2, 5, 6
- Decided by: Claude, for Matt to confirm

## 2026-12-23 — Phase 3 capture schema
- Decision:
  - The **household barcode index is no longer unique** (SPEC 4 says unique). Two phones scanning the same new product offline would have had the second phone's item and stock refused. Scanned items get an id derived from the barcode, so both phones create the same row.
  - The **spending guard runs in the database** (`begin_model_run` / `finish_model_run`): 30 runs a day and a monthly cap (default USD $15, `households.model_monthly_cap_cents`, changeable by the owner), in the household's time zone. Receipts and photos share it.
  - `vision_runs` records what kind of run it was, who started it, and costs below a cent.
- Spec sections affected: 3.1.5, 3.2, 4, 5
- Decided by: Claude

## 2026-12-23 — Phase 2 screens and reminders
- Decision:
  - **Drip items keep their slot until checked in.** Ticking one in the store doesn't add another. Something owned once (a flashlight) has nothing to put away: ticking it ticks the checklist, and the next item comes the following day.
  - **Taking an emergency item off the list** offers snooze, "we already have this", "we don't need this" or a food swap instead of a plain remove, because a removed item would come straight back.
  - **Reminders** are worked out on the phone for the next 7 mornings and rescheduled whenever data changes, so they arrive even if the app isn't opened for a week. Off until the person agrees. Time and quiet hours are per phone and not synced. They use approximate alarms, so a reminder can be a few minutes late and no exact-alarm permission is needed.
  - **Snoozing** in the app is 1 week for rotation and 3 days for "use first".
  - **Printed kit list** uses Android's print screen (which can save a PDF). The emergency plan and contacts are blank lines to fill in by hand; the app stores none of it. A reminder to reprint comes at most every 30 days after a change.
  - **Special medical or dietary needs** are added as the household's own checklist items; no health details are asked for.
- Not included: "Find a recipe" on use-first reminders (needs a recipe source) and action buttons on the notification itself (tapping opens the app).
- Spec sections affected: 3.0, 3.3.3, 3.4.0, 3.4.4
- Decided by: Claude, for Matt to confirm

## 2026-12-23 — Phase 2 readiness and pacing engine
- Decision (numbers the spec leaves open):
  - **Calories per day** when no household target is set: adult 2,000, child 1,400, infant 800.
  - **Calories when an item has none:** a suggested food's typical label value, else canned 300, dry goods 1,500, drinks 200 per package. These items are flagged "estimated".
  - **Water with an unknown package size counts as zero** and is flagged. The size is read from the item or from its name ("24 x 500 mL"). Readiness is never guessed upwards, and day counts round down.
  - **Best-before grace:** canned 365 days, dry goods, water and batteries 180, drinks 90, medical and fresh food none. Expiry dates have no grace.
  - **Shelf-stable** means canned, dry goods or drinks, or anything with its own shelf life of 90+ days.
  - **Rotation window:** 60 days for food and drinks, 30 for everything else. One replacement row per item covers all its due lots; taking it off the list isn't overridden.
  - **DRIP steps:** water and food come one day at a time (at most 6 packages of one food), so they fit an ordinary shop. Food rotates through eight no-cook suggestions.
  - **OVER_TIME:** re-planned from current gaps each time, even spending up to the finish date (default 12 weeks), or filled to a budget. If both are set, the budget decides. Prices are rough built-in figures used only for ordering and splitting.
  - **Consumables** count for the checklist only in Emergency kit zones (SPEC 3.4.3); one pack never satisfies two kits.
  - **Extra checklist items** appear for households with infants or pets.
  - **Readiness drift** alerts only after the target was reached once, so a household still building its kit isn't alerted daily. Changing your own settings doesn't alert.
  - Presets are bundled into the app from the same JSON as the server seed; CI checks both.
- Fixed on the way: reminder states could not sync (missing `deleted_at`), and adding something that was snoozed merged into the hidden row.
- Spec sections affected: 3.3.2, 3.3.3, 3.4
- Decided by: Claude, for Matt to confirm

## 2026-12-23 — Phase 2 emergency schema
- Decision:
  - `emergency_profiles` gains `onboarded_on` (the server creates a default profile with every household, so a row alone doesn't mean the setup questions were answered), `bundle_interval_days` (7 or 14) and `last_bundle_on` (shared, so two phones never add the same bundle twice).
  - Checklist rows are an **overlay** on the bundled presets: a row is stored only once the household confirms, links, skips or adds an item. `required_qty = 0` means "we don't need this". Row ids for preset items and notification states are derived from their natural key, so both phones edit the same row.
- Why: SPEC 3.4.0 describes the behaviour but Section 4 had no columns for it.
- Spec sections affected: 3.4.0, 3.4.3, 4
- Decided by: Claude

## 2026-12-23 — Phase 1 screens
- Decision:
  - **Development mode** (`EXPO_PUBLIC_DEV_DATA=memory`): skips sign-in and runs on an in-memory sample household (`packages/sync/devSeed.ts`). Nothing is saved or synced. Never set it in an install for real use.
  - **Web preview** (development only): the app also builds for the browser in development mode, so screens can be checked without a phone. Web-only stand-ins: `localDb.web.ts`, `expoDriver.web.ts`, `supabase.web.ts`. Android remains the only real target.
  - **Use First lead times:** 3 days for produce, dairy and meat; 14 days for everything else (the top of the SPEC 3.3 ranges). Only fridge and pantry zones. Past best-before = "check before use"; past expiry = "replace".
  - **Default shelf lives** for check-in by category (milk +7 days and canned +24 months per SPEC 3.2; others in `packages/core/shelfLife.ts`). An item's own shelf life wins.
  - **Duplicate warning** offers "Use 1 from <zone>": moves one package into the daily pantry and takes the just-added item off the list. "Buy anyway" keeps it.
  - **Adding a name that matches an unlinked row** merges into that row and links it to the catalog item, instead of creating a second row (found while testing).
  - **Staples** are checked once a day when the list opens; low stock adds both STAPLE and LOW_STOCK badges. Making a list item a staple links it to (or creates) its catalog item.
  - **Check-in** of an item not in the catalog asks for a category (for its default date), creates the catalog item and remembers the zone as its default.
  - **"Count now"** writes a SET event (a stock-take), which is robust to edits from the other phone (SPEC 2.3).
  - **Multi-step actions** (add to list, move stock, check-in, staples) live in `packages/sync/actions.ts`, tested against the in-memory repository, not in screens.
- Why: Testable logic outside screens; a household can see and use every Phase 1 flow before Supabase and Google sign-in are set up.
- Spec sections affected: 3.0, 3.2, 3.3, 10.3
- Decided by: Claude, for Matt to confirm
## 2026-12-23 — One builder
- Decision: Naomi is no longer a second builder. Matt's Claude builds both areas (data & backend, app & experience). Area labels stay on issues for tidiness; the two-builder review step is replaced by: CI green, a self-review against SPEC and CLAUDE.md, and Matt reviewing whenever he wants. PRs that need his decision (costs, accounts, product choices) wait for him.
- Also resolves the spec conflict on who builds readiness and pacing (SPEC 9 vs 10): the one builder does.
- Why: Simpler and faster for a household app.
- Spec sections affected: 10 (two-builder plan no longer applies)
- Decided by: Matt

## 2026-12-19 — Phone data layer
- Decision:
  - **Repository:** `EngineRepository` (packages/sync) implements the contracts `PantryRepository` on top of `SyncEngine`. The app uses it with `SqliteStore` + Supabase; Lane B's in-memory repository (#10) is the same class with `MemoryStore` + `offlineTransport()`, so behaviour is identical.
  - **Local schema:** synced rows live in one generic `sync_rows` table (JSON values + HLC bookkeeping) plus `sync_events`, `pending_ops`, `rejected_ops`, `sync_meta`, instead of one local table per server table. Screens never query SQLite directly, so this keeps the local schema stable as server tables change. Revisit if a screen needs indexed queries the repository can't serve.
  - **One local database per household** (`sync-<household>.db`), so a different sign-in never mixes data.
  - **Realtime nudge (#8):** the device that just pushed sends a data-free `changed` broadcast on channel `household:<id>`; other devices pull. Done from the client because Supabase's DB-side `realtime.send()` isn't available in the plain-Postgres test setup. The channel is public by name (no data in it); private channels with Realtime authorization can come later.
  - Adding an item already on the device's list raises its quantity locally instead of creating a duplicate; the server's merge (SPEC 2.4) still handles adds made on two phones offline.
- Why: Same code path in tests and on the phone; the convergence tests run against both MemoryStore and SqliteStore.
- Spec sections affected: 2.1, 2.2, 10.3
- Decided by: Claude (Lane A), for review

## 2026-12-19 — Device sync engine lives in packages/sync
- Decision: The outbox, push/pull loop and pulled-row merge are a platform-neutral package (`packages/sync`) with storage (`LocalStore`) and network (`SyncTransport`) plugged in. The phone supplies SQLite + Supabase; tests supply `MemoryStore` + the real Postgres functions. Lane B's in-memory repository (#10) can use `SyncEngine` + `MemoryStore` with no transport, so both data layers share one implementation of the merge rules.
- Each local row keeps the last server copy (`base`), so a rejected edit falls back to the server's version instead of losing the row.
- Why: The convergence test (#9) can run the exact device code against the exact server code; less duplicated logic between the two data layers.
- Spec sections affected: 2.2, 8, 10.2 (adds `packages/sync` to the layout; Lane A owns it)
- Decided by: Claude (Lane A), for review

## 2026-12-19 — Sync server (sync_push / sync_pull)
- Decision:
  - **Byte-order HLC comparison everywhere in SQL** (`COLLATE "C"`), because Supabase databases use a language collation that orders text differently from the phone. The test database uses an English ICU collation to prove it.
  - **Per-household lock:** `sync_push` holds an exclusive per-household advisory lock for its transaction and `sync_pull` waits on it, so a pull can never skip a row whose `server_seq` was assigned earlier but committed later. The app must write only through `sync_push`; direct table writes stay RLS-protected but are outside this guarantee.
  - **Field HLCs** are stored per row in `field_hlc` (jsonb) plus `deleted_hlc`; `deleted_at` is derived from them (SPEC 2.4).
  - **Server-owned columns** a client can never write: ids, household, sync bookkeeping, `cached_qty_packages`, `merged_into_id`, `normalized_name` (computed by trigger), `checked_by`/`checked_at` (set from the signed-in user when `is_checked` changes), `acted_by`.
  - **Grocery merge** runs in `sync_push` after each batch, keeps the earliest row by creation HLC, and writes the merged quantity and reasons onto the keeper without changing its field HLCs (a later edit to the keeper still wins normally).
  - **Clamping** applies only to the final quantity, same as `packages/core`: after an over-consumption, a stock-take (`SET`) resets the lot.
  - **Idempotency** for every op type is tracked in `applied_ops`; a rejected op in a batch does not block the rest.
- Why: Deterministic convergence between phones and server; no reliance on server clocks or database locale.
- Spec sections affected: 2.2, 2.3, 2.4, 5
- Decided by: Claude (Lane A), for review

## 2026-12-18 — Phase 0 foundation choices
- Decision:
  - **Session storage:** Supabase session persisted with `expo-sqlite/localStorage`, following Expo's current Supabase guide, instead of `expo-secure-store` (SPEC 2.1). Revisit if we store anything more sensitive than the session.
  - **Google sign-in:** Supabase OAuth (PKCE) in the system browser via `expo-web-browser`, deep link `pantry://auth/callback`. Needs only Google's *Web* OAuth client in Supabase — no Android OAuth client or SHA-1.
  - **Same-household integrity:** child rows reference parents by `(id, household_id)` composite foreign keys, so a row can never point at another household's data, even with a guessed UUID.
  - **`notification_states`:** gained an `id` (for sync ops) and uses `lot_key text` ('' when not lot-specific) in its natural key instead of a nullable `lot_id`.
  - **Emergency defaults:** new households get `target_days` from the most specific preset pack on their region path (BC → 7, federal-only → 3), `adults = 1`, and `daily_kcal_target = null` (derive in `packages/core`).
  - **Presets as data:** packs live in `supabase/presets/*.json`; `scripts/gen-presets.mjs` writes the seed migration and CI fails if it is stale. Checklist labels are paraphrased from the official pages; infant and pet items are left for household-specific rules in Phase 2.
  - **Server-side quantity:** `inventory_lots.cached_qty_packages` exists and is client-read-only, but is not yet recomputed on the server. Lane A implements that inside `sync_push` in Phase 1 using the same rules as `packages/core/quantity.ts`.
- Why: Simplest setup that matches Expo SDK 58 docs and keeps households isolated at the schema level.
- Spec sections affected: 2.1, 2.3, 3.4.0, 4
- Decided by: Claude (Phase 0 build), for Matt to confirm

## 2026-12-18 — v1 platform and preset choices
- Decision: Android only for v1 (iPhone in backlog, SPEC 12.1). BC + federal presets, region registry ready for location-based presets later. Drip items stay on the list until bought (rolling cap of 2).
- Why: Household-only v1; avoids Apple developer cost; keeps scope buildable by two people with Claude Code.
- Spec sections affected: 1.2, 3.4.0, 3.4.1, 10, 12
- Decided by: Matt

## 2026-12-18 — Local database layer
- Decision: `expo-sqlite` + Drizzle with the custom event sync in SPEC 2.2–2.5 (SPEC 11, open decision 1, resolved to the recommended option). Revisit only if sync work in Phase 1 runs more than a week over.
- Why: Full control of the event-merge rules the app depends on; no extra service.
- Spec sections affected: 2.1, 11
- Decided by: Matt
