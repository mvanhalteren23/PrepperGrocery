/**
 * Development mode (issue #10): EXPO_PUBLIC_DEV_DATA=memory skips sign-in and runs
 * the app on an in-memory household with sample data. Nothing is saved or synced.
 * Never set it in a build you install for real use.
 */
export const DEV_DATA = process.env.EXPO_PUBLIC_DEV_DATA === "memory";
