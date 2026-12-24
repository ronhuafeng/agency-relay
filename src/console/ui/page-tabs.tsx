import type { ReactNode } from "react";
import { formatNumber } from "../format";
import { TaskLink } from "./chrome";

export interface PageTab<T extends string> {
  readonly id: T;
  readonly label: string;
  /** The tab's own page: a tab is a link, so each one is a URL a server read answers. */
  readonly href: string;
  /** A count beside the label; absent or null shows none. */
  readonly count?: number | null;
}

/**
 * A page's tabs: native links with `aria-current`, then the selected tab's panel below them.
 * What every tab shares stays above the tabs. Without a panel this is the strip alone.
 */
export function PageTabs<T extends string>({ label, tabs, current, children }: {
  readonly label: string;
  readonly tabs: readonly PageTab<T>[];
  readonly current: T;
  readonly children?: ReactNode;
}) {
  return <>
    <nav className="tabs" aria-label={label}>
      {tabs.map(tab => <TaskLink key={tab.id} data-page-tab={tab.id} aria-current={tab.id === current ? "page" : undefined} href={tab.href}>
        {tab.label}{tab.count !== undefined && tab.count !== null ? <span className="quiet" aria-hidden="true">{formatNumber(tab.count)}</span> : null}
      </TaskLink>)}
    </nav>
    {children}
  </>;
}
