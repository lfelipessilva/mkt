import React from "react";
import { ItemsPanel, type ItemsPanelProps } from "./ItemsPanel";

export type ArchetypePanelProps = Omit<
  ItemsPanelProps,
  "kind" | "title" | "placeholder" | "emptyMessage"
>;

export function ArchetypePanel(
  props: ArchetypePanelProps
): React.JSX.Element {
  return (
    <ItemsPanel
      {...props}
      kind="archetype"
      title="Arquétipos"
      placeholder="Adicionar arquétipo..."
      emptyMessage="Nenhum arquétipo configurado neste escopo."
    />
  );
}
