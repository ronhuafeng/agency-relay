/**
 * How a request leaves Agency Relay; `src/egress/transport.ts` implements both.
 * - proxy: through the egress proxy, for an origin that rejects requests originating from Cloudflare.
 * - direct: a fetch or WebSocket from the Worker to the origin.
 */
export type UpstreamEgress = "proxy" | "direct";

/**
 * The upstream origins and the default egress policy: one row per origin says how its HTTP requests
 * leave Agency Relay. This table is the only place an egress is chosen; Execution Plans name an
 * upstream and never an egress, and nothing falls back from one egress to the other.
 * Kept free of the plan catalog so the console client can name upstreams without bundling every plan.
 */
export const UPSTREAMS = {
  chatgpt: { id: "chatgpt", label: "ChatGPT", origin: "https://chatgpt.com", egress: "proxy" },
  openai: { id: "openai", label: "OpenAI", origin: "https://api.openai.com", egress: "direct" },
  chatgpt_api: { id: "chatgpt_api", label: "ChatGPT API", origin: "https://api.chatgpt.com", egress: "direct" },
  codex_cloud: { id: "codex_cloud", label: "Codex Cloud", origin: "https://codex-cloud-backend.chatgpt.com", egress: "direct" },
  grok_cli: { id: "grok_cli", label: "Grok", origin: "https://cli-chat-proxy.grok.com", egress: "direct" },
  xai: { id: "xai", label: "xAI", origin: "https://api.x.ai", egress: "direct" }
} as const satisfies Record<string, { id: string; label: string; origin: string; egress: UpstreamEgress }>;
export type UpstreamId = keyof typeof UPSTREAMS;

/** The egress for one request. The proxy carries HTTP only, so a WebSocket always leaves directly. */
export function upstreamEgress(id: UpstreamId, upgrade?: "websocket"): UpstreamEgress {
  return upgrade ? "direct" : UPSTREAMS[id].egress;
}

export interface UpstreamTarget {
  readonly id: UpstreamId;
  /**
   * Upstream path template. `{name}` segments take the value of the same-named
   * segment in the plan's canonical path.
   */
  readonly path: string;
}
