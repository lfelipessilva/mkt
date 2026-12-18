import React, { useEffect, useId, useState } from "react";
import { FolderArchive, ImagePlus, Sparkles, Trash2, UploadCloud, X } from "lucide-react";
import type {
  MediaCategory,
  MediaScope,
  WorkspaceMediaAsset,
} from "../../types";
import { deleteMedia, namePendingMedia, uploadMedia } from "../../api";
import { AuthImage } from "../AuthImage";
import { SlideLightboxModal } from "../SlideLightboxModal";
import {
  Badge,
  Button,
  Card,
  CheckboxField,
  InlineAlert,
  LoadingState,
  SectionCard,
  Tabs,
  type BadgeTone,
} from "../../ui";
import { formatShortDate } from "./content-utils";

export interface MediaLibraryPanelProps {
  title: string;
  scope: MediaScope;
  categories: readonly MediaCategory[];
  itemsByCategory: Partial<Record<MediaCategory, WorkspaceMediaAsset[]>>;
  sharedItemsByCategory?: Partial<Record<MediaCategory, WorkspaceMediaAsset[]>>;
  loading?: boolean;
  onChanged: () => void;
}

const CATEGORY_LABELS: Record<MediaCategory, string> = {
  cover: "Capa",
  random: "Random",
  listo: "Listo",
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
  onPreview?: () => void;
}

function AssetCard({
  asset,
  scope,
  readOnly = false,
  deleting = false,
  onDelete,
  onPreview,
}: AssetCardProps): React.JSX.Element {
  const showOrigin = asset.origin !== scope;
  const canDelete =
    !readOnly && asset.scope === scope && onDelete !== undefined;

  return (
    <div
      className="group relative aspect-[4/5] cursor-pointer overflow-hidden rounded-lg border border-slate-200 bg-slate-100"
      title={`${asset.filename} · ${formatBytes(asset.byte_size)} · ${asset.stats.uses} usos`}
      role={onPreview ? "button" : undefined}
      tabIndex={onPreview ? 0 : undefined}
      onClick={onPreview}
      onKeyDown={(event) => {
        if (onPreview && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onPreview();
        }
      }}
    >
      <AuthImage
        storagePath={asset.storage_path}
        alt={asset.filename}
        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
      />

      {showOrigin && !asset.active ? null : showOrigin ? (
        <Badge
          tone={originTone(asset.origin)}
          className="absolute left-1 top-1 px-1 py-0.5 text-[9px] shadow-sm"
        >
          {asset.origin}
        </Badge>
      ) : null}
      {!asset.active && (
        <span className="absolute left-1 top-1 rounded bg-slate-900/70 px-1 py-0.5 text-[9px] font-semibold text-white">
          Inativo
        </span>
      )}

      <div className="absolute right-1 top-1 flex items-center gap-1">
        {asset.ai_name_status === "pending" && (
          <span
            className="flex h-5 w-5 items-center justify-center rounded bg-slate-900/65 text-amber-300"
            title="IA na fila para nomear"
          >
            <Sparkles className="h-3 w-3" />
          </span>
        )}
        {asset.ai_name_status === "failed" && (
          <span
            className="flex h-5 w-5 items-center justify-center rounded bg-red-600/85 text-[10px] font-bold text-white"
            title={asset.ai_name_error ?? "Falha ao nomear com IA"}
          >
            !
          </span>
        )}
        {canDelete && (
          <button
            type="button"
            className="flex h-5 w-5 items-center justify-center rounded bg-slate-900/65 text-white opacity-0 transition-opacity hover:bg-red-600 group-hover:opacity-100 disabled:opacity-50"
            title="Excluir mídia"
            disabled={deleting}
            onClick={(event) => {
              event.stopPropagation();
              onDelete(asset);
            }}
            aria-label={`Excluir ${asset.filename}`}
          >
            <Trash2 className="h-3 w-3" />
          </button>
        )}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/85 via-slate-950/30 to-transparent px-1.5 pb-1 pt-4">
        <p className="truncate text-[10px] font-medium leading-tight text-white">
          {asset.filename}
        </p>
        <p className="truncate text-[9px] leading-tight text-white/75">
          {asset.stats.uses} usos · {formatShortDate(asset.stats.last_used_at)}
        </p>
      </div>
    </div>
  );
}

