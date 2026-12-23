import { asRecord as record } from "../records";
import type { AppDependencies } from "../types";
import { canonicalMailbox } from "./mailbox";
import { organizationDomain } from "./principal";

/** Feishu OAuth: the code exchange and the organization identity it yields. */
const AUTHORIZE_URL = "https://accounts.feishu.cn/open-apis/authen/v1/authorize";
const TOKEN_URL = "https://accounts.feishu.cn/oauth/v3/token";
const USER_INFO_URL = "https://open.feishu.cn/open-apis/authen/v1/user_info";
const SCOPE = "contact:user.email:readonly contact:user.employee:readonly";

interface FeishuConfig {
  appId: string;
  secret: string;
  domain: string;
}

interface FeishuProfile {
  email: unknown;
  enterprise: unknown;
  tenant: unknown;
}

export function feishuConfig(env: Env): FeishuConfig | null {
  const appId = env.FEISHU_APP_ID?.trim();
  const secret = env.FEISHU_APP_SECRET?.trim();
  const domain = organizationDomain(env);
  if (!appId || !secret || !domain) {
    return null;
  }
  return { appId, secret, domain };
}

export function feishuAuthorizeUrl(config: FeishuConfig, redirectUri: string, state: string): string {
  const authorize = new URL(AUTHORIZE_URL);
  authorize.searchParams.set("client_id", config.appId);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("redirect_uri", redirectUri);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("scope", SCOPE);
  return authorize.toString();
}

export async function exchangeFeishuCode(
  deps: AppDependencies,
  config: FeishuConfig,
  code: string,
  redirect: string
): Promise<string> {
  const response = await deps.fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: config.appId,
      client_secret: config.secret,
      code,
      redirect_uri: redirect
    })
  });
  const body = await readJson(response);
  const token = accessToken(body);
  if (!response.ok || !token) throw new Error("Feishu token exchange failed");
  return token;
}

export async function readFeishuProfile(deps: AppDependencies, accessTokenValue: string): Promise<FeishuProfile> {
  const response = await deps.fetch(USER_INFO_URL, {
    headers: { Authorization: `Bearer ${accessTokenValue}`, Accept: "application/json" }
  });
  const body = await readJson(response);
  const data = record(body) && record(record(body)?.data) ? record(record(body)?.data) : record(body);
  if (!response.ok || !data || (typeof record(body)?.code === "number" && record(body)?.code !== 0)) {
    throw new Error("Feishu profile read failed");
  }
  return {
    email: data.email,
    enterprise: data.enterprise_email,
    tenant: data.tenant_key
  };
}

/** Whether Feishu returned a tenant and at least one mailbox to check. */
export function feishuIdentityComplete(profile: FeishuProfile): boolean {
  return nonEmpty(profile.tenant) && (canonicalMailbox(profile.enterprise) !== null || canonicalMailbox(profile.email) !== null);
}

/** The profile's mailbox in the organization domain, preferring the enterprise mailbox. */
export function organizationMailbox(profile: FeishuProfile, domain: string): string | null {
  return acceptedMailbox(profile.enterprise, domain) ?? acceptedMailbox(profile.email, domain);
}

function acceptedMailbox(value: unknown, domain: string): string | null {
  const email = canonicalMailbox(value);
  if (!email) return null;
  return email.slice(email.lastIndexOf("@") + 1) === domain ? email : null;
}

function accessToken(body: unknown): string | null {
  const root = record(body);
  if (!root || typeof root.error === "string") return null;
  if (typeof root.code === "number" && root.code !== 0) return null;
  if (typeof root.access_token === "string" && root.access_token) return root.access_token;
  const data = record(root.data);
  return typeof data?.access_token === "string" && data.access_token ? data.access_token : null;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
