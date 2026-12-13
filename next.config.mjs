/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.OPEN_OVERSKILL_BUILD_DIR || ".next",
  async headers() {
    return ["/admin", "/api/operator", "/workspace"].map(source => ({source, headers: [
      {key:"Content-Security-Policy", value:"frame-ancestors 'none'"},
      {key:"X-Frame-Options", value:"DENY"},
      {key:"Referrer-Policy", value:"no-referrer"},
    ]}));
  },
  outputFileTracingRoot: process.cwd(),
  reactStrictMode: true,
  typescript: { ignoreBuildErrors: false },
};

export default nextConfig;
