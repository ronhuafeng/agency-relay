import { useState } from "react";
import { Button } from "./components/button";
import { Icon } from "./icon";
import { ENVIRONMENT_INSTALL } from "../client-setup";

export interface SetupFileTarget { readonly client: string; readonly clientLabel: string; readonly filename: string; readonly installTarget: string | null; readonly template?: string }

/** What to do with a downloaded file: where its options go and what stays. */
export function installStep({filename, installTarget}: SetupFileTarget) {
  return installTarget === null ? <>把 <span className="mono nowrap">{filename}</span> {ENVIRONMENT_INSTALL}</>
    : <>备份 <span className="mono">{installTarget}</span>，再把 <span className="mono nowrap">{filename}</span> 里的选项合并进去，保留已有的模型、MCP 和用户设置。</>;
}

/** Where one client's file goes and what it holds, with a placeholder for the key. */
export function SetupFileTargetView({file, enhanced}: {readonly file: SetupFileTarget; readonly enhanced: boolean}) {
  const [copyState,setCopyState] = useState<"idle"|"copied"|"failed">("idle");
  const copyPath = async (path: string): Promise<void> => {
    try {
      if (typeof navigator.clipboard?.writeText !== "function") throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(path); setCopyState("copied");
    } catch { setCopyState("failed"); }
  };
  const path = file.installTarget;
  return <section className="setup-target" data-setup-client={file.client} aria-label={`${file.clientLabel} 的配置文件`}>
    {path === null ? <><h2 className="mono">{file.filename}</h2><p>{ENVIRONMENT_INSTALL}</p></> : <>
      <h2><span>合并到 <span className="mono">{path}</span></span>{enhanced ? <Button type="button" variant="ghost" size="icon" aria-label={`复制 ${file.clientLabel} 安装位置`} onClick={() => { void copyPath(path); }}><Icon name="copy"/></Button> : null}</h2>
      {copyState === "idle" ? null : <p className="sub" role="status" data-copy-state={copyState}>{copyState === "copied" ? "安装位置已复制" : "无法自动复制，请选择并复制路径。"}</p>}
      <p>先备份，再合并下载的 <span className="mono nowrap">{file.filename}</span>，保留已有的模型、MCP 和用户设置。</p>
    </>}
    {file.template ? <pre className="code" tabIndex={0} aria-label="配置模板，密钥为占位符">{file.template}</pre> : null}
  </section>;
}
