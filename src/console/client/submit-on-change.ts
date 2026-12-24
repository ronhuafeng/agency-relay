/** A filter form marked `data-submit-on-change` applies as soon as one of its choices is made. A page restored
 * from the back cache shows the choice it was read with. */
export function initializeFilters(signal?: AbortSignal): void {
  document.addEventListener("change", event => {
    const form = event.target instanceof HTMLSelectElement ? event.target.form : null;
    if (form?.matches("[data-submit-on-change]")) form.requestSubmit();
  }, { signal });
  window.addEventListener("pageshow", event => {
    if (event.persisted) for (const form of document.querySelectorAll<HTMLFormElement>("[data-submit-on-change]")) form.reset();
  }, { signal });
}
