/** One limit ChatGPT reports: `name` is null for the plan's own windows. */
export interface PersonalAllowanceWindow { name: string | null; seconds: number | null; remainingPercent: number; resetsInSeconds: number | null; resetsAt: number | null }
/** `state` is why the plan cannot be used now, as ChatGPT reports it: a used-up limit, or use not allowed at all. */
export interface PersonalAllowance { plan: string | null; state: "limit_reached" | "not_allowed" | null; windows: PersonalAllowanceWindow[] }
