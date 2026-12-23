const MAILBOX = /^[^\s@]+@[^\s@]+$/;

/**
 * Organization login identity: trim and lowercase only.
 * Plus-tags, dots, and subject claims are not aliases.
 */
export function canonicalMailbox(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (!MAILBOX.test(email) || /[\u0000-\u001f\u007f]/.test(email)) return null;
  return email;
}
