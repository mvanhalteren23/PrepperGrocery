import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { supabase } from "./supabase";

WebBrowser.maybeCompleteAuthSession();

/** Deep link Supabase sends the user back to after Google sign-in. Must be in Supabase Auth's redirect allow list. */
export const AUTH_REDIRECT = Linking.createURL("auth/callback");

/**
 * Google sign-in through Supabase Auth (PKCE) in the system browser.
 * Needs only the Google *Web* OAuth client configured in Supabase — no native Google SDK.
 */
export async function signInWithGoogle(): Promise<"signed-in" | "cancelled"> {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: AUTH_REDIRECT, skipBrowserRedirect: true },
  });
  if (error) throw error;

  const result = await WebBrowser.openAuthSessionAsync(data.url, AUTH_REDIRECT);
  if (result.type !== "success") return "cancelled";

  const { queryParams } = Linking.parse(result.url);
  const code = typeof queryParams?.code === "string" ? queryParams.code : undefined;
  const providerError = typeof queryParams?.error_description === "string" ? queryParams.error_description : undefined;
  if (providerError) throw new Error(providerError);
  if (!code) throw new Error("Sign-in did not return an authorization code.");

  const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
  if (exchangeError) throw exchangeError;
  return "signed-in";
}

export async function signOut(): Promise<void> {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}
