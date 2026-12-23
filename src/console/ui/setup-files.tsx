import { FileCode, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "./components/button";
import { ENVIRONMENT_INSTALL } from "../client-setup";
export interface SetupFileTarget { readonly client: string; readonly clientLabel: string; readonly filename: string; readonly installTarget: string | null; readonly template?: string }
export function SetupTemplate({file}: {readonly file: SetupFileTarget}) {
  return file.template ? <figure className="setup-template"><figcaption>配置模板 · 密钥为占位符</figcaption><pre tabIndex={0}>{file.template}</pre></figure> : null;
}
export function SetupFileTargetView({file, enhanced, showTemplate = true}: {readonly file: SetupFileTarget; readonly enhanced: boolean; readonly showTemplate?: boolean}) {
  const [copyState,setCopyState] = useState<"idle"|"copied"|"failed">("idle");
  const copyPath = async (path: string): Promise<void> => {
    try {
      if (typeof navigator.clipboard?.writeText !== "function") throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(path); setCopyState("copied");
    } catch { setCopyState("failed"); }
  };
  const path = file.installTarget;
  return <section className="setup-file-target" data-setup-client={file.client}><div className="setup-file-title"><FileCode aria-hidden="true" className="ui-icon"/><div><h3>{file.filename}</h3><span>{file.clientLabel}</span></div></div><div className="setup-destination"><span>安装位置</span>{path === null ? <p>{ENVIRONMENT_INSTALL}</p> : <div><code>{path}</code><Button disabled={!enhanced} variant="ghost" size="icon" aria-label={`复制 ${file.clientLabel} 安装位置`} onClick={() => { void copyPath(path); }}><Copy className="ui-icon" aria-hidden="true"/></Button></div>}</div>{showTemplate ? <SetupTemplate file={file}/> : null}{copyState !== "idle" ? <p className="meta" role="status" data-copy-state={copyState}>{copyState === "copied" ? "安装位置已复制" : "无法自动复制，请选择并复制路径。"}</p> : null}</section>;
}
