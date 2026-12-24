import { memberHref } from "../../member-href";
import { Button } from "../components/button";
import { Gate } from "../gate";

/** `returning`: signing in continues to a requested page rather than the home page. */
export function LoginEntry({ action = "/login", returning = false }: { readonly action?: string; readonly returning?: boolean }) {
  return <Gate title="接入团队的 AI 服务" lead={<p>使用组织已开通的 Codex、Grok、xAI API 和团队工具，<span className="nowrap">管理自己的密钥</span>，查看用量。</p>}>
    <form method="post" action={action} className="gate-actions">
      <Button type="submit">使用飞书继续</Button>
      <p className="sub" data-login-handoff="">请使用所在组织的飞书账号{returning ? "，登录后将打开原页面" : null}。</p>
    </form>
  </Gate>;
}

export function LoginRecovery({ heading, message, errorCode, action, buttonLabel }: {
  readonly heading: string;
  readonly message: string;
  /** Stable `data-error-code` for the login failure; the message is free copy. */
  readonly errorCode: string;
  readonly action: string;
  readonly buttonLabel: string;
}) {
  return <Gate title={heading} lead={<p role="alert" data-error-code={errorCode}>{message}</p>}>
    <form method="post" action={action} className="gate-actions"><Button type="submit">{buttonLabel}</Button></form>
  </Gate>;
}

export function LogoutEntry() {
  return <Gate title="退出登录" lead={<p>退出后，此浏览器需要重新登录。已创建的密钥和已授权的工具客户端仍可按原权限使用，要停止它们，可在<a href={memberHref("keys")}>密钥与客户端</a>撤销密钥，或在<a href={memberHref("integrations")}>工具</a>撤销对应客户端的授权。</p>}>
    <form method="post" action="/logout" className="gate-actions">
      <Button type="submit">退出登录</Button>
      <Button asChild variant="outline"><a href={memberHref("home")}>返回首页</a></Button>
    </form>
  </Gate>;
}
