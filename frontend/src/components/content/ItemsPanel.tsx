import React, { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, FileText, MessageSquare, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  InlineAlert,
  Input,
  LoadingState,
  SectionCard,
  cn,
  type BadgeTone,
} from "../../ui";
import type {
  ContentItemInput,
  ContentItemStats,
  ContentKind,
  ContentScope,
  WorkspaceContentItem,
} from "../../types";
import {
  buildContentItemInputs,
  buildItemsSourceKey,
  formatAvgViews,
  formatShortDate,
  toDraftContentItems,
  type DraftContentItem,
} from "./content-utils";

export interface ItemsPanelProps {
  scope: ContentScope;
  kind: ContentKind;
  title: string;
  placeholder: string;
  emptyMessage: string;
  /** Itens editáveis no escopo atual. */
  items: WorkspaceContentItem[];
  /** Itens compartilhados exibidos somente leitura no workspace do tipo. */
  sharedItems?: WorkspaceContentItem[];
  loading: boolean;
  onSave: (kind: ContentKind, items: ContentItemInput[]) => Promise<void>;
  onEditShared?: () => void;
}

interface DraftState {
  sourceKey: string;
  items: DraftContentItem[];
  dirty: boolean;
}

interface Feedback {
  type: "success" | "error";
  message: string;
}

function ItemStats({
  stats,
}: {
  stats?: ContentItemStats;
}): React.JSX.Element | null {
  if (!stats) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0 px-1 text-[9px] leading-tight text-slate-500">
      <span>{stats.uses} usos</span>
      <span>última {formatShortDate(stats.last_used_at)}</span>
      {stats.published_count > 0 && <span>{stats.published_count} pub.</span>}
      {stats.avg_views !== null && (
        <span>{formatAvgViews(stats.avg_views)} views</span>
      )}
    </div>
  );
}

function originTone(origin: string): BadgeTone {
  if (origin === "shared") return "purple";
  if (origin === "listo") return "sky";
  return "neutral";
}

