import { Redirect } from "expo-router";

/**
 * Landing route for the Google sign-in deep link (pantry://auth/callback).
 * The code exchange happens in signInWithGoogle(); this route only sends the user home.
 */
export default function AuthCallback() {
  return <Redirect href="/" />;
}
