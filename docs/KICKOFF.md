# Phase 0 — status and remaining steps (for Claude Code)

Read `CLAUDE.md`, `docs/SPEC.md` and `docs/DECISIONS.md` first.

Phase 0 goal (SPEC Section 9): both people sign in with Google on Android phones and see the **same household**; the repo has CI, the full schema with Row-Level Security, shared contracts and an app shell, ready for Lane A and Lane B to split in Phase 1.

## Already built and verified (in a cloud workspace, 2026-12-18)

| Piece | Where | How it was verified |
| :--- | :--- | :--- |
| pnpm monorepo, TS strict, ESLint, Prettier | root | `pnpm typecheck`, `pnpm lint` pass |
| Contracts (events, sync ops, grocery item, vision output, presets) | `packages/contracts` | 18 tests pass, incl. "not seen is not eaten" refinements |
| HLC clock + quantity derivation (SPEC 2.2–2.3) | `packages/core` | 19 tests pass; property tests at 1,000 runs; mutation-checked (breaking SET absorption or sorting makes tests fail) |
| Full schema, RLS, server_seq, invites RPCs | `supabase/migrations/…0001_initial_schema.sql` | 45 checks pass on a fresh Postgres 16 (`pnpm test:db`) |
| Regions + BC/federal preset packs | `supabase/presets/*.json` → `…0002_seed_regions_presets.sql` | Figures checked against the official pages; contract tests validate the packs; CI checks the migration is regenerated |
| Expo SDK 58 app shell: Google sign-in, create/join household, tabs, invite code, local SQLite with migrations + persisted HLC | `apps/mobile` | `tsc` passes, `expo-doctor` 20/20, `expo export --platform android` bundles |
| CI: checks, database, Android bundle | `.github/workflows/ci.yml` | Not yet run on GitHub |

**Not verified yet:** the migrations on the real Supabase stack, Google sign-in end to end, and the app on a phone. Those are the steps below.

## Remaining steps

### 1. Machine check (report, don't install silently)
Check and report: Node ≥ 22, pnpm 10, git, `gh auth status` (personal account `mvanhalteren23`), Docker (for local Supabase), Supabase CLI, Android SDK / `adb devices` with a phone or emulator. Show install commands for anything missing and ask before running them.

Then: `pnpm install && pnpm typecheck && pnpm lint && pnpm test`. If Postgres 16 binaries are installed, also `pnpm test:db`.

### 2. Git and GitHub
1. Done: the repo is `mvanhalteren23/preppergrocery` and Phase 0 is pushed to `main`. Clone it rather than starting from a zip.
2. Confirm the repo is **private**; if it is public, tell the human.
3. Tell the human to add the second builder as a collaborator (repo Settings → Collaborators).
4. Confirm the CI run on `main` is green; fix anything it finds.

### 3. Local Supabase on the real stack
1. `supabase init` (keep the existing `supabase/migrations` and `supabase/presets`).
2. In `supabase/config.toml`:
   - `[auth] site_url = "pantry://"` and `additional_redirect_urls = ["pantry://auth/callback", "exp+pantry-app://**"]`.
   - `[auth.external.google] enabled = true`, `client_id = "env(SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID)"`, `secret = "env(SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET)"`, `skip_nonce_check = false`.
3. `supabase start`, then `supabase db reset`.
4. Run the same checks against the real stack: `SUPABASE_LOCAL=1 pnpm test:db`. All 45 must pass. If anything differs from the plain-Postgres run, fix the migration (new migration file, never edit a shipped one) and record it in `docs/DECISIONS.md`.

### 4. Google sign-in — stop for the human
Sign-in uses Supabase OAuth in the system browser (see DECISIONS), so only a **Web** client is needed. Give the human these steps and wait:
1. In a **personal** Google Cloud project: OAuth consent screen (External, add both builders' Google accounts as test users).
2. Credentials → Create OAuth client ID → **Web application**. Authorized redirect URIs: `http://127.0.0.1:54321/auth/v1/callback` (local) and, once the hosted project exists, `https://<project-ref>.supabase.co/auth/v1/callback`.
3. Put the client ID and secret in `supabase/.env` (copy `.env.example`), then `supabase stop && supabase start`.

### 5. Run the app on Android
1. Copy `apps/mobile/.env.example` to `apps/mobile/.env`. For an emulator the URL `http://10.0.2.2:54321` reaches local Supabase; for a physical phone use the Mac's LAN IP. Key from `supabase status`.
2. `pnpm --filter @pantry/mobile android` (development build; needs the Android SDK).
3. Check: sign in with Google → create household → Settings shows an invite code → local schema v1 and a device id are shown.

### 6. Hosted Supabase — ask first
1. Ask the human to create a project in their **personal** Supabase org (free tier) and share the project ref.
2. `supabase link --project-ref <ref>`, `supabase db push`.
3. In the hosted dashboard: enable Google with the same Web client, add `pantry://auth/callback` to the redirect allow list, add the hosted callback URI to the Google client.
4. Point `apps/mobile/.env` at the hosted URL and publishable key.

### 7. Exit check (two phones)
Install the development build on both Android phones (EAS development build APK, or `expo run:android` on each). Person 1 signs in and creates the household; person 2 signs in and joins with the invite code; both see the same household name. Record the result in `docs/DECISIONS.md`.

### 8. Hand-off to the two lanes
1. Labels: `lane-a`, `lane-b`, `schema`, `bug`. Milestones: `Phase 1` … `Phase 5`.
2. Phase 1 issues from SPEC Section 9, each with acceptance criteria copied from the spec:
   - **Lane A:** server-side quantity recompute matching `packages/core/quantity.ts`; grocery merge rules (core); FIFO lot split (core); local SQLite tables + `pending_ops` outbox; `sync_push` RPC (idempotent on `client_op_id`, per-field LWW by HLC); `sync_pull` RPC; Realtime nudge; two-client offline convergence test.
   - **Lane B:** in-memory repository implementing the same interface; grocery list (stores, aisles, check-off); staples; check-in to inventory; inventory + zones screens; duplicate-purchase banner; Use First list; swap to the real repository at the end of Phase 1.
3. Report back: what was done, what each check showed, anything that differs from the spec, and the issue list.
