import { memberHref } from "../../member-href";
import { ConsoleBrand } from "../console-brand";
import { Button } from "../components/button";
import { Icon } from "../icon";
import { SECTION } from "../../sections";

const features = [
  { icon: "setup", title: "开始使用", description: "选择客户端，接入模型服务或团队工具。" },
  { icon: "keys", title: "管理访问", description: "核对密钥和个人订阅，管理应用授权。" },
  { icon: "usage", title: "核对用量", description: "按日期和模型查看请求、失败和剩余额度。" },
] as const;

function ServiceMap() {
  return <div className="relay-illustration">
    <figure className="relay-service-map" role="img" aria-label="Agency Relay 支持 Codex CLI、Grok Build 和 xAI API，实际可用服务由组织授权决定。">
      <ul className="relay-service-map__services" aria-hidden="true">
        {["Codex CLI", "Grok Build", "xAI API"].map(service => <li key={service}>
          <i className="relay-packet relay-packet--tail" />
          <i className="relay-packet" />
          <span>{service}</span>
        </li>)}
      </ul>
      <div className="relay-service-map__device" aria-hidden="true">
        <i className="relay-service-map__plate relay-service-map__plate--base" />
        <i className="relay-service-map__plate relay-service-map__plate--middle" />
        <i className="relay-service-map__plate relay-service-map__plate--top" />
        <b className="relay-service-map__mark">A</b>
      </div>
      <figcaption className="relay-service-map__name" aria-hidden="true">Agency Relay</figcaption>
    </figure>
    <label className="relay-motion-control">
      <input type="checkbox" defaultChecked />播放动画
    </label>
  </div>;
}

/** `returning`: signing in continues to a requested page rather than the home page. */
export function LoginEntry({ action = "/login", returning = false }: { readonly action?: string; readonly returning?: boolean }) {
  return <div className="login-landing">
    <header className="site-header login-header">
      <ConsoleBrand />
      <a className="login-features-link" href="#features">工作台功能<Icon name="expand" /></a>
    </header>
    <main id={SECTION.content} className="login-main" tabIndex={-1}>
      <section className="login-hero" aria-labelledby="login-heading">
        <div className="login-copy">
          <h1 id="login-heading"><span>接入团队的</span><span>AI 服务。</span></h1>
          <p className="login-lead">选择组织已开通的服务，配置客户端或连接团队工具。</p>
          <form method="post" action={action} className="login-action">
            <Button type="submit" size="lg">使用飞书继续<Icon name="arrow" /></Button>
            <p className="login-handoff" data-login-handoff="">请使用所在组织的飞书账号{returning ? "，登录后将打开原页面" : null}。</p>
          </form>
        </div>
        <ServiceMap />
      </section>
      <section id="features" className="login-features" aria-label="工作台功能" tabIndex={-1}>
        <ul>{features.map(({ icon, title, description }) =>
          <li key={icon}>
            <h2><Icon name={icon} />{title}</h2>
            <p>{description}</p>
          </li>
        )}</ul>
      </section>
    </main>
  </div>;
}

export function LoginRecovery({ heading, message, errorCode, action, buttonLabel }: {
  readonly heading: string;
  readonly message: string;
  /** Stable `data-error-code` for the login failure; the message is free copy. */
  readonly errorCode: string;
  readonly action: string;
  readonly buttonLabel: string;
}) {
  return <section className="gate">
    <h1>{heading}</h1>
    <p className="lede" role="alert" data-error-code={errorCode}>{message}</p>
    <form className="member-form" method="post" action={action}>
      <Button type="submit">{buttonLabel}</Button>
    </form>
  </section>;
}

export function LogoutEntry() {
  return <section className="gate">
    <h1>退出登录</h1>
    <p className="lede">退出后，此浏览器需要重新登录。已创建的密钥和已授权的工具客户端仍可按原权限使用。</p>
    <p>要停止客户端访问，可在<a href={memberHref("keys")}>密钥与客户端</a>撤销密钥，或在<a href={memberHref("integrations")}>工具</a>撤销对应客户端的授权。</p>
    <form className="member-form" method="post" action="/logout">
      <Button type="submit">退出登录</Button>
    </form>
    <Button asChild variant="outline"><a href={memberHref("home")}>返回首页</a></Button>
  </section>;
}
