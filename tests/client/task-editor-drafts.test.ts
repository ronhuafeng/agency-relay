/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { createDrafts, type Drafts } from "../../src/console/client/drafts";
import { TaskEditorView, type TaskEditorControl } from "../../src/console/ui/task-editor";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {configurable: true, value: true});
let root: Root | null = null; let drafts: Drafts | null = null;
afterEach(async () => {await act(() => root?.unmount()); root = null; drafts?.dispose(); drafts = null; document.body.replaceChildren();});
const control = (person: string): TaskEditorControl => ({id:`email-${person}`, label:"更改登录邮箱", action:`/admin/ui/users/${person}/email`, submitLabel:"迁移邮箱", fields:[{name:"email",label:"新的组织邮箱",type:"email",value:""}], hidden:{confirm:"1",return:`/admin?view=people&person=${person}`}, draftKind:"person", draftScope:person});
const render = (person: string) => {document.body.innerHTML = renderToStaticMarkup(createElement(TaskEditorView, {control:control(person)}));};

it("retains only safe email input for its exact task while keeping island IDs separate", () => {
  render("other"); drafts = createDrafts(); drafts.restore(document);
  const form = document.querySelector("form")!;
  expect(form.getAttribute("autocomplete")).toBe("off");
  expect(form.dataset.dashboardDraft).toBe("person"); expect(form.dataset.draftScope).toBe("other");
  const email = form.querySelector<HTMLInputElement>('[name="email"]')!; email.value = "unfinished@example.test";
  email.dispatchEvent(new Event("input", {bubbles:true}));
  expect(form.querySelector('[data-draft-state]:not([hidden])')).not.toBeNull();
  render("another"); drafts.restore(document); expect(document.querySelector<HTMLInputElement>('[name="email"]')!.value).toBe("");
  render("other"); drafts.restore(document); expect(document.querySelector<HTMLInputElement>('[name="email"]')!.value).toBe("unfinished@example.test");
  document.querySelector<HTMLButtonElement>('[data-discard-draft]')!.click();
  expect(document.querySelector<HTMLInputElement>('[name="email"]')!.value).toBe("");
  expect(document.querySelector<HTMLInputElement>('[name="confirm"]')!.value).toBe("1");
});

it("cancels a mounted editor back to its visible trigger while preserving input", async () => {
  const mount = document.createElement("div"); document.body.append(mount); root = createRoot(mount);
  await act(() => root!.render(createElement(TaskEditorView, {control:control("other")})));
  const trigger = mount.querySelector<HTMLElement>('summary')!;
  await act(() => trigger.click());
  const email = mount.querySelector<HTMLInputElement>('[name="email"]')!; email.value = "unfinished@example.test";
  const cancel = Array.from(mount.querySelectorAll<HTMLButtonElement>("button")).find(button=>button.textContent === "取消")!;
  cancel.focus(); await act(() => cancel.click());
  expect(document.activeElement).toBe(trigger); expect(mount.querySelector("details")!.open).toBe(false);
  await act(() => trigger.click()); expect(email.value).toBe("unfinished@example.test");
});

it("makes a restored email task visible and labels a retained draft after cancellation", async () => {
  let mount = document.createElement("div"); document.body.append(mount); root = createRoot(mount);
  await act(() => root!.render(createElement(TaskEditorView, {control:control("other")})));
  drafts = createDrafts(); drafts.restore(document);
  await act(() => mount.querySelector<HTMLElement>('summary')!.click());
  const email = mount.querySelector<HTMLInputElement>('[name="email"]')!;
  await act(async () => {email.value = "unfinished@example.test"; email.dispatchEvent(new Event("input",{bubbles:true})); await Promise.resolve();});
  await act(() => Array.from(mount.querySelectorAll<HTMLButtonElement>("button")).find(button=>button.textContent === "取消")!.click());
  expect(mount.querySelector('[data-task-draft-indicator]')?.getAttribute("role")).toBe("status");
  await act(() => root!.unmount());
  document.body.replaceChildren(); mount = document.createElement("div"); document.body.append(mount); root = createRoot(mount);
  await act(() => root!.render(createElement(TaskEditorView, {control:control("other")})));
  await act(async () => {drafts!.restore(document); await Promise.resolve();});
  expect(mount.querySelector('details')!.open).toBe(true);
  expect(mount.querySelector<HTMLInputElement>('[name="email"]')!.value).toBe("unfinished@example.test");
  expect(mount.querySelector('form')!.isConnected).toBe(true);
  await act(async () => {mount.querySelector<HTMLButtonElement>('[data-discard-draft]')!.click(); await Promise.resolve();});
  expect(mount.querySelector<HTMLInputElement>('[name="email"]')!.value).toBe("");
  await act(() => Array.from(mount.querySelectorAll<HTMLButtonElement>("button")).find(button=>button.textContent === "取消")!.click());
  expect(mount.querySelector('[data-task-draft-indicator]')).toBeNull();
});

