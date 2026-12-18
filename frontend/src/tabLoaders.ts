import type { NavTab } from "./types";

export const TAB_LOADERS: Record<NavTab, () => Promise<unknown>> = {
  desempenho: () => import("./tabs/PerformancePage"),
  galeria: () => import("./tabs/GalleryPage"),
  contas: () => import("./tabs/settings/AccountsPage"),
  tipos: () => import("./tabs/ContentWorkspacePage"),
  compartilhado: () => import("./tabs/ContentWorkspacePage"),
  rotina: () => import("./tabs/RoutinePage"),
};

export function preloadTab(tab: NavTab): void {
  void TAB_LOADERS[tab]();
}
