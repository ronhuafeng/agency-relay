/** @vitest-environment jsdom */
import { afterEach, expect, it } from "vitest";
import { initializeCredentialWorkspace } from "../../src/console/client/credential-workspace";

// The migration form's own rule: nothing is chosen beforehand, and an empty choice never reaches the confirmation.

const form = () => document.querySelector("form")!;
const choices = () => [...document.querySelectorAll<HTMLInputElement>("input[data-migration-choice]")];
const all = () => document.querySelector<HTMLInputElement>("[data-migration-all] input")!;
const set = (input: HTMLInputElement, checked: boolean) => { input.checked = checked; input.dispatchEvent(new Event("change", { bubbles: true })); };

afterEach(() => { document.body.innerHTML = ""; });

it("refuses an empty choice in the browser and keeps 全选 in step with the choices", () => {
  document.body.innerHTML = `<form data-action="credential-migrate"><label data-migration-all hidden><input type="checkbox">全选</label>
    <input type="checkbox" name="key_ids" value="a" data-migration-choice="a"><input type="checkbox" name="default_surfaces" value="codex" data-migration-choice="codex"></form>`;
  initializeCredentialWorkspace(document);
  expect(document.querySelector<HTMLElement>("[data-migration-all]")!.hidden).toBe(false);
  expect(choices().map(choice => choice.checked)).toEqual([false, false]);
  expect(form().checkValidity()).toBe(false);
  set(choices()[1]!, true);
  expect([form().checkValidity(), all().checked, all().indeterminate]).toEqual([true, false, true]);
  set(all(), true);
  expect([...new FormData(form()).entries()]).toEqual([["key_ids", "a"], ["default_surfaces", "codex"]]);
  expect(all().indeterminate).toBe(false);
  set(all(), false);
  expect(choices().map(choice => choice.checked)).toEqual([false, false]);
  expect(form().checkValidity()).toBe(false);
});
