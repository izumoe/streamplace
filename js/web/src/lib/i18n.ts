import { createI18nextConfig } from "@streamplace/i18n";
import i18next, { type BackendModule } from "i18next";
import i18nextFluent from "i18next-fluent";
import { initReactI18next } from "react-i18next";
import enUSCommon from "../../../i18n/public/locales/en-US/common.json";

type LocaleModule = { default: Record<string, unknown> };
type LocaleLoader = () => Promise<LocaleModule>;

const localeLoaders: Record<string, Record<string, LocaleLoader>> = {
  "en-US": {
    common: async () => ({ default: enUSCommon }),
    settings: () => import("../../../i18n/public/locales/en-US/settings.json"),
  },
  "es-ES": {
    common: () => import("../../../i18n/public/locales/es-ES/common.json"),
    settings: () => import("../../../i18n/public/locales/es-ES/settings.json"),
  },
  "fr-FR": {
    common: () => import("../../../i18n/public/locales/fr-FR/common.json"),
    settings: () => import("../../../i18n/public/locales/fr-FR/settings.json"),
  },
  "pt-BR": {
    common: () => import("../../../i18n/public/locales/pt-BR/common.json"),
    settings: () => import("../../../i18n/public/locales/pt-BR/settings.json"),
  },
  "ro-RO": {
    common: () => import("../../../i18n/public/locales/ro-RO/common.json"),
    settings: () => import("../../../i18n/public/locales/ro-RO/settings.json"),
  },
  "zh-Hans": {
    common: () => import("../../../i18n/public/locales/zh-Hans/common.json"),
    settings: () =>
      import("../../../i18n/public/locales/zh-Hans/settings.json"),
  },
  "zh-Hant": {
    common: () => import("../../../i18n/public/locales/zh-Hant/common.json"),
    settings: () =>
      import("../../../i18n/public/locales/zh-Hant/settings.json"),
  },
};

const lazyLocaleBackend: BackendModule = {
  type: "backend",
  init() {},
  read(language, namespace, callback) {
    const loader = localeLoaders[language]?.[namespace];
    if (!loader) {
      callback(
        new Error(`Unsupported locale resource: ${language}/${namespace}`),
        null,
      );
      return;
    }
    loader()
      .then((mod) => callback(null, mod.default))
      .catch((err) => callback(err, null));
  },
};

const baseConfig = createI18nextConfig();

i18next
  .use(initReactI18next)
  .use(i18nextFluent)
  .use(lazyLocaleBackend)
  .init({
    ...baseConfig,
    partialBundledLanguages: true,
    resources: {
      "en-US": { common: enUSCommon },
    },
  } as Parameters<typeof i18next.init>[0]);

export default i18next;
