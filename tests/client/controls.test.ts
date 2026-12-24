/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { renderToString } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { MemberKeyForm, CreditPolicyForm } from "../../src/console/ui/forms";
import { Button } from "../../src/console/ui/components/button";
import { DashLink } from "../../src/console/ui/chrome";
import { UsageComparison, type UsageSeries } from "../../src/console/ui/usage-comparison";
import { element } from "../support/browser-dom";
vi.stubGlobal("ResizeObserver", class { observe(): void {} unobserve(): void {} disconnect(): void {} });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {configurable: true, value: true});
let root: Root | null = null;
afterEach(async () => {await act(() => {root?.unmount();}); root = null; vi.restoreAllMocks();});
const model = {action: "/me/keys", returnHref: "/admin?area=me&view=keys", surfaces: [{name: "surfaces", value: "codex", label: "Codex", disabled: false, checked: false, reason: null}], expiry: {id: "expiry", name: "expires_at", label: "有效期", required: false, value: "", options: [{value: "", label: "90 天", disabled: false}]}, cancelHref: null};
describe("typed console controls", () => {
  it("preserves native link behavior and focus through a composed button", async () => {
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(element("#root", HTMLElement));
    const activate = vi.fn((event: {preventDefault(): void}) => event.preventDefault()); const ref = {current: null};
    await act(() => {root?.render(createElement(Button, {asChild: true}, createElement(DashLink, {href: "/admin?view=people", ref, onClick: activate, "aria-label": "打开人员"}, "人员")));});
    const link = element("a", HTMLAnchorElement);
    expect(ref.current).toBe(link); expect(link.getAttribute("href")).toBe("/admin?view=people");
    expect(link.getAttribute("data-slot")).toBe("button"); expect(link.getAttribute("aria-label")).toBe("打开人员");
    link.focus(); expect(document.activeElement).toBe(link); await act(() => link.click()); expect(activate).toHaveBeenCalledOnce();
  });
  it("keeps functional native form values before enhancement", () => {
    document.body.innerHTML = renderToString(createElement(MemberKeyForm, {model})); const checkbox = element('input[type=checkbox]', HTMLInputElement); checkbox.checked = true;
    const data = new FormData(element("form", HTMLFormElement)); expect(data.getAll("surfaces")).toEqual(["codex"]); expect(data.get("expires_at")).toBe(""); expect(element("select", HTMLSelectElement).getAttribute("aria-hidden")).toBe(null);
  });
  it("enhances the checkbox with an accessible Radix control and submits one value", async () => {
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(element("#root", HTMLElement)); await act(() => {root?.render(createElement(MemberKeyForm, {model}));});
    const checkbox = element('[role=checkbox]', HTMLButtonElement); expect(checkbox.getAttribute("aria-label")).toBe("Codex"); await act(() => checkbox.click());
    expect(new FormData(element("form", HTMLFormElement)).getAll("surfaces")).toEqual(["codex"]);
  });
  it("restores the displayed checkbox and its submitted value together", async () => {
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(element("#root", HTMLElement)); await act(() => {root?.render(createElement(MemberKeyForm, {model}));});
    const form = element("form", HTMLFormElement);
    element('input[name=surfaces]', HTMLInputElement).checked = true;
    await act(() => form.dispatchEvent(new Event("console:restore")));
    expect(element('[role=checkbox]', HTMLButtonElement).getAttribute("aria-checked")).toBe("true");
    expect(new FormData(form).getAll("surfaces")).toEqual(["codex"]);
  });
  it("restores a credit mode with its allowance visibility and form semantics", async () => {
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(element("#root", HTMLElement));
    await act(() => {root?.render(createElement(CreditPolicyForm, {control: {id: "credit-preview", action: "/admin/ui/credits/test/codex", source: "personal", mode: "limited", monthlyAllowance: "25", clientLabel: "Codex", personId: "preview", personLabel: "preview@example.test"}}));});
    const form = element("form:has(select[name=mode])", HTMLFormElement); const mode = element('select[name=mode]', HTMLSelectElement); const amount = element('input[name=monthly_allowance]', HTMLInputElement);
    mode.value = "unlimited"; await act(() => form.dispatchEvent(new Event("console:restore")));
    expect(amount.disabled).toBe(true); expect(new FormData(form).get("monthly_allowance")).toBe(null);
    mode.value = "limited"; await act(() => form.dispatchEvent(new Event("console:restore")));
    expect(amount.disabled).toBe(false); expect(new FormData(form).get("monthly_allowance")).toBe("25");
  });
  it("confirms the allowance being saved against the current one, with only that choice's effect", async () => {
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(element("#root", HTMLElement));
    await act(() => {root?.render(createElement(CreditPolicyForm, {control: {id: "credit-preview", action: "/admin/ui/credits/test/codex", source: "personal", mode: "limited", monthlyAllowance: "25", clientLabel: "Codex", personId: "preview", personLabel: "preview@example.test"}}));});
    const form = element("form:has(select[name=mode])", HTMLFormElement); const mode = element('select[name=mode]', HTMLSelectElement); const amount = element('input[name=monthly_allowance]', HTMLInputElement);
    const choose = async (value: string, allowance: string) => {
      mode.value = value; amount.value = allowance; await act(() => form.dispatchEvent(new Event("console:restore")));
      return [form.dataset.confirmation?.split("：").at(-1), form.dataset.confirmationDetails ?? ""];
    };
    expect(await choose("limited", "40")).toEqual(["每月 25 → 每月 40？", ""]);
    expect(await choose("unlimited", "40")).toEqual(["每月 25 → 不限？", ""]);
    expect((await choose("limited", "0"))[1]).toMatch(/不计额度/);
    expect((await choose("disabled", "0"))[1]).toMatch(/拒绝/);
  });
  it("changes the usage chart by metric and series, and reads one day at a time", async () => {
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(element("#root", HTMLElement));
    const day = (count: number, tokens: number | null) => ({count, failures: 0, recorded: tokens === null ? 0 : count, tokens});
    const series = (id: string, name: string, color: number, days: ReturnType<typeof day>[]): UsageSeries => ({id, kind: "service", name, color, days, requests: 3, recorded: 1, opportunities: 3, totals: {requests: {value: "r"}, tokens: {value: "t"}}});
    await act(() => {root?.render(createElement(UsageComparison, {control: {id: "usage-comparison", initialMetric: "tokens", sheet: {id: "usage-trends", requestsHref: null},
      days: [{day: "2026-06-23", current: false}, {day: "2026-06-24", current: true}],
      series: [series("codex", "Codex", 1, [day(2, null), day(1, 40)]), series("grok", "Grok", 2, [day(0, null), day(3, 20)])]}}));});
    const bars = (date: string) => [...document.querySelectorAll(`[data-chart-day="${date}"] [data-chart-series]`)].map(bar => bar.getAttribute("data-chart-series"));
    // Requests without recorded tokens are marked as unknown, never drawn as an amount.
    expect(bars("2026-06-23")).toEqual([]); expect(document.querySelectorAll('[data-chart-day="2026-06-23"] [data-unknown-mark]')).toHaveLength(1);
    expect(bars("2026-06-24")).toEqual(["codex", "grok"]);
    await act(() => element('[data-usage-metric="requests"]', HTMLButtonElement).click());
    expect(bars("2026-06-23")).toEqual(["codex"]); expect(document.querySelector("[data-unknown-mark]")).toBeNull();
    const toggle = (id: string) => act(() => element(`[data-usage-series="${id}"] button`, HTMLButtonElement).click());
    await toggle("codex"); expect(bars("2026-06-24")).toEqual(["grok"]);
    expect(element('[data-usage-series="codex"] button', HTMLButtonElement).getAttribute("aria-pressed")).toBe("false");
    // A hidden service leaves the drawing, not the day: its requests still count in the day's sentence.
    expect(document.querySelector('[data-chart-day="2026-06-23"]')!.getAttribute("aria-label")).toMatch(/Codex 2 次/);
    await toggle("grok"); expect(document.querySelector("[data-usage-plot]")).toBeNull();
    await toggle("codex"); await toggle("grok");
    const latest = document.querySelector<SVGGElement>('[data-chart-day="2026-06-24"]')!;
    const press = (target: Element, key: string) => act(() => {target.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true}));});
    await act(() => latest.focus());
    expect(element("[data-usage-day]", HTMLElement).textContent).toBe(latest.getAttribute("aria-label"));
    await press(latest, "ArrowLeft");
    expect(document.activeElement?.getAttribute("data-chart-day")).toBe("2026-06-23");
    expect(document.querySelectorAll('[data-chart-day][tabindex="0"]')).toHaveLength(1);
    await press(document.activeElement!, "Escape");
    expect(document.querySelector("[data-usage-day]")).toBeNull();
  });
});
