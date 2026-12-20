/** The personal key commands: one address family, `P/keys`, where P is `/me` or a
 * delegated `/me/service-accounts/{service}`. The request classifier, the server
 * dispatcher, the expired-session outcome and the enhanced forms all read this table.
 * Each command answers a console form with HTML and any other caller with JSON. */
export const MEMBER_KEY_ROUTES = {
  list: {method: "GET", key: false, suffix: "", write: false},
  create: {method: "POST", key: false, suffix: "", write: true},
  "revoke-all": {method: "POST", key: false, suffix: "/revoke-all", write: true},
  rename: {method: "POST", key: true, suffix: "/rename", write: true},
  revoke: {method: "POST", key: true, suffix: "/revoke", write: true},
  replace: {method: "POST", key: true, suffix: "/replace", write: true},
  // A lookup by request identifier: POST keeps the identifier out of the address.
  receipts: {method: "POST", key: true, suffix: "/receipts", write: false}
} as const satisfies Record<string, {method: "GET" | "POST"; key: boolean; suffix: string; write: boolean}>;
export type MemberKeyOperation = keyof typeof MEMBER_KEY_ROUTES;

export interface MemberKeyCommand {
  operation: MemberKeyOperation;
  /** A command that changes keys. The enhanced form controller owns its outcome. */
  write: boolean;
  /** Raw path segments; the caller decodes them and owns the not-found answer. */
  keySegment?: string;
  serviceSegment?: string;
}

const address = /^\/me(?:\/service-accounts\/([^/]+))?\/keys(?:\/([^/]+))?(\/(?:rename|revoke|replace|receipts))?$/;

/** The member key command a request names; null when the address or method names none. */
export function memberKeyCommand(pathname: string, method: string): MemberKeyCommand | null {
  const match = address.exec(pathname);
  if (!match) return null;
  const [, serviceSegment, segment, suffix] = match;
  const bulk = segment === "revoke-all" && suffix === undefined;
  const keySegment = bulk ? undefined : segment;
  const expected = bulk ? "/revoke-all" : suffix ?? "";
  for (const [operation, route] of Object.entries(MEMBER_KEY_ROUTES)) {
    if (route.method === method && route.key === (keySegment !== undefined) && route.suffix === expected) {
      return {operation: operation as MemberKeyOperation, write: route.write, keySegment, serviceSegment};
    }
  }
  return null;
}

/** The address of a command in scope `prefix` (`/me` or the delegated service path). */
export function memberKeyAction(operation: MemberKeyOperation, prefix: string, keyId?: string): string {
  const route = MEMBER_KEY_ROUTES[operation];
  return `${prefix}/keys${route.key ? `/${encodeURIComponent(keyId ?? "")}` : ""}${route.suffix}`;
}
