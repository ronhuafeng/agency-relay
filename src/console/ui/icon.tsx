import { Menu, Home, Users, Terminal, Activity, ChartNoAxesColumn, RefreshCw, ArrowRight, ChevronLeft, ChevronRight, ChevronDown, X, Plus, Search, TriangleAlert, Check, KeyRound, Wallet, ScrollText, Pencil, Ban, MoreHorizontal, LoaderCircle, Lock, CircleDashed, Minus, Settings, Route, Wrench, Inbox, List, Clock, Link, Zap, CircleDot, type LucideIcon } from "lucide-react";
const icons = { menu: Menu, overview: Home, inbox: Inbox, catalog: List, timeline: Clock, system: Zap, probe: CircleDot, credentials: Link, runtime: Wrench, keys: KeyRound, people: Users, setup: Terminal, requests: Activity, usage: ChartNoAxesColumn, routes: Route, credits: Wallet, "credit-policy": Wallet, "control-audit": ScrollText, refresh: RefreshCw, settings: Settings, arrow: ArrowRight, back: ChevronLeft, forward: ChevronRight, expand: ChevronDown, close: X, plus: Plus, search: Search, attention: TriangleAlert, check: Check, edit: Pencil, configure: Terminal, revoke: Ban, more: MoreHorizontal, pending: LoaderCircle, locked: Lock, untested: CircleDashed, unavailable: Minus } satisfies Record<string, LucideIcon>;
export type IconName = keyof typeof icons;
export function Icon({name}: {readonly name: IconName}) {
  const Glyph = icons[name];
  return <Glyph className="ui-icon" aria-hidden="true" focusable="false" strokeWidth={1.75} />;
}
