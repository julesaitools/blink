import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// Strict CSP in production: the app may only talk to its own origin. This is also how we
// guarantee there are no third-party requests (fonts, CDNs, analytics) at runtime.
const csp: Plugin = {
  name: "blink-csp",
  apply: "build",
  transformIndexHtml(html) {
    const policy = [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "worker-src 'self' blob:",
      "img-src 'self' blob: data:",
      "media-src 'self' blob: mediastream:",
      "style-src 'self' 'unsafe-inline'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join("; ");
    return html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
  },
};

export default defineConfig({
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  worker: { format: "es" },
  build: { target: "es2022", assetsInlineLimit: 0 },
  optimizeDeps: { exclude: ["zxing-wasm"] },
  plugins: [
    // `BLINK_HTTPS=1 npm run preview` serves over HTTPS with a self-signed certificate so an
    // iPhone on the same Wi-Fi can open the camera (for local testing without GitHub Pages).
    ...(process.env.BLINK_HTTPS ? [basicSsl()] : []),
    csp,
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "script",
      includeAssets: ["icon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "blink",
        short_name: "blink",
        description: "Move files and messages between devices using light. Works offline.",
        theme_color: "#5b5bf0",
        background_color: "#f5f5f7",
        display: "standalone",
        orientation: "any",
        start_url: "./",
        scope: "./",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,wasm,svg,png,webmanifest}"],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: "index.html",
        cleanupOutdatedCaches: true,
      },
    }),
  ],
});
