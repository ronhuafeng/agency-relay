import { PROVIDER_RELAY_PROFILES } from "../plans/execution-plans";

const codexProfile = PROVIDER_RELAY_PROFILES.codex;
const grokProfile = PROVIDER_RELAY_PROFILES.grok;
const xaiProfile = PROVIDER_RELAY_PROFILES.xai;

export const PRODUCT_ACCESS = {
  codex: {
    id: codexProfile.id,
    label: "Codex",
    service: "Codex",
    grant: codexProfile.surfaceGrant
  },
  grok: {
    id: grokProfile.id,
    label: "Grok",
    service: "Grok",
    grant: grokProfile.surfaceGrant
  },
  xai: {
    id: xaiProfile.id,
    label: "xAI API",
    service: "xAI",
    grant: xaiProfile.surfaceGrant
  }
} as const;

export type ProductAccessId = keyof typeof PRODUCT_ACCESS;

/** A service's short name (`xAI`, where the client is `xAI API`); an unknown id reads as itself. */
export function serviceLabel(id: string): string {
  return Object.hasOwn(PRODUCT_ACCESS, id) ? PRODUCT_ACCESS[id as ProductAccessId].service : id;
}

export interface ClientSetupFile {
  client: ProductAccessId;
  clientLabel: string;
  filename: string;
  installTarget: string;
  content: string;
}

export const CLIENT_SETUP_TOKEN_PLACEHOLDER = "__AGENCY_RELAY_KEY__";

// Codex emits the ChatGPT-backend realtime JSON body only when base_url contains `/backend-api`.
// The name below is not "OpenAI", and experimental_bearer_token is how Agency Relay
// keys authenticate. Those two facts keep some first-party Codex gates closed.
const CODEX_BASE_URL = `https://${codexProfile.hostname}/backend-api/codex`;
const GROK_BASE_URL = `https://${grokProfile.hostname}/v1`;
const XAI_BASE_URL = `https://${xaiProfile.hostname}/v1`;

const CODEX_HEADER = `# Agency Relay Codex CLI 安装
# 地址：${CODEX_BASE_URL}
# 密钥只在这个文件里。不要分享。
# 如果不能使用：请管理员在控制台「上游连接」检查 ChatGPT 连接。
# 实时语音控制连接也使用 Agency Relay。
`;

const GROK_HEADER = `# Agency Relay Grok Build 安装
# 地址：${GROK_BASE_URL}
# 密钥只在这个文件里。不要分享。
# 如果不能使用：请管理员在控制台「上游连接」检查 Grok 连接。
`;

const XAI_HEADER = `# Agency Relay xAI API 安装
# 这是环境变量片段，不是可执行脚本。
# 把 XAI_BASE_URL 填到客户端的接口地址。客户端不会自动读取这个变量。
# 密钥只在这个文件里。不要分享。
# 如果不能使用：请管理员在控制台「上游连接」检查 Grok 连接。xAI 使用这个 Grok 连接，不是单独的 xAI 凭据。
`;

export function productAccessFromScopes(scopes: readonly string[]): Record<ProductAccessId, boolean> {
  const granted = new Set(scopes);
  return Object.fromEntries((Object.keys(PRODUCT_ACCESS) as ProductAccessId[]).map(id => [id, granted.has(PRODUCT_ACCESS[id].grant)])) as Record<ProductAccessId, boolean>;
}

/** The client name of a product, by its id or its surface grant. */
export function productLabel(product: string): string | undefined {
  const id = product.startsWith("surface:") ? product.slice("surface:".length) : product;
  return Object.hasOwn(PRODUCT_ACCESS, id) ? PRODUCT_ACCESS[id as ProductAccessId].label : undefined;
}

export function productAccessLabels(scopes: readonly string[]): string[] {
  const access = productAccessFromScopes(scopes);
  return (Object.keys(PRODUCT_ACCESS) as ProductAccessId[])
    .filter((id) => access[id])
    .map((id) => PRODUCT_ACCESS[id].label);
}

/**
 * Server-side setup files exist only while newly issued plaintext is available.
 * Browser-local templates can also use a key the user already holds; Agency Relay stores
 * only a keyed hash and cannot recover the old plaintext.
 */
export function buildClientSetupFiles(input: {
  token: string;
  scopes: readonly string[];
  models?: { readonly codex?: string; readonly grok?: string };
}): ClientSetupFile[] {
  const access = productAccessFromScopes(input.scopes);
  const token = tomlString(input.token);
  const codexModel = clientModel(input.models?.codex, "gpt-6.2-sol");
  const grokModel = clientModel(input.models?.grok, "grok-4.7");
  const files: ClientSetupFile[] = [];

  if (access.codex) {
    files.push({
      client: "codex",
      clientLabel: "Codex CLI",
      filename: "codex-config.toml",
      installTarget: "~/.codex/config.toml",
      content: `${CODEX_HEADER}
model = ${tomlString(codexModel)}
model_provider = "agency_relay"
experimental_realtime_ws_base_url = "wss://${codexProfile.hostname}/v1"

[model_providers.agency_relay]
name = "Agency Relay Codex"
base_url = "${CODEX_BASE_URL}"
model_catalog_url = "${CODEX_BASE_URL}/models"
wire_api = "responses"
experimental_bearer_token = ${token}
capabilities.remote_compaction = "v2"
`
    });
  }

  if (access.grok) {
    files.push({
      client: "grok",
      clientLabel: "Grok Build",
      filename: "grok-config.toml",
      installTarget: "~/.grok/config.toml",
      content: `${GROK_HEADER}
[endpoints]
xai_api_base_url = "${GROK_BASE_URL}"

[models]
default = "agency-grok"

[model.agency-grok]
model = ${tomlString(grokModel)}
base_url = "${GROK_BASE_URL}"
name = "Agency Relay Grok"
description = "通过 Agency Relay 使用 Grok"
api_backend = "responses"
api_key = ${token}
`
    });
  }

  if (access.xai) {
    files.push({
      client: "xai",
      clientLabel: "xAI API",
      filename: "xai-api.env",
      installTarget: "项目环境。在客户端中填写接口地址。",
      content: `${XAI_HEADER}
XAI_BASE_URL=${tomlString(XAI_BASE_URL)}
XAI_API_KEY=${token}
`
    });
  }

  return files;
}

export function buildClientSetupTemplates(): ClientSetupFile[] {
  return buildClientSetupFiles({
    token: CLIENT_SETUP_TOKEN_PLACEHOLDER,
    scopes: Object.values(PRODUCT_ACCESS).map((access) => access.grant)
  });
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function clientModel(value: string | undefined, fallback: string): string {
  const model = value ?? fallback;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(model)) {
    throw new Error("Invalid client setup model");
  }
  return model;
}