export function MediaLibraryPanel({
  title,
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
  const [uploadOpen, setUploadOpen] = useState(false);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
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
  const previewAssets = [...assets, ...sharedAssets];
  const previewSlides = previewAssets.map((asset, index) => ({
    id: `${asset.id}-${index}`,
    run_id: asset.id,
    position: index + 1,
    storage_path: asset.storage_path,
    media_id: asset.id,
  }));
  const pendingNamingCount = assets.filter(
    (asset) => asset.scope === scope && asset.ai_name_status === "pending"
  ).length;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    if (picked.length > 0) {
      setSelectedFiles((prev) => [...prev, ...picked]);
      setUploadOpen(true);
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
        try {
          const uploaded = await uploadMedia(file, scope, category, {
            compress,
            autoName,
          });
          successCount++;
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
      if (failedFiles.length === 0) setUploadOpen(false);
    }

    if (successCount === 0) {
      setFeedback({
        tone: "error",
        message: `Nenhuma imagem foi enviada. ${failedFiles.length} arquivo(s) com erro.`,
        details: errors.slice(0, 6),
      });
      return;
    }

    const aiNote =
      queuedForNamingCount > 0
        ? ` ${queuedForNamingCount} na fila da IA.`
        : "";
    const failureNote =
      failedFiles.length > 0
        ? ` ${failedFiles.length} falhou(aram).`
        : "";

    setFeedback({
      tone: failedFiles.length > 0 ? "warning" : "success",
      message: `${successCount} imagem(ns) enviada(s).${aiNote}${failureNote}`,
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
        message: `Nomeação: ${result.named} renomeada(s), ${result.unchanged} ok, ${result.failed} falha(s).`,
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
        message: `Arquivo "${asset.filename}" excluído.`,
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
    <>
      <SectionCard
        padding="sm"
        title={
        <span className="inline-flex items-center gap-1 text-xs">
          {title}
          <span className="text-[10px] font-normal text-slate-400">
            ({assets.length})
          </span>
        </span>
      }
      icon={<FolderArchive className="h-3.5 w-3.5" />}
      actions={
        <div className="flex flex-wrap items-center gap-1">
          {categories.length > 1 && (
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
          )}
          {pendingNamingCount > 0 && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleNamePending()}
              isLoading={namingPending}
              disabled={namingPending}
              title="Nomear imagens pendentes com IA"
            >
              <Sparkles className="h-3 w-3 text-blue-600" />
              Nomear IA ({pendingNamingCount})
            </Button>
          )}
          <Button
            variant={uploadOpen ? "outline" : "primary"}
            size="sm"
            onClick={() => setUploadOpen((open) => !open)}
          >
            <ImagePlus className="h-3.5 w-3.5" />
            Enviar imagens
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-2">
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

        {uploadOpen && (
          <Card className="border-dashed p-3">
            <form onSubmit={handleUpload} className="flex flex-col gap-2.5">
              <div className="min-w-0">
                <label
                  htmlFor={fileInputId}
                  className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-600 transition-colors hover:border-blue-400 hover:bg-blue-50/50 hover:text-slate-900"
                >
                  <UploadCloud className="h-4 w-4 flex-none text-blue-600" />
                  <span className="truncate">
                    {selectedFiles.length > 0
                      ? `${selectedFiles.length} imagem(ns) selecionada(s) — ${formatBytes(selectedBytes)}`
                      : "Selecionar imagens do computador (JPG, PNG, WebP)"}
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
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap gap-2">
                    {filePreviews.map((preview, index) => (
                      <div
                        key={`${preview.url}-${index}`}
                        className="relative h-16 w-14 flex-none overflow-hidden rounded-md border border-slate-200 bg-slate-50"
                        title={`${preview.name} (${formatBytes(preview.size)})`}
                      >
                        <img
                          src={preview.url}
                          alt={preview.name}
                          className="h-full w-full object-cover"
                        />
                        <button
                          type="button"
                          onClick={() => removeSelectedFile(index)}
                          className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-slate-900/70 text-white hover:bg-red-600"
                          title="Remover da fila"
                          aria-label={`Remover ${preview.name}`}
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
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

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <CheckboxField
                  label="Minificar (1080×1920)"
                  checked={compress}
                  disabled={uploading}
                  onChange={(e) => setCompress(e.target.checked)}
                />
                <CheckboxField
                  label="Nomear com IA em segundo plano"
                  checked={autoName}
                  disabled={uploading}
                  onChange={(e) => setAutoName(e.target.checked)}
                />
              </div>

              {uploadProgress && (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>
                      Enviando {uploadProgress.current}/{uploadProgress.total}:{" "}
                      {uploadProgress.filename}
                    </span>
                    <span>{progressPercent}%</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-200">
                    <div
                      className="h-full rounded-full bg-blue-600 transition-all"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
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
        )}

        {loading ? (
          <LoadingState label="Carregando imagens..." className="py-4" />
        ) : assets.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 py-5 text-center text-xs text-slate-400">
            Nenhuma imagem em {title.toLowerCase()} / {CATEGORY_LABELS[category]}.
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
            {assets.map((asset, index) => (
              <AssetCard
                key={asset.storage_path}
                asset={asset}
                scope={scope}
                deleting={deletingPath === asset.storage_path}
                onDelete={(target) => void handleDelete(target)}
                onPreview={() => setPreviewIndex(index)}
              />
            ))}
          </div>
        )}

        {sharedAssets.length > 0 && (
          <details className="rounded-lg border border-slate-200 bg-slate-50/70 p-2 text-xs">
            <summary className="flex cursor-pointer flex-wrap items-center gap-1.5 font-medium text-slate-600">
              <span>Compartilhadas em uso ({sharedAssets.length})</span>
              <Badge tone="purple">shared</Badge>
              <span className="font-normal text-slate-400">somente leitura</span>
            </summary>
            <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
              {sharedAssets.map((asset, index) => (
                <AssetCard
                  key={`shared-${asset.id}`}
                  asset={asset}
                  scope={scope}
                  readOnly
                  onPreview={() => setPreviewIndex(assets.length + index)}
                />
              ))}
            </div>
          </details>
        )}
      </div>
      </SectionCard>
      <SlideLightboxModal
        isOpen={previewIndex !== null}
        slides={previewSlides}
        initialIndex={previewIndex ?? 0}
        title={title}
        onClose={() => setPreviewIndex(null)}
      />
    </>
  );
}
