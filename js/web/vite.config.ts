import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";

const COMPRESSIBLE_EXTS = new Set([
  ".js",
  ".mjs",
  ".css",
  ".svg",
  ".json",
  ".wasm",
  ".html",
]);
const MIN_COMPRESS_BYTES = 1024;

function precompressAssetsPlugin(): Plugin {
  const distDir = resolve(import.meta.dirname, "dist");
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const fullPath = join(dir, entry);
      const st = statSync(fullPath);
      if (st.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (st.size < MIN_COMPRESS_BYTES) continue;
      if (fullPath === join(distDir, "index.html")) continue;
      if (!COMPRESSIBLE_EXTS.has(extname(entry).toLowerCase())) continue;

      const raw = readFileSync(fullPath);
      const br = brotliCompressSync(raw, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: 11,
        },
      });
      if (br.length < raw.length) {
        writeFileSync(`${fullPath}.br`, br);
      }
      const gz = gzipSync(raw, { level: 9 });
      if (gz.length < raw.length) {
        writeFileSync(`${fullPath}.gz`, gz);
      }
    }
  };
  return {
    name: "precompress-assets",
    apply: "build",
    closeBundle() {
      walk(distDir);
    },
  };
}

// Conditionally add Sentry plugin for source maps upload in CI.
function sentryPlugin() {
  const authToken = process.env.SENTRY_AUTH_TOKEN;
  const org = process.env.SENTRY_ORG;
  const project = process.env.SENTRY_PROJECT;
  if (!authToken || !org || !project) return [];
  // Dynamic import so the plugin isn't required for local dev.
  return import("@sentry/vite-plugin").then(({ sentryVitePlugin }) =>
    sentryVitePlugin({
      org,
      project,
      authToken,
      telemetry: false,
      sourcemaps: { assets: "./dist/**" },
    }),
  );
}

// https://vite.dev/config/
export default defineConfig(async () => {
  const sentry = await sentryPlugin();
  return {
    plugins: [
      // TanStack Router must be registered BEFORE @vitejs/plugin-react so the
      // generated route tree is in place when the React plugin runs.
      tanstackRouter({
        target: "react",
        autoCodeSplitting: true,
        routesDirectory: "./src/routes",
        generatedRouteTree: "./src/routeTree.gen.ts",
      }),
      react(),
      tailwindcss(),
      precompressAssetsPlugin(),
      ...(sentry ? [sentry] : []),
    ],
    resolve: {
      alias: {
        // Workspace packages — Vite reads each package's package.json `main`/`types`
        // fields directly, so these aliases just make resolution explicit.
        "@streamplace/core": resolve(import.meta.dirname, "../core/src"),
        streamplace: resolve(import.meta.dirname, "../streamplace/src"),
        // @-prefix for src/ — makes imports a bit cleaner and avoids relative path hell.
        "@": resolve(import.meta.dirname, "./src"),
      },
    },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            minSize: 20_000,
            groups: [
              {
                name: "vendor-react",
                test: /node_modules[\\/](react|react-dom|scheduler|use-sync-external-store|zustand)[\\/]/,
                priority: 30,
              },
              {
                name: "vendor-tanstack",
                test: /node_modules[\\/]@tanstack[\\/]/,
                priority: 25,
              },
              {
                name: "vendor-base-ui",
                test: /node_modules[\\/]@base-ui[\\/]/,
                minShareCount: 10,
                priority: 25,
              },
              {
                name: "vendor-i18n",
                test: /node_modules[\\/](i18next|react-i18next|i18next-fluent|@fluent)[\\/]/,
                priority: 25,
              },
              {
                name: "vendor-atproto",
                test: /(?:node_modules[\\/]@atproto[\\/](?:api|lex|xrpc|syntax)|[\\/]js[\\/]streamplace[\\/])/,
                priority: 20,
              },
            ],
          },
        },
      },
    },
    server: {
      port: 5173,
      strictPort: false,
      headers: { "Document-Isolation-Policy": "isolate-and-credentialless" },
    },
    preview: {
      port: 5173,
      headers: { "Document-Isolation-Policy": "isolate-and-credentialless" },
    },
  };
});