export function ItemsPanel({
  scope,
  kind,
  title,
  placeholder,
  emptyMessage,
  items,
  sharedItems,
  loading,
  onSave,
  onEditShared,
}: ItemsPanelProps): React.JSX.Element {
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [newText, setNewText] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const sourceKey = buildItemsSourceKey(scope, kind, items);

  useEffect(() => {
    setDraft((prev) => (prev && prev.sourceKey === sourceKey ? prev : null));
    setNewText("");
    setFeedback(null);
  }, [sourceKey]);

  const activeDraft = draft && draft.sourceKey === sourceKey ? draft : null;
  const editableItems = activeDraft
    ? activeDraft.items
    : toDraftContentItems(items);
  const dirty = activeDraft?.dirty ?? false;
  const disabled = loading || saving;

  const updateItems = (next: DraftContentItem[]) => {
    setDraft({ sourceKey, items: next, dirty: true });
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const text = newText.trim();
    if (!text) return;
    const tempKey = `temp-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 7)}`;
    updateItems([...editableItems, { key: tempKey, text, active: true }]);
    setNewText("");
  };

  const handleUpdateText = (index: number, text: string) => {
    const updated = [...editableItems];
    updated[index] = { ...updated[index], text };
    updateItems(updated);
  };

  const handleToggleActive = (index: number) => {
    const updated = [...editableItems];
    updated[index] = { ...updated[index], active: !updated[index].active };
    updateItems(updated);
  };

  const handleRemove = (index: number) => {
    updateItems(editableItems.filter((_, i) => i !== index));
  };

  const handleMove = (index: number, direction: "up" | "down") => {
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= editableItems.length) return;
    const updated = [...editableItems];
    const [moved] = updated.splice(index, 1);
    updated.splice(targetIndex, 0, moved);
    updateItems(updated);
  };

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      await onSave(kind, buildContentItemInputs(editableItems));
      setDraft((prev) =>
        prev && prev.sourceKey === sourceKey && prev.items === editableItems
          ? null
          : prev
      );
      setFeedback({ type: "success", message: `${title} salvos.` });
    } catch (err) {
      setFeedback({
        type: "error",
        message:
          err instanceof Error ? err.message : `Erro ao salvar ${title}`,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <SectionCard
      padding="sm"
      title={
        <span className="inline-flex items-center gap-1 text-xs">
          {title}
          <span className="text-[10px] font-normal text-slate-400">
            ({editableItems.length})
          </span>
          {dirty && <Badge tone="amber">não salvo</Badge>}
        </span>
      }
      icon={
        kind === "archetype" ? (
          <FileText className="h-3.5 w-3.5" />
        ) : (
          <MessageSquare className="h-3.5 w-3.5" />
        )
      }
      actions={
        <Button
          variant="primary"
          size="sm"
          onClick={() => void handleSave()}
          disabled={saving || !dirty || loading}
          isLoading={saving}
        >
          {saving ? "Salvando..." : "Salvar"}
        </Button>
      }
    >
      <div className="flex flex-col gap-1.5">
        {feedback && (
          <InlineAlert
            tone={feedback.type === "success" ? "success" : "error"}
            onClose={() => setFeedback(null)}
          >
            {feedback.message}
          </InlineAlert>
        )}

        <form onSubmit={handleAdd} className="flex items-center gap-1">
          <Input
            type="text"
            className="h-7 min-w-0 flex-1 text-[11px]"
            placeholder={placeholder}
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            disabled={disabled}
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            className="h-7 flex-none whitespace-nowrap px-2 text-[11px]"
            disabled={!newText.trim() || disabled}
          >
            + Adicionar
          </Button>
        </form>

        {loading ? (
          <LoadingState label={`Carregando ${title.toLowerCase()}...`} className="py-4" />
        ) : editableItems.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 py-4 text-center text-xs text-slate-400">
            {emptyMessage}
          </div>
        ) : (
          <ul className="flex max-h-[300px] flex-col gap-0.5 overflow-y-auto pr-0.5">
            {editableItems.map((item, index) => (
              <li
                key={item.key}
                className={cn(
                  "flex items-start gap-1 rounded-md border border-slate-200 bg-slate-50/70 px-1 py-0.5 transition-opacity",
                  !item.active && "opacity-55"
                )}
              >
                <span className="w-3.5 flex-none pt-0.5 text-center text-[9px] font-semibold text-slate-400">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <Input
                    type="text"
                    className="h-6 border-transparent bg-transparent px-1 text-[11px] shadow-none focus:border-blue-500 focus:bg-white"
                    value={item.text}
                    onChange={(e) => handleUpdateText(index, e.target.value)}
                    disabled={disabled}
                  />
                  <ItemStats stats={item.stats} />
                </div>
                <div className="flex flex-none items-center gap-0">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="h-5 w-5"
                    title="Mover para cima"
                    disabled={disabled || index === 0}
                    onClick={() => handleMove(index, "up")}
                  >
                    <ArrowUp className="h-2.5 w-2.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="h-5 w-5"
                    title="Mover para baixo"
                    disabled={disabled || index === editableItems.length - 1}
                    onClick={() => handleMove(index, "down")}
                  >
                    <ArrowDown className="h-2.5 w-2.5" />
                  </Button>
                  <button
                    type="button"
                    className={cn(
                      "rounded px-1 py-0 text-[8px] font-semibold transition-colors disabled:opacity-50",
                      item.active
                        ? "bg-emerald-100 text-emerald-700 hover:bg-emerald-200"
                        : "bg-slate-200 text-slate-500 hover:bg-slate-300"
                    )}
                    disabled={disabled}
                    onClick={() => handleToggleActive(index)}
                    title="Alternar ativo/inativo"
                  >
                    {item.active ? "Ativo" : "Inativo"}
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="h-6 w-6 text-red-500 hover:bg-red-50 hover:text-red-600"
                    title="Remover"
                    disabled={disabled}
                    onClick={() => handleRemove(index)}
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {sharedItems && sharedItems.length > 0 && (
          <details className="rounded-md border border-slate-200 bg-slate-50/70 p-1.5 text-[11px]">
            <summary className="flex cursor-pointer flex-wrap items-center gap-1.5 font-medium text-slate-600">
              <span>Compartilhados em uso ({sharedItems.length})</span>
              <Badge tone="purple">shared</Badge>
              <span className="font-normal text-slate-400">somente leitura</span>
            </summary>
            {onEditShared && (
              <div className="mt-2 flex justify-end">
                <Button variant="link" size="sm" onClick={onEditShared}>
                  Editar em Compartilhado
                </Button>
              </div>
            )}
            <ul className="mt-1 flex max-h-[220px] flex-col gap-0.5 overflow-y-auto pr-0.5">
              {sharedItems.map((item, index) => (
                <li
                  key={item.id}
                  className={cn(
                    "flex items-start gap-1.5 rounded-lg border border-slate-200 bg-white/70 px-1.5 py-1",
                    !item.active && "opacity-55"
                  )}
                >
                  <span className="w-3.5 flex-none pt-0.5 text-center text-[9px] font-semibold text-slate-400">
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <Input
                      type="text"
                      className="h-6 border-transparent bg-transparent px-1 text-[11px] shadow-none"
                      value={item.text}
                      disabled
                      readOnly
                      aria-label={`${title} compartilhado: ${item.text}`}
                    />
                    <ItemStats stats={item.stats} />
                  </div>
                  <Badge tone={originTone(item.origin)}>{item.origin}</Badge>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </SectionCard>
  );
}
