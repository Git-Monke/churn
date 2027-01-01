import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// The dev API listens on 4001 by default (see the backend `dev` script) so a
// local docker-compose stack, whose dashboard container publishes 4000 on the
// host network, can keep running alongside `npm run dev`. Set `PORT` to point
// both the backend and this proxy somewhere else; production keeps using 4000.
const apiPort = process.env.PORT?.trim() || "4001";

// Emits .br and .gz sidecars so the backend can serve pre-compressed JS/CSS via
// @fastify/static's preCompressed option without runtime CPU cost or a plugin dep.
function precompressAssets(): Plugin {
  let assetsDir = "";
  return {
    name: "churn-precompress-assets",
    apply: "build",
    configResolved(config) {
      assetsDir = path.join(path.resolve(config.root, config.build.outDir), "assets");
    },
    writeBundle() {
      for (const file of readdirSync(assetsDir)) {
        if (!/\.(js|css)$/.test(file)) continue;
        const full = path.join(assetsDir, file);
        const body = readFileSync(full);
        writeFileSync(
          `${full}.br`,
          brotliCompressSync(body, {
            params: { [constants.BROTLI_PARAM_QUALITY]: 9 },
          }),
        );
        writeFileSync(`${full}.gz`, gzipSync(body));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), precompressAssets()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    // Bind all interfaces so the dev UI is reachable from the LAN (and the
    // tailnet). Override with `--host 127.0.0.1` for a loopback-only session.
    host: true,
    port: 5173,
    // Passkeys need a secure origin with a real hostname, so remote sessions
    // reach this server through `tailscale serve` (https://<machine>.ts.net).
    allowedHosts: [".ts.net"],
    proxy: {
      // Preserve the browser's Host header so the backend's same-origin CSRF
      // check sees the Vite dev origin instead of the API target.
      "/api": { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false },
    },
  },
});
