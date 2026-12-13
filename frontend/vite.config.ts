import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

declare const process: {
  env: {
    FRONTEND_COVERAGE_THRESHOLD?: string;
  };
};

const coverageThreshold = Number(process.env.FRONTEND_COVERAGE_THRESHOLD ?? 85);

function modulePath(path: string) {
  return new URL(path, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
}

export default defineConfig(({ command, mode }) => {
  const isMobile = mode === "mobile";
  const isNimiDesktopBuild = command === "build" && mode === "nimi-desktop";
  return {
    ...(isMobile
      ? {
          base: "./",
          define: {
            "import.meta.env.VITE_SHINSEKAI_TARGET": JSON.stringify("mobile"),
            "import.meta.env.VITE_SHINSEKAI_STANDALONE": JSON.stringify("true"),
          },
        }
      : isNimiDesktopBuild
        ? { base: "./" }
        : {}),
    plugins: [
      react(),
      ...(mode === "nimi-desktop"
        ? [
            {
              name: "shinsekai-nimi-entry",
              transformIndexHtml: {
                order: "pre" as const,
                async handler(html: string) {
                  const { parseAppManifestV2, projectShellBootstrapFromManifest } =
                    await import("@nimiplatform/app-tools/vite");
                  const { serializeSafeJsonForScript } = await import("@nimiplatform/app-tools/web");
                  const manifest = parseAppManifestV2(
                    readFileSync(new URL("../nimi.app.yaml", import.meta.url), "utf8"),
                  );
                  return {
                    html: html.replace("/src/main.tsx", "/src/nimi-entry.tsx"),
                    tags: [
                      {
                        tag: "script",
                        attrs: { type: "application/json", id: "nimi-shell-bootstrap" },
                        injectTo: "head" as const,
                        children: serializeSafeJsonForScript(
                          projectShellBootstrapFromManifest(manifest, { carrier: "native" }),
                        ),
                      },
                    ],
                  };
                },
              },
            },
          ]
        : []),
    ],
    resolve: {
      alias: {
        "@tanstack/react-query": modulePath("./node_modules/@tanstack/react-query"),
        "lucide-react": modulePath("./node_modules/lucide-react/dist/esm/lucide-react.js"),
        react: modulePath("./node_modules/react"),
        "react-dom": modulePath("./node_modules/react-dom"),
        "react/jsx-runtime": modulePath("./node_modules/react/jsx-runtime.js"),
      },
    },
    build: {
      assetsDir: "web-assets",
      rollupOptions: {
        output: {
          manualChunks(id) {
            const moduleId = id.replace(/\\/g, "/");
            const has = (value: string) => moduleId.indexOf(value) >= 0;

            if (!has("/node_modules/")) {
              return undefined;
            }

            // Keep the 3D SDK behind the PMX adapter's lazy import.
            if (has("/typescript/")) {
              return "l2d-compiler";
            }
            if (has("/@babylonjs/") || has("/babylon-mmd/")) {
              return "mmd-vendor";
            }
            // Keep the VRM renderer behind the avatar adapter's lazy import.
            if (has("/three/") || has("/@pixiv/") || has("/three@")) {
              return "vrm-vendor";
            }

            if (
              has("/react/") ||
              has("/react-dom/") ||
              has("/react-router/") ||
              has("/react-router-dom/") ||
              has("/scheduler/")
            ) {
              return "react-vendor";
            }

            if (has("/@tanstack/")) {
              return "query-vendor";
            }

            if (has("/lucide-react/")) {
              return "icon-vendor";
            }

            return "vendor";
          },
        },
      },
    },
    server: {
      fs: {
        allow: [modulePath("."), modulePath("../assets")],
      },
      host: "127.0.0.1",
      port: 5173,
    },
    test: {
      // MMD ships extensionless ESM imports; resolve them through Vite, not Node.
      server: { deps: { inline: ["babylon-mmd"] } },
      // DOM + coverage workers otherwise saturate large Windows hosts and time out healthy tests.
      maxWorkers: 4,
      minWorkers: 1,
      environment: "jsdom",
      globals: true,
      testTimeout: 15_000,
      include: ["src/test/**/*.{test,spec}.{ts,tsx}"],
      setupFiles: "./src/test/setup.ts",
      coverage: {
        provider: "v8",
        all: true,
        include: ["src/**/*.{ts,tsx}"],
        exclude: ["src/test/**", "src/**/*.d.ts", "src/vite-env.d.ts", "src/main.tsx"],
        reporter: ["text", "html", "lcov", "json-summary"],
        reportsDirectory: "./coverage",
        thresholds: {
          lines: coverageThreshold,
          statements: coverageThreshold,
        },
      },
    },
  };
});
