import { memberHref } from "../../member-href";
import { ConsoleBrand } from "../console-chrome";
import { Button } from "../components/button";
import { Icon } from "../icon";

const features = [
  { icon: "setup", title: "配置客户端", description: "为终端或 API 下载对应的配置文件。" },
  { icon: "keys", title: "管理密钥", description: "按需创建、更换或撤销自己的密钥。" },
  { icon: "usage", title: "查看用量", description: "按服务和日期查看已记录的请求用量。" },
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

export function LoginEntry({ action = "/login" }: { readonly action?: string }) {
  return <div className="login-landing">
    <header className="site-header login-header">
      <ConsoleBrand />
      <a className="login-features-link" href="#features">工作台功能<Icon name="expand" /></a>
    </header>
    <main id="content" className="login-main" tabIndex={-1}>
      <section className="login-hero" aria-labelledby="login-heading">
        <div className="login-copy">
          <h1 id="login-heading"><span>接入团队的</span><span>AI 服务。</span></h1>
          <p className="login-lead">使用组织的飞书账号登录，查看你可以使用的服务与额度。</p>
          <form method="post" action={action} className="login-action">
            <Button type="submit" size="lg">使用飞书继续<Icon name="arrow" /></Button>
            <p className="login-handoff">下一步将前往飞书核对组织身份。</p>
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

export function LoginRecovery({ heading, message, action, buttonLabel }: {
  readonly heading: string;
  readonly message: string;
  readonly action: string;
  readonly buttonLabel: string;
}) {
  return <section className="gate">
    <h1>{heading}</h1>
    <p className="lede" role="alert">{message}</p>
    <form className="member-form" method="post" action={action}>
      <Button type="submit">{buttonLabel}</Button>
    </form>
  </section>;
}

export function LogoutEntry() {
  return <section className="gate">
    <h1>退出</h1>
    <p className="lede">退出后，此浏览器需要重新登录。已签发的密钥和已授权的工具客户端仍可按原权限使用。</p>
    <p>要停止客户端访问，可在<a href={memberHref("keys")}>我的密钥</a>撤销密钥，或在<a href={memberHref("integrations")}>我的工具服务</a>撤销对应客户端的授权。</p>
    <form className="member-form" method="post" action="/logout">
      <Button type="submit" variant="outline">退出</Button>
    </form>
    <a href={memberHref("home")}>返回工作台</a>
  </section>;
}
