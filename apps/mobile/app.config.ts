import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * Everything lives in app.json. This only adds the build number and, for
 * APP_VARIANT=sample, a separate app id so the sample-data build can sit beside the
 * real one on the same phone without sharing its data or its sign-in link.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const sample = process.env.APP_VARIANT === "sample";
  return {
    ...config,
    slug: config.slug!,
    name: sample ? "Pantry (sample)" : config.name!,
    scheme: sample ? "pantry-sample" : config.scheme,
    android: {
      ...config.android,
      package: `${config.android!.package}${sample ? ".sample" : ""}`,
      versionCode: Number(process.env.BUILD_NUMBER) || 1,
    },
  };
};
