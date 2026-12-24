import { Activity, ArrowRight, Ban, ChartNoAxesColumn, Check, ChevronDown, ChevronLeft, ChevronRight, CircleDashed, CircleDot, Clock, Copy, Home, Inbox, KeyRound, Link, List, LoaderCircle, Menu, Minus, Pencil, Plus, RefreshCw, Route, ScrollText, Search, Settings, Terminal, TriangleAlert, Unlink, Users, Wallet, Wrench, X, Zap, type LucideIcon } from "lucide-react";
const icons = { menu: Menu, overview: Home, inbox: Inbox, catalog: List, timeline: Clock, system: Zap, probe: CircleDot, credentials: Link, runtime: Wrench, keys: KeyRound, people: Users, setup: Terminal, requests: Activity, usage: ChartNoAxesColumn, routes: Route, credits: Wallet, "credit-policy": Wallet, "control-audit": ScrollText, refresh: RefreshCw, settings: Settings, arrow: ArrowRight, back: ChevronLeft, forward: ChevronRight, expand: ChevronDown, close: X, plus: Plus, search: Search, attention: TriangleAlert, check: Check, copy: Copy, edit: Pencil, configure: Terminal, revoke: Ban, disconnect: Unlink, pending: LoaderCircle, untested: CircleDashed, unavailable: Minus } satisfies Record<string, LucideIcon>;
export type IconName = keyof typeof icons;
export function Icon({name}: {readonly name: IconName}) {
  const Glyph = icons[name];
  return <Glyph className="ui-icon" aria-hidden="true" focusable="false" strokeWidth={1.75} />;
}
