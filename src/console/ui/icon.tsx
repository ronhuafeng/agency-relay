import { Menu, Home, CreditCard, Users, Terminal, Activity, ChartNoAxesColumn, Network, RefreshCw, ArrowRight, ChevronLeft, ChevronDown, X, Plus, Search, TriangleAlert, Check, KeyRound, Wallet, ScrollText, Pencil, Ban, MoreHorizontal, LoaderCircle, Lock, CircleDashed, Minus, type LucideIcon } from "lucide-react";
const icons = { menu: Menu, overview: Home, credentials: CreditCard, runtime: Network, keys: KeyRound, people: Users, setup: Terminal, requests: Activity, usage: ChartNoAxesColumn, routes: Network, credits: Wallet, "credit-policy": Wallet, "control-audit": ScrollText, refresh: RefreshCw, arrow: ArrowRight, back: ChevronLeft, expand: ChevronDown, close: X, plus: Plus, search: Search, attention: TriangleAlert, check: Check, edit: Pencil, configure: Terminal, revoke: Ban, more: MoreHorizontal, pending: LoaderCircle, locked: Lock, untested: CircleDashed, unavailable: Minus } satisfies Record<string, LucideIcon>;
export type IconName = keyof typeof icons;
export function Icon({name}: {readonly name: IconName}) {
  const Glyph = icons[name];
  return <Glyph className="ui-icon" aria-hidden="true" focusable="false" strokeWidth={1.75} />;
}
