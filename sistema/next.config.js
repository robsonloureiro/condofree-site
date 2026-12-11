/** @type {import('next').NextConfig} */

// CSP: o app só carrega recursos da própria origem. Imagens também podem
// ser data URI (logo e fundo do login são embutidos) e blob: (prévia de
// arquivo no navegador). `script-src`/`style-src` precisam de
// 'unsafe-inline' porque o Next.js (App Router) injeta scripts inline do
// payload RSC e estilos inline — sem isso o painel não hidrata. Não há
// fonte externa: sem Google Fonts, sem Pexels, sem CDN no app.
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const nextConfig = {
  reactStrictMode: true,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};
module.exports = nextConfig;
