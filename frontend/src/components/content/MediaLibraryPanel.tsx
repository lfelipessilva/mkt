import React, { useEffect, useId, useState } from "react";
import { FolderArchive, Sparkles, Trash2, UploadCloud, X } from "lucide-react";
import {
  MEDIA_SCOPE_LABELS,
  type MediaCategory,
  type MediaScope,
  type WorkspaceMediaAsset,
} from "../../types";
import { deleteMedia, namePendingMedia, uploadMedia } from "../../api";
import { AuthImage } from "../AuthImage";
import {
  Badge,
  Button,
  Card,
  CheckboxField,
  EmptyState,
  InlineAlert,
  LoadingState,
  SectionCard,
  Tabs,
  type BadgeTone,
} from "../../ui";
import { formatShortDate } from "./content-utils";

export interface MediaLibraryPanelProps {
  title: string;
  description?: string;
  scope: MediaScope;
  categories: readonly MediaCategory[];
  itemsByCategory: Partial<Record<MediaCategory, WorkspaceMediaAsset[]>>;
  sharedItemsByCategory?: Partial<Record<MediaCategory, WorkspaceMediaAsset[]>>;
  loading?: boolean;
  onChanged: () => void;
}

const CATEGORY_LABELS: Record<MediaCategory, string> = {
  cover: "Cover (Slide 1)",
  random: "Random (Slides 2-5)",
  listo: "Listo Brand (Final)",
};

const UPLOAD_CONCURRENCY = 3;
const MANUAL_NAMING_LIMIT = 25;

interface FilePreview {
  name: string;
  size: number;
  url: string;
}

interface Feedback {
  tone: "success" | "error" | "warning";
  message: string;
  details?: string[];
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let nextIndex = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++;
        await worker(items[index]);
      }
    }
  );
  await Promise.all(runners);
}

function originTone(origin: MediaScope): BadgeTone {
  if (origin === "shared") return "purple";
  if (origin === "listo") return "sky";
  return "neutral";
}

interface AssetCardProps {
  asset: WorkspaceMediaAsset;
  scope: MediaScope;
  readOnly?: boolean;
  deleting?: boolean;
  onDelete?: (asset: WorkspaceMediaAsset) => void;
}

