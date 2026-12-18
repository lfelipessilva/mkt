import React from "react";
import type { ContentScope, NavTab } from "../types";
import { useAccount } from "../context";
import { useAuth } from "./LoginGate";
import { TAB_PATHS, workspaceUrl } from "../navigation";
import { preloadTab } from "../tabLoaders";
import {
  TrendingUp,
  Image as GalleryIcon,
  Users,
  FolderArchive,
  SlidersHorizontal,
  LogOut,
  Layers,
  X,
} from "lucide-react";
import { cn } from "../ui";

export interface SidebarProps {
  currentTab: NavTab;
  workspaceScope?: ContentScope;
  onSelectTab: (tab: NavTab) => void;
  onNavigate?: () => void;
  onClose?: () => void;
}

interface NavItem {
  id: NavTab;
  label: string;
  sublabel?: string;
  icon: React.ComponentType<{ className?: string }>;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: "Carrosséis",
    items: [
      { id: "desempenho", label: "Desempenho", icon: TrendingUp },
      { id: "galeria", label: "Galeria", icon: GalleryIcon },
      { id: "tipos", label: "Conteúdo", icon: FolderArchive },
    ],
  },
  {
    title: "Configuração",
    items: [
      { id: "contas", label: "Contas", icon: Users },
      { id: "rotina", label: "Rotina", icon: SlidersHorizontal },
    ],
  },
];

export function Sidebar({
  currentTab,
  workspaceScope,
  onSelectTab,
  onNavigate,
  onClose,
}: SidebarProps): React.JSX.Element {
  const { selectedAccountId, setSelectedAccountId, accounts, loading } =
    useAccount();
  const { logout } = useAuth();

  const isItemActive = (item: NavItem): boolean => {
    if (item.id === "tipos") {
      return currentTab === "tipos" || currentTab === "compartilhado";
    }
    return currentTab === item.id;
  };

  const onContentPage =
    currentTab === "tipos" || currentTab === "compartilhado";
  const itemHref = (item: NavItem): string =>
    item.id === "tipos"
      ? workspaceUrl(onContentPage ? workspaceScope ?? "shared" : "shared")
      : TAB_PATHS[item.id];

  const handleSelect = (item: NavItem) => {
    onSelectTab(item.id);
    onNavigate?.();
  };

  return (
    <aside className="flex h-full w-[244px] flex-col border-r border-slate-200 bg-white">
      <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-3">
        <div className="flex h-8 w-8 flex-none items-center justify-center rounded-md bg-gradient-to-br from-blue-600 to-indigo-500 text-white shadow-sm shadow-blue-600/20">
          <Layers className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold tracking-tight text-slate-900">
            Listo Ops Studio
          </h1>
          <p className="truncate text-[9px] font-medium uppercase tracking-wider text-slate-400">
            Marketing Carousel Ops
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 lg:hidden"
            aria-label="Fechar menu"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="border-b border-slate-200 bg-slate-50/70 px-3 py-3">
        <div className="mb-1 flex items-center gap-1">
          <Layers className="h-3 w-3 text-slate-400" />
          <label
            htmlFor="account-context-select"
            className="text-[9px] font-bold uppercase tracking-wider text-slate-500"
          >
            Contexto da Conta
          </label>
        </div>
        <select
          id="account-context-select"
          className="w-full cursor-pointer appearance-auto rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 shadow-sm transition-colors focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:cursor-not-allowed disabled:bg-slate-100"
          value={selectedAccountId}
          onChange={(e) => setSelectedAccountId(e.target.value)}
          disabled={loading && accounts.length === 0}
        >
          <option value="all">Todas as contas</option>
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              @{account.id}
              {account.display_name ? ` (${account.display_name})` : ""} [
              {account.role}]
            </option>
          ))}
        </select>
        {loading && (
          <span className="mt-1 block text-[10px] text-slate-400">
            Carregando contas...
          </span>
        )}
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-2 py-3">
        {NAV_GROUPS.map((group) => (
          <div key={group.title}>
            <h3 className="mb-1 px-2 text-[9px] font-bold uppercase tracking-wider text-slate-400">
              {group.title}
            </h3>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const isActive = isItemActive(item);
                const Icon = item.icon;
                const key = item.id;
                return (
                  <li key={key}>
                    <a
                      href={itemHref(item)}
                      className={cn(
                        "flex w-full items-center justify-between gap-1.5 rounded-md px-2.5 py-2 text-left text-xs transition-colors",
                        isActive
                          ? "bg-blue-50 font-semibold text-blue-700 ring-1 ring-inset ring-blue-100"
                          : "font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                      )}
                      onClick={(event) => {
                        // Modifier/middle clicks keep native browser behavior.
                        if (
                          event.metaKey ||
                          event.ctrlKey ||
                          event.shiftKey ||
                          event.altKey ||
                          event.button !== 0
                        ) {
                          onNavigate?.();
                          return;
                        }
                        event.preventDefault();
                        handleSelect(item);
                      }}
                      onMouseEnter={() => preloadTab(item.id)}
                      onFocus={() => preloadTab(item.id)}
                      aria-current={isActive ? "page" : undefined}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Icon
                          className={cn(
                            "h-3.5 w-3.5 flex-none",
                            isActive ? "text-blue-600" : "text-slate-400"
                          )}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.sublabel && (
                        <span className="hidden flex-none rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] font-medium text-slate-500 xl:inline">
                          {item.sublabel}
                        </span>
                      )}
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t border-slate-200 p-3">
        <button
          type="button"
          className="flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-600 shadow-sm transition-colors hover:bg-slate-50 hover:text-slate-900"
          onClick={logout}
        >
          <LogOut className="h-3 w-3" />
          <span>Sair</span>
        </button>
      </div>
    </aside>
  );
}
