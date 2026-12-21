const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a concrete request path fits a declared path template, where `{name}` stands for one segment's value. */
export function pathTemplateMatches(template: string, path: string): boolean {
  const pattern = template.split("/").map(segment => segment.split(/\{[a-z_]+\}/i).map(escapeRegExp).join("[^/]+")).join("/");
  return new RegExp(`^${pattern}/?$`, "i").test(path);
}

/**
 * Whether a normalized query selects a row: as text it may appear anywhere in the row's filter text;
 * as a path a client sends (with or without its query string) it may fit one of the row's path templates.
 */
export function rowFilterMatches(text: string, paths: readonly string[], query: string): boolean {
  if (query === "" || text.includes(query)) return true;
  const path = query.split(/[?#]/, 1)[0]!;
  return path.startsWith("/") && paths.some(template => pathTemplateMatches(template, path));
}

/** Filters only rows which the server has already authorized and rendered. */
export function initializeVisibleRowFilters(root: Pick<ParentNode, "querySelectorAll">): void {
  root.querySelectorAll<HTMLElement>('[data-visible-row-filter="true"]').forEach((filter) => {
    if (filter.dataset.visibleRowFilterReady === "true") return;
    const input = filter.querySelector<HTMLInputElement>("[data-visible-row-filter-input]");
    const table = filter.querySelector<HTMLTableElement>("[data-visible-row-filter-table] table");
    const list = table ? null : filter.querySelector<HTMLElement>("[data-filter-list]");
    const count = filter.querySelector<HTMLElement>("[data-visible-row-filter-count]");
    const empty = filter.querySelector<HTMLElement>("[data-visible-row-filter-empty]");
    if (!input || (!table && !list) || !empty) return;
    const rows = table ? Array.from(table.tBodies).flatMap((body) => Array.from(body.rows)) : Array.from(list?.children ?? []).filter((row): row is HTMLElement => row instanceof HTMLElement);
    const searchable = rows.map((row) => ({ row, text: (row.dataset.filterText ?? row.textContent ?? "").normalize("NFKC").toLocaleLowerCase(), paths: row.dataset.filterPaths?.split(" ") ?? [] }));
    const apply = (): void => {
      const query = input.value.trim().normalize("NFKC").toLocaleLowerCase(); let visible = 0;
      searchable.forEach(({ row, text, paths }) => { row.hidden = !rowFilterMatches(text, paths, query); if (!row.hidden) visible++; });
      if (count) {
        count.textContent = query === "" ? `${visible} 条` : `显示 ${visible} / ${searchable.length} 条`;
        count.hidden = list !== null && query === "";
      }
      empty.hidden = visible !== 0;
    };
    input.disabled = false; input.addEventListener("input", apply); filter.dataset.visibleRowFilterReady = "true"; apply();
  });
}
