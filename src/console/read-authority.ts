import { verifyConsoleAccess } from "../auth/authenticate";
import { HttpError } from "../errors";
import type { ConsoleRead } from "./read-recovery";

export function consoleAuthorityChanged(): HttpError {
  return new HttpError(403, "Console authority changed", "authentication_error", "console_identity_changed");
}

/** A console read is returned only while the same session identity still holds. */
export async function assertConsoleReadAuthority(request: Request, env: Env, id: string | null | undefined, email: string | null | undefined, role: string, epoch: number | undefined, currentTime: () => Date, read?: ConsoleRead): Promise<void> {
  const verify = () => verifyConsoleAccess(request, env, currentTime());
  const current = await (read ? read.readOnly("final_authority", verify) : verify());
  if (!current || current.id !== id || current.email !== email || current.role !== role || current.sessionEpoch !== epoch) {
    throw consoleAuthorityChanged();
  }
}
