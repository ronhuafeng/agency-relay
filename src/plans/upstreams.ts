/**
 * Fixed upstream origins and egresses. Each Execution Plan names exactly one;
 * there is no runtime selection, fallback or credential failover between them.
 * Kept free of the plan catalog so the console client can name upstreams
 * without bundling every Execution Plan.
 */
export const UPSTREAMS = {
  chatgpt: { id: "chatgpt", label: "ChatGPT", origin: "https://chatgpt.com" },
  openai: { id: "openai", label: "OpenAI", origin: "https://api.openai.com" },
  chatgpt_api: { id: "chatgpt_api", label: "ChatGPT API", origin: "https://api.chatgpt.com" },
  codex_cloud: { id: "codex_cloud", label: "Codex Cloud", origin: "https://codex-cloud-backend.chatgpt.com" },
  grok_cli: { id: "grok_cli", label: "Grok", origin: "https://cli-chat-proxy.grok.com" },
  xai: { id: "xai", label: "xAI", origin: "https://api.x.ai" }
} as const;
export type UpstreamId = keyof typeof UPSTREAMS;

/**
 * How a request leaves Agency Relay; `src/egress/transport.ts` implements both.
 * - proxy: through the egress proxy, for an origin that rejects requests originating from
 *   Cloudflare. HTTP only, and only to an origin the egress protocol lists.
 * - direct: a fetch or WebSocket from the Worker to the origin.
 */
export type UpstreamEgress = "proxy" | "direct";

export interface UpstreamTarget {
  readonly id: UpstreamId;
  readonly egress: UpstreamEgress;
  /**
   * Upstream path template. `{name}` segments take the value of the same-named
   * segment in the plan's canonical path.
   */
  readonly path: string;
}
