import type { NextConfig } from "next";

// The browser only ever talks to this Next.js server. Requests to /api/* are
// forwarded to the Express API, so the session cookie is first-party and
// SameSite=Lax works without any cross-site cookie setup.
// Note: rewrites are resolved at build time, so set API_INTERNAL_URL when building.
// On Vercel there is no API beside the app: without the variable every /api call would go
// to 127.0.0.1, which Vercel refuses (404), so the build stops instead.
// A loopback or private address is the same mistake (the local .env value copied over).
if (process.env.VERCEL) {
  const host = (() => {
    try {
      return new URL(process.env.API_INTERNAL_URL ?? "").hostname;
    } catch {
      return "";
    }
  })();
  if (!host || /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|0\.0\.0\.0)/.test(host)) {
    throw new Error(
      "On Vercel, API_INTERNAL_URL must be the public API address (for example https://docsays-api.astrylx.com), not a local one.",
    );
  }
}
const apiUrl = (process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  experimental: {
    // Next.js buffers proxied request bodies and cuts them at 10 MB by default, which
    // would break uploads (the API allows up to 50 MB). The API enforces the real limit.
    proxyClientMaxBodySize: "55mb",
  },
  // The shared package ships TypeScript source.
  transpilePackages: ["@docsays/shared"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // There is no settings page any more: the account opens as a panel from the avatar.
  async redirects() {
    return [{ source: "/settings", destination: "/ask", permanent: false }];
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
