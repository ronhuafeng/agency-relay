/** PWA resources for the console-session-protected dashboard host. No operator data. */
import { APP_ICON_PNG } from "./app-icons";
import { buttonVariants } from "./ui/components/button";
import { BRAND_MARK } from "./ui/console-brand";
import { CONSOLE_DOCUMENT_PATHS } from "./return-target";
import { consoleChunks, consoleClientSource, consoleClientDigest } from "./generated/console-client";
import { consolePageStyles, consoleStyles, consoleStylesDigest, consoleTheme } from "./generated/console-styles";

// Generated public code and styling have no account data. Content-addressed
// immutable URLs are distinct from no-store authenticated documents and PWA data.
const CONSOLE_STYLESHEET_PATH = `/admin/console-${consoleStylesDigest}.css`;
const CONSOLE_CLIENT_PATH = `/admin/console-${consoleClientDigest}.js`;
export function isConsoleAsset(path: string): boolean {
  return path === CONSOLE_CLIENT_PATH || path === CONSOLE_STYLESHEET_PATH
    || Object.hasOwn(consoleChunks, path) || Object.hasOwn(consolePageStyles, path);
}
export function consoleClientPath(): string { return CONSOLE_CLIENT_PATH; }
export function consoleVersionedClientResponse(path: string): Response | null {
  if (path !== CONSOLE_CLIENT_PATH && !Object.hasOwn(consoleChunks, path)) return null;
  return new Response(path === CONSOLE_CLIENT_PATH ? consoleClientSource : consoleChunks[path], {headers: {
    "Content-Type": "text/javascript; charset=utf-8",
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow"
  }});
}

export function consoleStylesheetPath(): string { return CONSOLE_STYLESHEET_PATH; }

/** Exact public CSS route; independent of console identity and private reads. */
export function consoleStylesheetResponse(path: string): Response | null {
  if (path !== CONSOLE_STYLESHEET_PATH && !Object.hasOwn(consolePageStyles, path)) return null;
  return new Response(path === CONSOLE_STYLESHEET_PATH ? consoleStyles : consolePageStyles[path], {headers: {
    "Content-Type": "text/css; charset=utf-8",
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow"
  }});
}

export const DASHBOARD_APP_PATHS = [
  "/admin/app.webmanifest", "/admin/app-worker.js",
  "/admin/app-icon-192.png", "/admin/app-icon-512.png"
] as const;

export function isDashboardAppPath(path: string): boolean {
  return DASHBOARD_APP_PATHS.some((candidate) => candidate === path);
}

const OFFLINE_HTML = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark"><meta name="robots" content="noindex,nofollow">
<title>无法连接 · Agency Relay</title>
<style>${consoleStyles}</style>
</head><body><main class="gate" data-offline-page="transport"><div class="gate-panel"><span class="brand"><span class="brand-mark" aria-hidden="true">${BRAND_MARK}</span><strong>Agency Relay</strong></span>
<div class="gate-body"><div class="gate-question"><h1>无法连接 Agency Relay</h1>
<p>请检查网络，然后再试一次。这个画面不能显示当前账号和访问状态，也没有排队任何操作。</p></div>
<div class="gate-actions"><a class="${buttonVariants()}" data-slot="button" data-variant="default" data-size="default" href="">重试这个页面</a><a class="${buttonVariants()}" data-slot="button" data-variant="outline" data-size="default" href="/">打开首页</a></div>
</div></div></main></body></html>`;

/** Network-only GET navigation. No cache, mutation interception, or update reload. */
export function dashboardAppWorkerSource(): string {
  return `self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
self.addEventListener("fetch",event=>{
  const request=event.request;
  const url=new URL(request.url);
  if(request.method!=="GET"||request.mode!=="navigate"||url.origin!==self.location.origin||!${JSON.stringify(CONSOLE_DOCUMENT_PATHS)}.includes(url.pathname))return;
  event.respondWith(fetch(request).catch(()=>new Response(${JSON.stringify(OFFLINE_HTML)},{status:503,headers:{
    "Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
    "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options":"nosniff"
  }})));
});`;
}

export function dashboardAppResponse(path: string): Response | null {
  if (!isDashboardAppPath(path)) return null;
  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow"
  });
  if (path === "/admin/app.webmanifest") {
    headers.set("Content-Type", "application/manifest+json");
    return new Response(JSON.stringify({
      id: "/", name: "Agency Relay", short_name: "Relay", lang: "zh-CN",
      description: "管理我的密钥、用量与客户端配置。",
      start_url: "/", scope: "/", display: "standalone",
      background_color: consoleTheme.light.background, theme_color: consoleTheme.light.card,
      icons: [192, 512].map((size) => ({
        src: `/admin/app-icon-${size}.png`, sizes: `${size}x${size}`,
        type: "image/png", purpose: "any maskable"
      }))
    }), { headers });
  }
  if (path === "/admin/app-worker.js") {
    headers.set("Content-Type", "text/javascript; charset=utf-8");
    headers.set("Service-Worker-Allowed", "/");
    return new Response(dashboardAppWorkerSource(), { headers });
  }
  headers.set("Content-Type", "image/png");
  const encoded = path === "/admin/app-icon-192.png" ? APP_ICON_PNG[192] : APP_ICON_PNG[512];
  return new Response(Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)), { headers });
}
