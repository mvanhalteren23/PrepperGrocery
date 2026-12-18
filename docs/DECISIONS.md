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
