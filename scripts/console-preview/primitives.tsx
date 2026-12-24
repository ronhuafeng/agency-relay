import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { consoleStylesheetPath } from "../../src/console/app";
import { Button } from "../../src/console/ui/components/button";
import { InfoPopover } from "../../src/console/ui/components/info-popover";
import { Input } from "../../src/console/ui/components/input";
import { Label } from "../../src/console/ui/components/label";
import { Progress } from "../../src/console/ui/components/progress";
import { ConfirmationFallback } from "../../src/console/ui/fields";
import { StateWord } from "../../src/console/ui/state-word";

function Specimen({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return <section className="panel" data-primitive={title} aria-label={title}><div className="panel-head"><h2>{title}</h2></div><div className="view-stack">{children}</div></section>;
}

/**
 * Server-rendered primitive states with the production stylesheet. This is a review
 * surface, not a design authority: appearance stays owned by the components and tokens.
 * SSR shows the pre-hydration (native) rendering of each primitive.
 */
export function renderPrimitiveGallery(): string {
  return "<!doctype html>" + renderToString(
    <html lang="zh-CN">
      <head><meta charSet="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><meta name="color-scheme" content="light dark" /><title>Primitives</title><link rel="stylesheet" href={consoleStylesheetPath()} /></head>
      <body className="console-simple">
        <main id="content" className="view-stack" data-primitive-gallery="">
          <h1>Primitives</h1>
          <Specimen title="Button">
            <p>{(["default", "outline", "secondary", "ghost", "danger", "destructive"] as const).map(variant => <Button key={variant} type="button" variant={variant}>{variant}</Button>)}</p>
            <p><Button type="button" size="sm">sm</Button><Button type="button" size="lg">lg</Button><Button type="button" disabled>disabled</Button></p>
          </Specimen>
          <Specimen title="StateWord">
            <p><StateWord tone="ok" label="已启用" /> <StateWord tone="warn" label="即将到期" /> <StateWord tone="bad" label="已过期" /></p>
          </Specimen>
          <Specimen title="InfoPopover">
            <InfoPopover id="gallery-help" label="说明"><p>帮助内容。</p></InfoPopover>
            <InfoPopover id="gallery-help-icon" label="说明" iconOnly><p>帮助内容。</p></InfoPopover>
          </Specimen>
          <Specimen title="ConfirmationFallback">
            <form className="inline-form" data-confirmation="撤销此密钥？"><ConfirmationFallback message="撤销此密钥？此密钥立即且永久失效。" /><Button type="submit" variant="danger">撤销</Button></form>
            <form className="inline-form" data-confirmation="停用额度？"><ConfirmationFallback message="停用额度？新请求立即被拒绝。" /><Button type="submit" variant="outline">保存</Button></form>
          </Specimen>
          <Specimen title="Input">
            <p><Label htmlFor="gallery-input">名称</Label><Input id="gallery-input" defaultValue="工作电脑" /></p>
            <p><Label htmlFor="gallery-invalid">名称</Label><Input id="gallery-invalid" aria-invalid="true" defaultValue="" /></p>
          </Specimen>
          <Specimen title="Progress">
            {[0, 40, 100].map(value => <Progress key={value} value={value} aria-label={`${value}%`} />)}
          </Specimen>
          <section className="sheet" aria-label="Ledger" data-primitive="Ledger"><table className="ledger">
            <thead><tr><th scope="col">名称</th><th scope="col">状态</th><th scope="col" className="num">令牌</th></tr></thead>
            <tbody>
              <tr><th scope="row">工作电脑</th><td><StateWord tone="ok" label="有效" /></td><td className="num">12,400</td></tr>
              <tr><th scope="row">long.department.and.project.name</th><td><StateWord tone="bad" label="已撤销" /></td><td className="num">0</td></tr>
            </tbody>
          </table></section>
        </main>
      </body>
    </html>
  );
}
