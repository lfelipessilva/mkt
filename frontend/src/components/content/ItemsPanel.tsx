import React, { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, FileText, MessageSquare, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  EmptyState,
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
  description: string;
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
    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-2 text-[11px] text-slate-500">
      <span>{stats.uses} usos</span>
      <span>última vez: {formatShortDate(stats.last_used_at)}</span>
      <span>{stats.published_count} publicados</span>
      {stats.avg_views !== null && (
        <span>média de views: {formatAvgViews(stats.avg_views)}</span>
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
  description,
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
      setFeedback({ type: "success", message: `${title} salvos com sucesso.` });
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

  const saveLabel = `Salvar ${title}`;

  return (
    <SectionCard
      title={`${title} (${editableItems.length})`}
      description={description}
      icon={
        kind === "archetype" ? (
          <FileText className="h-4 w-4" />
        ) : (
          <MessageSquare className="h-4 w-4" />
        )
      }
      actions={
        <>
          {dirty && <Badge tone="amber">Alterações não salvas</Badge>}
          <Button
            variant="primary"
            size="sm"
            onClick={() => void handleSave()}
            disabled={saving || !dirty || loading}
            isLoading={saving}
          >
            {saving ? "Salvando..." : saveLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {feedback && (
          <InlineAlert
            tone={feedback.type === "success" ? "success" : "error"}
            onClose={() => setFeedback(null)}
          >
            {feedback.message}
          </InlineAlert>
        )}

        <form onSubmit={handleAdd} className="flex gap-2">
          <Input
            type="text"
            placeholder={placeholder}
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            disabled={disabled}
          />
          <Button
            type="submit"
            variant="outline"
            size="md"
            disabled={!newText.trim() || disabled}
          >
            + Adicionar
          </Button>
        </form>

        {loading ? (
          <LoadingState
            label={`Carregando ${title.toLowerCase()}...`}
            className="py-8"
          />
        ) : editableItems.length === 0 ? (
          <EmptyState title={emptyMessage} />
        ) : (
          <ul className="flex max-h-[520px] flex-col gap-2 overflow-y-auto pr-1">
            {editableItems.map((item, index) => (
              <li
                key={item.key}
                className={cn(
                  "flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-1.5 transition-opacity",
                  !item.active && "opacity-55"
                )}
              >
                <span className="w-6 flex-none text-center text-[11px] font-semibold text-slate-400">
                  #{index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <Input
                    type="text"
                    className="h-8 flex-1 border-transparent bg-transparent px-2 shadow-none focus:border-blue-500 focus:bg-white"
                    value={item.text}
                    onChange={(e) => handleUpdateText(index, e.target.value)}
                    disabled={disabled}
                  />
                  <ItemStats stats={item.stats} />
                </div>
                <div className="flex flex-none items-center gap-0.5">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    title="Mover para cima"
                    disabled={disabled || index === 0}
                    onClick={() => handleMove(index, "up")}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    title="Mover para baixo"
                    disabled={disabled || index === editableItems.length - 1}
                    onClick={() => handleMove(index, "down")}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <button
                    type="button"
                    className={cn(
                      "rounded-md px-1.5 py-0.5 text-[10px] font-semibold transition-colors disabled:opacity-50",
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
                    className="text-red-500 hover:bg-red-50 hover:text-red-600"
                    title="Remover"
                    disabled={disabled}
                    onClick={() => handleRemove(index)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {sharedItems && sharedItems.length > 0 && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Compartilhados em uso ({sharedItems.length})
                </h4>
                <Badge tone="purple">shared</Badge>
              </div>
              {onEditShared && (
                <Button variant="link" size="sm" onClick={onEditShared}>
                  Editar em Compartilhado
                </Button>
              )}
            </div>
            <ul className="flex flex-col gap-2">
              {sharedItems.map((item, index) => (
                <li
                  key={item.id}
                  className={cn(
                    "flex items-center gap-2 rounded-lg border border-slate-200 bg-white/70 p-1.5",
                    !item.active && "opacity-55"
                  )}
                >
                  <span className="w-6 flex-none text-center text-[11px] font-semibold text-slate-400">
                    #{index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <Input
                      type="text"
                      className="h-8 flex-1 border-transparent bg-transparent px-2 shadow-none"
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
          </div>
        )}
      </div>
    </SectionCard>
  );
}
