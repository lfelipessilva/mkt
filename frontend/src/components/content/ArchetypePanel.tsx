import React from "react";
import { ItemsPanel, type ItemsPanelProps } from "./ItemsPanel";

export type ArchetypePanelProps = Omit<
  ItemsPanelProps,
  "kind" | "title" | "description" | "placeholder" | "emptyMessage"
>;

export function ArchetypePanel(
  props: ArchetypePanelProps
): React.JSX.Element {
  return (
    <ItemsPanel
      {...props}
      kind="archetype"
      title="Arquétipos"
      description="Títulos e ângulos conceituais para os carrosséis"
      placeholder="Adicionar novo arquétipo..."
      emptyMessage="Nenhum arquétipo configurado neste escopo."
    />
  );
}
