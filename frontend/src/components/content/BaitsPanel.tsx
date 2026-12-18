import React from "react";
import { ItemsPanel, type ItemsPanelProps } from "./ItemsPanel";

export type BaitsPanelProps = Omit<
  ItemsPanelProps,
  "kind" | "title" | "placeholder" | "emptyMessage"
>;

export function BaitsPanel(props: BaitsPanelProps): React.JSX.Element {
  return (
    <ItemsPanel
      {...props}
      kind="bait"
      title="Baits"
      placeholder="Adicionar bait..."
      emptyMessage="Nenhum bait configurado neste escopo."
    />
  );
}
