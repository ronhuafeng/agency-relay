/** A subtotal of the usage ledger opens into its records and closes over them. The style sheet shows them by the
 * toggle's own state, and all of them where no script runs. */
export function initializeUsageGroups(): void {
  document.addEventListener("click", event => {
    const toggle = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-usage-toggle]") : null;
    if (!toggle) return;
    toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
    // A group left as the reader set it is not replaced by a background read.
    toggle.closest("[data-usage-group]")?.toggleAttribute("data-toggled");
  });
}
