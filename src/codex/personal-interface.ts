/** Operations admitted by the documented hosted ChatGPT plan HTTP interface. */
export function personalCodexOperation(planId?: string): "models" | "responses" | null {
  if (planId === "codex.models") return "models";
  if (planId === "codex.responses") return "responses";
  return null;
}
