import React, { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import {
  Badge,
  Button,
  EmptyState,
  InlineAlert,
  SectionCard,
} from "../../ui";
import { AuthImage } from "../AuthImage";
import type { ContentWorkspaceResponse } from "../../types";
import {
  drawCombination,
  getActivePoolIssues,
  type CombinationDraw,
} from "./content-utils";

export interface CombinationPreviewProps {
  workspace: ContentWorkspaceResponse;
}

export function CombinationPreview({
  workspace,
}: CombinationPreviewProps): React.JSX.Element {
  const [selection, setSelection] = useState<CombinationDraw | null>(null);
  const issues = getActivePoolIssues(workspace);

  useEffect(() => {
    setSelection(null);
  }, [workspace.scope]);

  const handleDraw = () => {
    setSelection(drawCombination(workspace));
  };

  return (
    <SectionCard
      title="Prévia da combinação"
      description="Sorteio local de capa, randoms, Listo, arquétipo e bait ativos do pool efetivo. Não gera carrossel nem publica."
      icon={<Sparkles className="h-4 w-4" />}
      actions={
        <Button variant="primary" size="sm" onClick={handleDraw}>
          <Sparkles className="h-3.5 w-3.5" />
          Sortear combinação
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {issues.length > 0 && (
          <InlineAlert tone="warning">
            Pool ativo insuficiente para sortear: {issues.join("; ")}.
          </InlineAlert>
        )}

        {!selection && issues.length === 0 && (
          <EmptyState
            title="Nenhuma combinação sorteada"
            description="Clique em “Sortear combinação” para visualizar uma prévia local com os itens ativos."
          />
        )}

        {selection && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[220px_1fr]">
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Capa
              </span>
              <div className="relative aspect-[4/5] w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                <AuthImage
                  storagePath={selection.cover.storage_path}
                  alt={selection.cover.filename}
                  className="h-full w-full object-cover"
                />
                {selection.cover.origin !== workspace.scope && (
                  <Badge
                    tone="purple"
                    className="absolute left-1.5 top-1.5 shadow-sm"
                  >
                    {selection.cover.origin}
                  </Badge>
                )}
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-4">
              <div className="flex flex-col gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Randoms ({selection.randoms.length})
                </span>
                <div className="grid grid-cols-4 gap-2">
                  {selection.randoms.map((asset) => (
                    <div
                      key={asset.id}
                      className="relative aspect-[4/5] w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-100"
                    >
                      <AuthImage
                        storagePath={asset.storage_path}
                        alt={asset.filename}
                        className="h-full w-full object-cover"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="relative aspect-[4/5] w-16 flex-none overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                  <AuthImage
                    storagePath={selection.listo.storage_path}
                    alt={selection.listo.filename}
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="min-w-0">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Listo (final)
                  </span>
                  <p className="truncate text-xs text-slate-600">
                    {selection.listo.filename}
                  </p>
                </div>
              </div>

              <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Arquétipo
                  </span>
                  <h4 className="mt-1 text-base font-semibold tracking-tight text-slate-900">
                    {selection.archetype.text}
                  </h4>
                </div>
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Bait
                  </span>
                  <p className="mt-1 text-sm leading-relaxed text-slate-700">
                    {selection.bait.text}
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </SectionCard>
  );
}
