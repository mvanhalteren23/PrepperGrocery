# CLAUDE.md — Pantry, Fridge & Emergency Supplies App

Instructions for every Claude Code session working in this repo. One builder (Matt's Claude) builds the whole app; Matt reviews and can step in at any time. Read this file fully before doing anything.

## Read first, every session
1. `docs/SPEC.md` — the full technical design (v1.3). It is the source of truth.
2. `docs/DECISIONS.md` — decisions made during the build that refine or override the spec.
3. Your open GitHub issues (`gh issue list --label lane-a` or `--label lane-b`).

If the spec and the code disagree, stop and say so. Do not silently pick one.

## What we are building (one paragraph)
A household grocery + pantry + emergency-supplies app. Android only for v1, built with Expo (React Native, TypeScript) so iPhone can be added later. Offline-first: the app reads and writes local SQLite and syncs to Supabase through an event ledger. Emergency readiness uses BC + federal presets. Photo diffing, barcode/receipt capture and an MCP server come in later phases (see SPEC Section 9).

## Stack (decided)
- pnpm workspaces monorepo
- `apps/mobile`: Expo (latest stable SDK), Expo Router, TypeScript strict, `expo-sqlite` + Drizzle ORM, `expo-camera`, `expo-notifications`, `expo-secure-store`, `expo-print`
- `packages/core`: pure TypeScript domain logic (no React, no I/O), Vitest + fast-check
- `packages/contracts`: Zod schemas shared by app, Edge Functions and MCP
- `supabase/`: migrations (SQL), Edge Functions (Deno/TypeScript), seed data
- CI: GitHub Actions

## Repository layout
```text
/apps/mobile          Expo app (screens, phone-only glue)
/packages/core        Domain logic (pure, tested)
/packages/contracts   Zod schemas shared by app, server and MCP
/packages/sync        Device sync engine (outbox, push/pull, merge, repository)
/supabase/migrations  SQL migrations
/supabase/functions   Edge Functions
/docs/SPEC.md         Spec
/docs/DECISIONS.md    Decision log
/docs/KICKOFF.md      Phase 0 instructions
```

## Areas
Work is still labelled by area on GitHub (`lane-a` = data & backend, `lane-b` = app & experience) to keep issues tidy, but one builder owns both. Keep logic out of screens: anything that can be tested without a phone goes in `packages/core` or `packages/sync`.

## Hard rules
1. **Quantities change only through events** (`ADD`, `CONSUME`, `ADJUST`, `SET`, `TRANSFER`, `EXPIRE`). Never write `cached_qty_packages` directly; it is derived (SPEC 2.3).
2. **Conflict decisions use HLC timestamps from the device**, never server time (SPEC 2.2, 2.4).
3. **"Not seen" is never "consumed"** in vision output (SPEC 3.1.2).
4. **Contracts and migrations change only in their own small pull request.** Never edit an existing migration; add a new one.
5. **Personal accounts only.** Personal GitHub (`mvanhalteren23`), personal Supabase org, personal Expo account. Never use Head Above Digital / business accounts, keys or orgs.
6. **No secrets in git.** Use `.env` (gitignored) with a committed `.env.example`. Model API keys live only in Supabase Edge Function secrets, never in the app bundle.
7. **Ask before anything that costs money or creates cloud resources** (new Supabase project, paid plan, Google Cloud OAuth clients, Play Console, API keys). Give the person exact steps and wait.
8. **No document scans or ID numbers are ever stored** — checklist confirmations only (SPEC 3.4.3).

## Working style
- One branch per issue: `a/<short-name>` or `b/<short-name>`. Keep branches short-lived (1–2 days). Rebase on `main` before opening a PR.
- Every PR: link the issue, summarize the change, list how you tested it, and update `docs/DECISIONS.md` if anything deviates from the spec.
- Before merging, re-read the PR against `docs/SPEC.md` and this file, and wait for CI to pass. Matt can review any PR; merge without waiting only when CI is green and nothing in it needs his decision (costs, accounts, product choices).
- Before every commit run: `pnpm typecheck && pnpm lint && pnpm test`.
- `packages/core` logic needs unit tests, and sync/merge logic needs property tests (random event orders must produce identical results).
- Prefer cross-platform Expo APIs over Android-only shortcuts so iPhone support stays cheap later.

## Definition of done for any task
- Matches the spec section it implements (cite the section in the PR).
- Tests written and passing, including the edge cases the spec names.
- Runs on a real Android phone or emulator if it touches the app.
- No new warnings in typecheck or lint.
