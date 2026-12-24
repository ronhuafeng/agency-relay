// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
import { initializeFilters } from "../../src/console/client/submit-on-change";

let stop: AbortController;
beforeEach(() => { stop = new AbortController(); initializeFilters(stop.signal); });
afterEach(() => stop.abort());

const choose = (selector: string, value: string): void => {
  const select = document.querySelector<HTMLSelectElement>(selector)!;
  select.value = value; select.dispatchEvent(new Event("change", { bubbles: true }));
};

it("submits a marked filter once with the text beside the choice, and leaves other forms to the reader", () => {
  document.body.innerHTML = `<form data-submit-on-change><input type="search" name="q" value="files"><select name="credential"><option value="">All</option><option value="a">A</option></select></form>
    <form id="plain"><select name="other"><option value="">All</option><option value="b">B</option></select></form>`;
  // The browser navigates to a GET query itself; the form's own submission is what the page asks for.
  const submitted: Array<Record<string, FormDataEntryValue>> = [];
  for (const form of document.forms) form.addEventListener("submit", event => { event.preventDefault(); submitted.push(Object.fromEntries(new FormData(form))); });
  choose("[name=other]", "b");
  expect(submitted).toEqual([]);
  choose("[name=credential]", "a");
  expect(submitted).toEqual([{ q: "files", credential: "a" }]);
});

it("shows the choice a page was read with when it returns from the back cache", () => {
  document.body.innerHTML = '<form data-submit-on-change><select name="key"><option value="" selected>All</option><option value="a">A</option></select></form>';
  const select = document.querySelector("select")!; select.value = "a";
  window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  expect(select.value).toBe("");
});