function AssetCard({
  asset,
  scope,
  readOnly = false,
  deleting = false,
  onDelete,
}: AssetCardProps): React.JSX.Element {
  const showOrigin = asset.origin !== scope;
  const canDelete =
    !readOnly && asset.scope === scope && onDelete !== undefined;

  return (
    <div className="group flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm transition-all hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-md">
      <div className="relative aspect-[4/5] w-full overflow-hidden bg-slate-100">
        <AuthImage
          storagePath={asset.storage_path}
          alt={asset.filename}
          className="h-full w-full object-cover"
        />
        {showOrigin && (
          <Badge
            tone={originTone(asset.origin)}
            className="absolute left-1.5 top-1.5 shadow-sm"
          >
            {asset.origin}
          </Badge>
        )}
        <span className="absolute right-1.5 top-1.5 rounded-md bg-slate-900/70 px-1.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur">
          {asset.width && asset.height
            ? `${asset.width}×${asset.height}`
            : asset.category}
        </span>
      </div>

      <div className="flex flex-col gap-1.5 p-2.5">
        <span
          className="truncate text-xs font-medium text-slate-700"
          title={asset.filename}
        >
          {asset.filename}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          {asset.ai_name_status === "pending" && (
            <span
              className="inline-flex w-fit items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700"
              title="Será renomeada pelo Gemini na próxima execução do worker"
            >
              <Sparkles className="h-2.5 w-2.5" />
              IA na fila
            </span>
          )}
          {asset.ai_name_status === "failed" && (
            <span
              className="inline-flex w-fit items-center gap-1 rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-600"
              title={asset.ai_name_error ?? "Falha ao nomear com IA"}
            >
              IA falhou
            </span>
          )}
          {!asset.active && <Badge tone="neutral">Inativo</Badge>}
        </div>
        <div className="flex items-center justify-between text-[11px] text-slate-400">
          <span>{formatBytes(asset.byte_size)}</span>
        </div>
        <p className="text-[11px] text-slate-500">
          {asset.stats.uses} usos · última vez:{" "}
          {formatShortDate(asset.stats.last_used_at)}
        </p>
        {canDelete && (
          <div className="flex items-center justify-end text-[11px]">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-red-500 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
              title="Excluir mídia"
              disabled={deleting}
              onClick={() => onDelete(asset)}
            >
              <Trash2 className="h-3 w-3" />
              <span>{deleting ? "..." : "Excluir"}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function MediaLibraryPanel({
  title,
  description,
  scope,
  categories,
  itemsByCategory,
  sharedItemsByCategory,
  loading = false,
  onChanged,
}: MediaLibraryPanelProps): React.JSX.Element {
  const [activeCategory, setActiveCategory] = useState<MediaCategory>(
    categories[0] ?? "random"
  );
  const fileInputId = useId();

  useEffect(() => {
    if (!categories.includes(activeCategory)) {
      setActiveCategory(categories[0] ?? "random");
    }
  }, [categories, activeCategory]);

  const category = categories.includes(activeCategory)
    ? activeCategory
    : categories[0] ?? "random";

  const [uploading, setUploading] = useState(false);
  const [namingPending, setNamingPending] = useState(false);
  const [deletingPath, setDeletingPath] = useState<string | null>(null);

  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [filePreviews, setFilePreviews] = useState<FilePreview[]>([]);
  const [compress, setCompress] = useState(true);
  const [autoName, setAutoName] = useState(true);
  const [uploadProgress, setUploadProgress] = useState<{
    current: number;
    total: number;
    filename: string;
  } | null>(null);

  const [feedback, setFeedback] = useState<Feedback | null>(null);

  useEffect(() => {
    setFeedback(null);
  }, [scope, category]);

  useEffect(() => {
    const previews = selectedFiles.map((file) => ({
      name: file.name,
      size: file.size,
      url: URL.createObjectURL(file),
    }));
    setFilePreviews(previews);
    return () => {
      for (const preview of previews) {
        URL.revokeObjectURL(preview.url);
      }
    };
  }, [selectedFiles]);

  const assets = itemsByCategory[category] ?? [];
  const sharedAssets = sharedItemsByCategory?.[category] ?? [];
  const pendingNamingCount = assets.filter(
    (asset) => asset.scope === scope && asset.ai_name_status === "pending"
  ).length;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    if (picked.length > 0) {
      setSelectedFiles((prev) => [...prev, ...picked]);
    }
    // Allows selecting the same files again after removing them.
    e.target.value = "";
  };

  const removeSelectedFile = (index: number) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const clearSelectedFiles = () => {
    setSelectedFiles([]);
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedFiles.length === 0) return;

    const filesToUpload = [...selectedFiles];
    const failedFiles: File[] = [];
    const errors: string[] = [];
    let successCount = 0;
    let queuedForNamingCount = 0;
    let originalBytes = 0;
    let uploadedBytes = 0;
    let completed = 0;

    setUploading(true);
    setFeedback(null);
    setUploadProgress({
      current: 0,
      total: filesToUpload.length,
      filename: "preparando envio...",
    });

    await runWithConcurrency(
      filesToUpload,
      UPLOAD_CONCURRENCY,
      async (file) => {
        originalBytes += file.size;

        try {
          const uploaded = await uploadMedia(file, scope, category, {
            compress,
            autoName,
          });
          successCount++;
          uploadedBytes += uploaded.byte_size ?? 0;
          if (uploaded.ai_name_pending) queuedForNamingCount++;
        } catch (err) {
          failedFiles.push(file);
          errors.push(
            `${file.name}: ${
              err instanceof Error ? err.message : "erro desconhecido"
            }`
          );
        } finally {
          completed++;
          setUploadProgress({
            current: completed,
            total: filesToUpload.length,
            filename: file.name,
          });
        }
      }
    );

    setUploading(false);
    setUploadProgress(null);
    setSelectedFiles(failedFiles);

    if (successCount > 0) {
      onChanged();
    }

    if (successCount === 0) {
      setFeedback({
        tone: "error",
        message: `Nenhuma imagem foi enviada. ${failedFiles.length} arquivo(s) com erro.`,
        details: errors.slice(0, 6),
      });
      return;
    }

    const savings =
      compress && originalBytes > uploadedBytes
        ? ` Economia: ${formatBytes(originalBytes)} → ${formatBytes(uploadedBytes)}.`
        : "";
    const aiNote =
      queuedForNamingCount > 0
        ? ` ${queuedForNamingCount} na fila para nomeação por IA.`
        : "";
    const failureNote =
      failedFiles.length > 0
        ? ` ${failedFiles.length} falhou(aram) e continua(m) na fila.`
        : "";

    setFeedback({
      tone: failedFiles.length > 0 ? "warning" : "success",
      message: `${successCount} imagem(ns) enviada(s)${compress ? " e minificada(s)" : ""}.${aiNote}${savings}${failureNote}`,
      details: errors.slice(0, 6),
    });
  };

  const handleNamePending = async () => {
    setNamingPending(true);
    setFeedback(null);
    try {
      const result = await namePendingMedia(MANUAL_NAMING_LIMIT);
      if (result.skippedReason) {
        setFeedback({ tone: "warning", message: result.skippedReason });
        return;
      }
      onChanged();
      setFeedback({
        tone: "success",
        message: `Nomeação concluída: ${result.named} renomeada(s), ${result.unchanged} já correta(s), ${result.failed} falha(s) de ${result.processed} processada(s).`,
      });
    } catch (err) {
      setFeedback({
        tone: "error",
        message:
          err instanceof Error
            ? err.message
            : "Erro ao nomear mídias pendentes",
      });
    } finally {
      setNamingPending(false);
    }
  };

  const handleDelete = async (asset: WorkspaceMediaAsset) => {
    if (asset.scope !== scope) return;
    const confirm = window.confirm(
      `Deseja realmente excluir a mídia "${asset.filename}"?`
    );
    if (!confirm) return;

    setDeletingPath(asset.storage_path);
    setFeedback(null);
    try {
      await deleteMedia(asset.storage_path);
      onChanged();
      setFeedback({
        tone: "success",
        message: `Arquivo "${asset.filename}" excluído com sucesso!`,
      });
    } catch (err) {
      setFeedback({
        tone: "error",
        message:
          err instanceof Error
            ? err.message
            : "Erro ao excluir arquivo de mídia",
      });
    } finally {
      setDeletingPath(null);
    }
  };

  const selectedBytes = selectedFiles.reduce((sum, file) => sum + file.size, 0);
  const progressPercent = uploadProgress
    ? Math.round((uploadProgress.current / uploadProgress.total) * 100)
    : 0;

  return (
    <SectionCard
      title={title}
      description={description}
      icon={<FolderArchive className="h-4 w-4" />}
      actions={
        pendingNamingCount > 0 ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void handleNamePending()}
            isLoading={namingPending}
            disabled={namingPending}
          >
            <Sparkles className="h-3.5 w-3.5 text-blue-600" />
            Nomear pendentes agora
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        {feedback && (
          <InlineAlert
            tone={feedback.tone}
            onClose={() => setFeedback(null)}
          >
            <div>
              <p>{feedback.message}</p>
              {feedback.details && feedback.details.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-xs font-normal">
                  {feedback.details.map((detail, index) => (
                    <li key={`${detail}-${index}`}>{detail}</li>
                  ))}
                </ul>
              )}
            </div>
          </InlineAlert>
        )}

        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:flex-row sm:items-center sm:gap-4">
          <span className="flex-none text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Categoria
          </span>
          <Tabs
            variant="pills"
            ariaLabel="Categoria de mídia"
            value={category}
            onChange={(id) => setActiveCategory(id as MediaCategory)}
            items={categories.map((cat) => ({
              id: cat,
              label: CATEGORY_LABELS[cat] || cat,
            }))}
          />
        </div>

        <Card className="border-dashed p-4">
          <form onSubmit={handleUpload} className="flex flex-col gap-4">
            <div className="min-w-0">
              <label
                htmlFor={fileInputId}
                className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-600 transition-colors hover:border-blue-400 hover:bg-blue-50/50 hover:text-slate-900"
              >
                <UploadCloud className="h-4 w-4 flex-none text-blue-600" />
                <span className="truncate">
                  {selectedFiles.length > 0
                    ? `${selectedFiles.length} imagem(ns) selecionada(s) — ${formatBytes(selectedBytes)}`
                    : "Selecionar várias imagens do computador (JPG, PNG, WebP)"}
                </span>
              </label>
              <input
                id={fileInputId}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp"
                onChange={handleFileChange}
                className="hidden"
              />
            </div>

            {filePreviews.length > 0 && (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                  {filePreviews.map((preview, index) => (
                    <div
                      key={`${preview.url}-${index}`}
                      className="group relative overflow-hidden rounded-lg border border-slate-200 bg-slate-50"
                    >
                      <img
                        src={preview.url}
                        alt={preview.name}
                        className="aspect-[4/5] w-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => removeSelectedFile(index)}
                        className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/70 text-white transition-colors hover:bg-red-600"
                        title="Remover da fila"
                        aria-label={`Remover ${preview.name}`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                      <div className="p-2">
                        <p
                          className="truncate text-[11px] font-medium text-slate-700"
                          title={preview.name}
                        >
                          {preview.name}
                        </p>
                        <p className="text-[10px] text-slate-400">
                          {formatBytes(preview.size)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
                <div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={clearSelectedFiles}
                    disabled={uploading}
                  >
                    Limpar seleção
                  </Button>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:flex-row sm:items-start sm:gap-8">
              <CheckboxField
                label="Minificar antes de enviar"
                description="Redimensiona para até 1080×1920 e converte para JPEG otimizado."
                checked={compress}
                disabled={uploading}
                onChange={(e) => setCompress(e.target.checked)}
              />
              <CheckboxField
                label="Nomear com IA em segundo plano"
                description="Enfileira para o Gemini Vision nomear em português (2x ao dia), sem travar o envio."
                checked={autoName}
                disabled={uploading}
                onChange={(e) => setAutoName(e.target.checked)}
              />
            </div>

            {uploadProgress && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-blue-600" />
                    Enviando {uploadProgress.current}/{uploadProgress.total}:{" "}
                    {uploadProgress.filename}
                  </span>
                  <span>{progressPercent}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
              <Button
                type="submit"
                variant="primary"
                disabled={selectedFiles.length === 0 || uploading}
                isLoading={uploading}
              >
                {uploading
                  ? "Enviando..."
                  : `Enviar ${selectedFiles.length || ""} imagem(ns)`}
              </Button>
            </div>
          </form>
        </Card>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-base font-semibold tracking-tight text-slate-900">
                Mídias ({assets.length})
              </h3>
              <p className="mt-0.5 text-sm text-slate-500">
                {MEDIA_SCOPE_LABELS[scope]} / {CATEGORY_LABELS[category]}
                {pendingNamingCount > 0 && (
                  <span className="ml-2 text-amber-600">
                    {pendingNamingCount} aguardando nome da IA
                  </span>
                )}
              </p>
            </div>
          </div>

          {loading ? (
            <LoadingState label="Carregando mídias..." />
          ) : assets.length === 0 ? (
            <EmptyState
              icon={<FolderArchive className="h-5 w-5" />}
              title="Nenhuma mídia encontrada"
              description="Faça upload de imagens acima para compor os carrosséis."
            />
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {assets.map((asset) => (
                <AssetCard
                  key={asset.storage_path}
                  asset={asset}
                  scope={scope}
                  deleting={deletingPath === asset.storage_path}
                  onDelete={(target) => void handleDelete(target)}
                />
              ))}
            </div>
          )}
        </div>

        {sharedAssets.length > 0 && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold tracking-tight text-slate-800">
                Compartilhados em uso ({sharedAssets.length})
              </h3>
              <Badge tone="purple">shared</Badge>
              <span className="text-xs text-slate-500">
                Somente leitura neste escopo
              </span>
            </div>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {sharedAssets.map((asset) => (
                <AssetCard
                  key={`shared-${asset.id}`}
                  asset={asset}
                  scope={scope}
                  readOnly
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </SectionCard>
  );
}
