import type { AdminQuery } from "./admin-location";

/** The catalog page's model. Owned by the catalog page (T5c); this is its first cut. */
export interface CatalogPageModel {
  by: "capability" | "source";
}

export async function loadCatalogPage(_env: Env, query: AdminQuery, _now: Date): Promise<CatalogPageModel> {
  return { by: query.by === "source" ? "source" : "capability" };
}
