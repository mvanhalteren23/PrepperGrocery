/** Personal access tokens for the MCP server — SPEC 3.5. The token itself is shown once and never stored. */
import { z } from "zod";

export const TokenScope = z.enum(["inventory:read", "grocery:write", "emergency:read"]);
export type TokenScope = z.infer<typeof TokenScope>;

export const TokenLabel = z.string().trim().min(1).max(40).regex(/^\P{Cc}+$/u);

/** A token as its owner sees it in Settings. */
export const ApiToken = z.object({
  id: z.uuid(),
  label: z.string(),
  scopes: z.array(TokenScope),
  last_used_at: z.string().nullable(),
  created_at: z.string(),
});
export type ApiToken = z.infer<typeof ApiToken>;

/** Whom a valid token speaks for (mcp_authenticate). */
export const TokenHolder = z.object({
  household_id: z.uuid(),
  user_id: z.uuid(),
  label: z.string(),
  scopes: z.array(TokenScope),
  timezone: z.string(),
});
export type TokenHolder = z.infer<typeof TokenHolder>;

export const MCP_MAX_ITEMS_PER_CALL = 25;
export const MCP_MAX_ITEMS_PER_HOUR = 60;
