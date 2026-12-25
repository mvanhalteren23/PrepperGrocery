/**
 * Access tokens for connecting Claude (SPEC 3.5). The token is made on this phone, shown once
 * and never stored: only its SHA-256 is sent. Needs a connection.
 */
import { ApiToken, TokenLabel, type TokenScope } from "@pantry/contracts";
import * as Crypto from "expo-crypto";
import { DEV_DATA } from "./devMode";
import { supabase } from "./supabase";

export const MCP_URL = `${process.env.EXPO_PUBLIC_SUPABASE_URL ?? "https://example.supabase.co"}/functions/v1/mcp`;

const COLUMNS = "id, label, scopes, last_used_at, created_at";
let devTokens: ApiToken[] = [];

function check(error: { message: string } | null) {
  if (!error) return;
  throw new Error(/fetch|network/i.test(error.message) ? "This needs a connection. Try again when you're back online." : error.message);
}

export async function listTokens(householdId: string): Promise<ApiToken[]> {
  if (DEV_DATA) return devTokens;
  const { data, error } = await supabase.from("api_tokens").select(COLUMNS).eq("household_id", householdId).is("revoked_at", null).order("created_at");
  check(error);
  return ApiToken.array().parse(data);
}

/** Makes a token and returns it. This is the only time it can be read. */
export async function createToken(input: { householdId: string; userId: string; label: string; scopes: TokenScope[] }): Promise<string> {
  const label = TokenLabel.parse(input.label);
  const token = `pantry_${[...Crypto.getRandomBytes(32)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  if (DEV_DATA) {
    devTokens = [...devTokens, { id: Crypto.randomUUID(), label, scopes: input.scopes, last_used_at: null, created_at: new Date().toISOString() }];
    return token;
  }
  const hash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, token);
  const { error } = await supabase.from("api_tokens").insert({ household_id: input.householdId, user_id: input.userId, label, scopes: input.scopes, token_hash: `\\x${hash}` });
  check(error);
  return token;
}

export async function revokeToken(id: string): Promise<void> {
  if (DEV_DATA) {
    devTokens = devTokens.filter((t) => t.id !== id);
    return;
  }
  const { error } = await supabase.from("api_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", id);
  check(error);
}
