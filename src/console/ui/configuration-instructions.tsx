import { InfoPopover } from "./components/info-popover";

/** Install and recovery guidance only. It is hydrated in the browser, so it must not import
 * the setup-template builder or the plan catalogue behind it; those stay on the server. */
export interface ConfigurationHelpProps {
  readonly recoveryHref?: (view: "requests" | "usage") => string;
}
export function ConfigurationInstructions({recoveryHref}: ConfigurationHelpProps) {
  return <InfoPopover id="configuration-install-help" label="安装与排错" iconOnly>
    <ol><li>备份原配置，再把下载文件中的选项合并到所示安装位置。保留已有的模型、MCP 和用户设置。</li><li>启动客户端并发送一次请求，检查是否可用。下载成功只表示文件已生成。</li></ol>
    {recoveryHref ? <><h3>无法连接？</h3><p>在「记录 → 我的请求」按密钥查看这次请求是否到达 Relay、结果如何、是否计次；被拒的请求记在时间线上。也可查看剩余额度。状态无法读取时，重新加载后再判断。</p>
    <p><a className="action-link" href={recoveryHref("requests")}>查看我的请求</a> · <a className="action-link" href={recoveryHref("usage")}>查看额度</a></p>
    <p>仍有问题时，向管理员提供记录 ID、时间和客户端名称。不要附密钥、完整配置、提示词或响应内容。</p></> : null}
  </InfoPopover>;
}
