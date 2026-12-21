import type { CatalogPageModel } from "../../catalog-data";

/** The catalog page (T5c). */
export function CatalogPage({ catalog }: { readonly catalog: CatalogPageModel }) {
  return <p className="page-intro" data-catalog-by={catalog.by}>Relay 接受的每个操作，以及它经所选连接的最近记录。</p>;
}