// A task whose input is not kept across pages still holds it after 取消, so the closed row must say so.
it("marks kept input on a closed task that has no stored draft, and clears the mark when it is typed back", async () => {
  const mount = document.createElement("div"); document.body.append(mount); root = createRoot(mount);
  const rename: TaskEditorControl = {id:"rename", label:"重命名", action:"/me/keys/key/rename", submitLabel:"保存名称", fields:[{name:"name",label:"密钥名称",value:"Laptop"}], hidden:{}};
  await act(() => root!.render(createElement(TaskEditorView, {control:rename})));
  const name = mount.querySelector<HTMLInputElement>('[name="name"]')!;
  const type = (value: string) => act(() => {name.value = value; name.dispatchEvent(new Event("input", {bubbles:true}));});
  await type("Desktop"); expect(mount.querySelector("[data-task-draft-indicator]")).not.toBeNull();
  await type("Laptop"); expect(mount.querySelector("[data-task-draft-indicator]")).toBeNull();
});

// A paused connection is selected but disabled, and form data leaves it out: restoring it is not a change.
it("does not mark or open a task whose restored choice is its disabled current value", async () => {
  const mount = document.createElement("div"); document.body.append(mount); root = createRoot(mount);
  const binding: TaskEditorControl = {id:"binding", label:"更改", action:"/admin/ui/keys/key/credential-bindings/codex", submitLabel:"使用这个连接", fields:[], hidden:{},
    select:{id:"select", name:"credential_id", label:"连接", required:true, value:"paused", options:[{value:"paused",label:"Paused",disabled:true},{value:"ready",label:"Ready",disabled:false}]}};
  await act(() => root!.render(createElement(TaskEditorView, {control:binding})));
  await act(() => {mount.querySelector("form")!.dispatchEvent(new Event("console:restore"));});
  expect(mount.querySelector("details")!.open).toBe(false);
  expect(mount.querySelector("[data-task-draft-indicator]")).toBeNull();
});

// Accept a native disclosure opened before scripting; reject hydration collapsing
// it or discarding its input. Styling/primitive changes may preserve this contract.
it("keeps native disclosure and input state through hydration", async () => {
  const mount = document.createElement("div"); document.body.append(mount);
  mount.innerHTML = renderToStaticMarkup(createElement(TaskEditorView, {control:control("other")}));
  const disclosure = mount.querySelector("details")!;
  expect(disclosure.open).toBe(false);
  mount.querySelector<HTMLElement>("summary")!.click();
  expect(disclosure.open).toBe(true);
  const email = mount.querySelector<HTMLInputElement>('[name="email"]')!;
  email.value = "before-hydration@example.test";
  await act(() => {root = hydrateRoot(mount, createElement(TaskEditorView, {control:control("other")}));});
  expect(disclosure.open).toBe(true);
  expect(email.value).toBe("before-hydration@example.test");
  const cancel = Array.from(mount.querySelectorAll<HTMLButtonElement>("button")).find(button=>button.textContent === "取消")!;
  await act(() => cancel.click());
  expect(disclosure.open).toBe(false);
  expect(document.activeElement).toBe(mount.querySelector("summary"));
});
