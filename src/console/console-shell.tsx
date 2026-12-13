import { consolePagePaths } from "./generated/console-styles";
import { ConsoleRuntime } from "./ui/console-runtime";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { consoleStylesheetPath } from "./app";
import { AppHead, ConsoleHeader, ConsoleNavigation } from "./ui/console-chrome";
import { SidebarProvider } from "./ui/components/sidebar";

interface ConsoleDocumentInput {
  readonly title: string;
  readonly layout?: "standalone";
  readonly navigationUrl?: string;
  readonly readUrl?: string;
  readonly dataRevision?: string;
  readonly mutation?: string;
  readonly view?: string;
  readonly main: ReactNode;
  readonly email?: string;
  readonly actorId?: string;
  readonly nav?: ReactNode;
  readonly confirm?: boolean;
  readonly nonce?: string;
  readonly role?: "admin" | "user";
  readonly current?: string;
  readonly switches?: readonly {readonly href: string; readonly label: string}[];
  readonly appEnabled?: boolean;
  readonly extra?: ReactNode;
}

/** Shared document chrome for sign-in, member pages and read errors. */
export function consoleDocument(input: ConsoleDocumentInput): string {
  const standalone = input.layout === "standalone";
  return "<!doctype html>" + renderToString(
    <html lang="zh-CN">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
        <meta name="color-scheme" content="light dark" />
        <meta name="robots" content="noindex,nofollow" />
        <title>{input.title}</title>
        {input.appEnabled ? <AppHead /> : null}
        <link rel="stylesheet" href={consoleStylesheetPath()} />
        {standalone && <link rel="stylesheet" href={consolePagePaths.standalone} />}
        {input.view === "usage" && <link rel="stylesheet" href={consolePagePaths.usage} />}
      </head>
      <body className={standalone ? undefined : "console-simple"}>
        <a className="skip-link" href="#content">跳到正文</a>
        {standalone ? input.main : (
          <>
            <ConsoleHeader email={input.email} role={input.role} actorId={input.actorId} />
            <SidebarProvider className="shell" data-dashboard-nav={input.navigationUrl ? "horizontal" : undefined}>
              {input.nav ? <ConsoleNavigation member current={input.current ?? input.title} email={input.email} role={input.role} actorId={input.actorId} switches={input.switches}><div className="primary-nav">{input.nav}</div></ConsoleNavigation> : null}
              <main id="content" className="console-main" tabIndex={-1} data-dashboard-view={input.view ?? (input.navigationUrl ? "usage" : undefined)} data-dashboard-url={input.navigationUrl} data-dashboard-mutation={input.mutation} data-console-read-url={input.readUrl} data-console-revision={input.dataRevision}>
                {input.navigationUrl ? <div className="dashboard-notice" data-dashboard-notice="" role="status" aria-live="polite" aria-atomic="true" hidden><span data-notice-message=""/><a hidden>打开页面</a></div> : null}
                {input.main}
              </main>
            </SidebarProvider>
          </>
        )}
        {input.extra}
        {input.confirm ? (
          <>
            <div id="console-dialog-root" />
            <ConsoleRuntime nonce={input.nonce} />
          </>
        ) : null}
      </body>
    </html>
  );
}
