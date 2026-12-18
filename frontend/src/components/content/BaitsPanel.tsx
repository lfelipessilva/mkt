import React from "react";
import { ItemsPanel, type ItemsPanelProps } from "./ItemsPanel";

export type BaitsPanelProps = Omit<
  ItemsPanelProps,
  "kind" | "title" | "description" | "placeholder" | "emptyMessage"
>;

export function BaitsPanel(props: BaitsPanelProps): React.JSX.Element {
  return (
    <ItemsPanel
      {...props}
      kind="bait"
      title="Baits"
      description="Frases de chamada inicial nos slides"
      placeholder="Adicionar novo bait..."
      emptyMessage="Nenhum bait configurado neste escopo."
    />
  );
}
