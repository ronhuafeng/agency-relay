import { createContext, useContext } from "react";
import type { ServiceContext } from "../auth/service-delegation";
import { memberHref, memberLocationHref, memberViewTitle, servicePath, type MemberView } from "./member-href";

export const MemberScope = createContext<ServiceContext | null>(null);
export function useMemberScope() {
  const service = useContext(MemberScope);
  return {
    service,
    prefix: service ? servicePath(service.id) : "/me",
    href: (view: Parameters<typeof memberHref>[0], key?: string) => memberHref(view, key, service?.id),
    location: <V extends Parameters<typeof memberLocationHref>[0]>(view: V, fields: Parameters<typeof memberLocationHref<V>>[1]) => memberLocationHref(view, fields, service?.id),
    view: (view: MemberView) => memberViewTitle(view, Boolean(service)),
    /** The heading of a page: in a service account's space it says whose page it is, 每日构建的记录. A name
     * that ends in Latin text keeps a space before the Chinese after it. */
    title: (noun: string) => service ? `${service.display_name}${/[\x21-\x7e]$/.test(service.display_name) ? " " : ""}的${noun}` : noun,
    label: (noun: string) => service ? `${service.display_name} · ${noun}` : `我的${noun}`
  };
}
