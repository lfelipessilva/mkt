import type { NavTab } from "./types";

export const TAB_LOADERS: Record<NavTab, () => Promise<unknown>> = {
  desempenho: () => import("./tabs/PerformancePage"),
  galeria: () => import("./tabs/GalleryPage"),
  contas: () => import("./tabs/settings/AccountsPage"),
  textos: () => import("./tabs/settings/TextsPage"),
  midias: () => import("./tabs/settings/MediaPage"),
  integracoes: () => import("./tabs/IntegrationsPage"),
};

export function preloadTab(tab: NavTab): void {
  void TAB_LOADERS[tab]();
}
