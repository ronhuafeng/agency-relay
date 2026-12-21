import { consolePagePaths } from "./generated/console-styles";
import { ConsoleRuntime } from "./ui/console-runtime";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { consoleStylesheetPath } from "./app";
import { AppHead, ConsoleHeader } from "./ui/console-chrome";
import { Button } from "./ui/components/button";
import { SidebarProvider } from "./ui/components/sidebar";
import { SECTION } from "./sections";

interface ConsoleDocumentInput {
  readonly title: string;
  /** standalone: the page brings its own frame. organization: grouped navigation, a page heading and the task panel. */
  readonly layout?: "standalone" | "organization";
  readonly heading?: string;
  readonly styles?: readonly (keyof typeof consolePagePaths)[];
  readonly navigationUrl?: string;
  readonly range?: string;
  readonly readUrl?: string;
  readonly dataRevision?: string;
  readonly mutation?: string;
  readonly view?: string;
  readonly main: ReactNode;
  readonly email?: string;
  readonly nav?: ReactNode;
  readonly confirm?: boolean;
  readonly nonce?: string;
  readonly appEnabled?: boolean;
  readonly extra?: ReactNode;
}

/** The one document for every console page: sign-in, personal pages, organization pages and read errors. */
export function consoleDocument(input: ConsoleDocumentInput): string {
  const standalone = input.layout === "standalone";
  const organization = input.layout === "organization";
  return "<!doctype html>" + renderToString(
    <html lang="zh-CN">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
        <meta name="color-scheme" content="light dark" />
        <meta name="robots" content="noindex,nofollow" />
        <title>{input.title}</title>
        {organization ? <meta name="description" content="Agency Relay 管理控制台。" /> : null}
        {input.appEnabled ? <AppHead /> : null}
        <link rel="stylesheet" href={consoleStylesheetPath()} />
        {standalone && <link rel="stylesheet" href={consolePagePaths.standalone} />}
        {input.styles?.map(name => <link key={name} rel="stylesheet" href={consolePagePaths[name]} />)}
      </head>
      <body id={organization ? "top" : undefined} className={standalone || organization ? undefined : "console-simple"}>
        <a className="skip-link" href="#content">跳到正文</a>
        {standalone ? input.main : (
          <>
            <ConsoleHeader email={input.email} />
            <SidebarProvider className="shell" data-dashboard-nav={organization ? "grouped" : input.navigationUrl ? "horizontal" : undefined}>
              {input.nav}
              <main id={SECTION.content} className="console-main" tabIndex={-1} data-dashboard-view={input.view} data-dashboard-range={input.range} data-dashboard-url={input.navigationUrl} data-dashboard-mutation={input.mutation} data-console-read-url={input.readUrl} data-console-revision={input.dataRevision}>
                {input.heading ? <h1 className="workspace-title">{input.heading}</h1> : null}
                {input.navigationUrl ? <div className="dashboard-notice" data-dashboard-notice="" role="status" aria-live="polite" aria-atomic="true" hidden><span data-notice-message=""/><a hidden>打开页面</a>{organization ? <Button type="button" variant="outline" hidden data-stop-waiting="true">停止等待</Button> : null}</div> : null}
                {organization ? <div data-dashboard-panel="">{input.main}</div> : input.main}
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
