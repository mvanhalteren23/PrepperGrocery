# PrepperGrocery

Household grocery, pantry and emergency-supplies app. Android first (Expo SDK 58 / React Native), Supabase backend, offline-first.

- Spec: `docs/SPEC.md`
- Rules for every Claude Code session: `CLAUDE.md`
- Decision log: `docs/DECISIONS.md`
- Phase 0 status and remaining steps: `docs/KICKOFF.md`

## Layout
```text
apps/mobile          Expo app (Expo Router, src/app)
packages/contracts   Zod schemas shared by app, server and MCP
packages/core        Domain logic: HLC clock, quantity derivation (more in Phase 1)
supabase/migrations  SQL migrations (schema, RLS, RPCs, preset seed)
supabase/presets     Emergency preset packs as JSON (source for the seed migration)
supabase/tests       Database checks (RLS, invites, ledger rules)
scripts              Preset seed generator
```

## Commands
```bash
pnpm install
pnpm typecheck && pnpm lint && pnpm test   # unit + contract tests
pnpm test:db                               # migrations + RLS checks on a throwaway Postgres 16
node scripts/gen-presets.mjs               # regenerate the preset seed migration after editing supabase/presets
pnpm --filter @pantry/mobile android       # run the app on an Android phone or emulator
```

## Try it without accounts (development mode)
Runs on a sample household in memory: no sign-in, nothing saved or synced.
```bash
cd apps/mobile
EXPO_PUBLIC_DEV_DATA=memory npx expo run:android   # Android phone or emulator
EXPO_PUBLIC_DEV_DATA=memory npx expo start --web   # quick look in a browser
```

## Continue in Claude Code
Open this folder in Claude Code and send:

> Read CLAUDE.md, docs/SPEC.md, docs/DECISIONS.md and docs/KICKOFF.md, then continue Phase 0 from "Remaining steps". Stop at each point marked "ask first" or "stop for the human".

## Edge Functions
Logic and tests are in `packages/server`; `supabase/functions/*` are thin wrappers around a bundle of it.
```bash
pnpm build:functions                              # after changing packages/server, core or contracts
supabase functions deploy lookup-barcode parse-receipt
supabase secrets set ANTHROPIC_API_KEY=...        # receipts only; costs money, so ask first
supabase secrets set OFF_CONTACT=you@example.com  # optional: contact shown to Open Food Facts
```
Product data comes from [Open Food Facts](https://world.openfoodfacts.org) under the Open Database License.

## Connecting Claude (MCP)

`supabase/functions/mcp` lets Claude read the pantry and add to the grocery list (SPEC 3.5). In the app: Settings → Connect Claude → make a token, then on a computer:

```bash
claude mcp add --scope user --transport http pantry https://<project-ref>.supabase.co/functions/v1/mcp --header "Authorization: Bearer <token>"
```

Deploy the function with JWT verification off (`supabase/config.toml`): callers have a Pantry token, which the database checks.
