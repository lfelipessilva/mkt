import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useAccount } from "../context";
import type { Account, CarouselRun, CarouselSlide } from "../types";
import { getCarouselRun, generateCarousels, pollGenerationJob } from "../api";
import { galleryRunsQueryOptions } from "../queries";
import { RunCard } from "../components/RunCard";
import { ManualTikTokModal } from "../components/ManualTikTokModal";
import { Images, RefreshCw, Search, Sparkles, X } from "lucide-react";
import {
  Button,
  Card,
  EmptyState,
  InlineAlert,
  Input,
  LoadingState,
  PageHeader,
  Tabs,
  Toast,
  useToast,
} from "../ui";

export function resolveGalleryTargetAccountIds(
  selectedAccountId: string,
  accounts: Account[]
): string[] {
  if (selectedAccountId && selectedAccountId !== "all") {
    const match = accounts.find((a) => a.id === selectedAccountId);
    return match && match.enabled ? [match.id] : [];
  }
  return accounts.filter((a) => a.enabled).map((a) => a.id);
}

export interface ExecuteGalleryGenerationOptions {
  selectedAccountId: string;
  accounts: Account[];
  onToast: (message: string, type: "success" | "error" | "info") => void;
  onRefresh: () => Promise<void> | void;
  generateFn?: (input: { accountIds?: string[] }) => Promise<any>;
  pollFn?: (jobId: string, options?: any) => Promise<any>;
}

export async function executeGalleryGeneration({
  selectedAccountId,
  accounts,
  onToast,
  onRefresh,
  generateFn = generateCarousels,
  pollFn = pollGenerationJob,
}: ExecuteGalleryGenerationOptions): Promise<boolean> {
  const targetAccountIds = resolveGalleryTargetAccountIds(selectedAccountId, accounts);
  if (targetAccountIds.length === 0) {
    onToast("Nenhuma conta ativa para gerar carrossel.", "info");
    return false;
  }

  onToast("Iniciando geração de carrossel...", "info");

  try {
    const job = await generateFn({ accountIds: targetAccountIds });
    const result = await pollFn(job.id, { intervalMs: 1500 });

    const total = result?.total ?? (result as any)?.result?.total ?? (result as any)?.job?.total ?? targetAccountIds.length;
    const completed = result?.completed ?? (result as any)?.result?.completed ?? (result as any)?.job?.completed ?? 0;
    const failed = result?.failed ?? (result as any)?.result?.failed ?? (result as any)?.job?.failed ?? 0;

    if (result && result.status === "failed") {
      const errMsg = result.error_message
        ? `Erro ao gerar carrossel: ${result.error_message}`
        : `Erro ao gerar carrossel: geração finalizada com falhas (${failed} falhas).`;
      onToast(errMsg, "error");
      return false;
    }

    if (failed > 0 && completed === 0) {
      const errMsg = result?.error_message
        ? `Erro ao gerar carrossel: ${result.error_message}`
        : `Erro ao gerar carrossel: geração finalizada com falhas (${failed} falhas).`;
      onToast(errMsg, "error");
      return false;
    }

    if (failed > 0 && completed > 0) {
      onToast(
        `Geração finalizada com avisos/falhas: ${completed}/${total} carrosséis gerados (${failed} falhas).`,
        "info"
      );
      await onRefresh();
      return true;
    }

    onToast("Geração concluída com sucesso!", "success");
    await onRefresh();
    return true;
  } catch (err: any) {
    const message = err?.message || String(err);
    onToast(`Erro ao gerar carrossel: ${message}`, "error");
    return false;
  }
}

export function orderSlides(slides: CarouselSlide[]): CarouselSlide[] {
  return [...slides].sort((a, b) => a.position - b.position);
}

export function filterRunsByAccount(
  runs: CarouselRun[],
  selectedAccountId: string
): CarouselRun[] {
  if (!selectedAccountId || selectedAccountId === "all") {
    return runs;
  }
  return runs.filter((r) => r.account_id === selectedAccountId);
}

export function filterRunsBySearch(
  runs: CarouselRun[],
  searchQuery: string
): CarouselRun[] {
  const query = searchQuery.trim().toLowerCase();
  if (!query) {
    return runs;
  }
  return runs.filter((r) => {
    const archMatch = r.archetype_title?.toLowerCase().includes(query);
    const temaMatch = r.tema?.toLowerCase().includes(query);
    const baitMatch = r.bait_body?.toLowerCase().includes(query);
    const accMatch = r.account_id?.toLowerCase().includes(query);
    return Boolean(archMatch || temaMatch || baitMatch || accMatch);
  });
}

export function isRunInView(runs: CarouselRun[], runId?: string): boolean {
  if (!runId) return false;
  return runs.some((r) => r.id === runId);
}

export function checkFocusedRunVisibility(
  runs: CarouselRun[],
  focusedRunId?: string,
  loading: boolean = false
): { inView: boolean; showMissingBanner: boolean } {
  if (!focusedRunId) {
    return { inView: false, showMissingBanner: false };
  }
  const inView = isRunInView(runs, focusedRunId);
  const showMissingBanner = !loading && !inView;
  return { inView, showMissingBanner };
}

export interface GalleryPageProps {
  focusedRunId?: string;
}

export function GalleryPage({ focusedRunId }: GalleryPageProps = {}): React.JSX.Element {
  const { selectedAccountId, selectedAccount, accounts } = useAccount();
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isGenerating, setIsGenerating] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [activeModalRun, setActiveModalRun] = useState<CarouselRun | null>(null);

  const [pinnedRun, setPinnedRun] = useState<CarouselRun | null>(null);
  const [pinnedMissing, setPinnedMissing] = useState(false);
  const [lookupRefreshKey, setLookupRefreshKey] = useState(0);
  const pinnedLookupRef = useRef<string | null>(null);
  const pinnedLookupSeqRef = useRef(0);
  const focusedRunIdRef = useRef(focusedRunId);
  focusedRunIdRef.current = focusedRunId;
  const statusFilterRef = useRef(statusFilter);
  statusFilterRef.current = statusFilter;

  const { toast, showToast, dismissToast } = useToast();

  const {
    data,
    isPending: loading,
    isFetching,
    error: queryError,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
    refetch,
  } = useInfiniteQuery(galleryRunsQueryOptions(selectedAccountId, statusFilter));

  const runs = useMemo(() => data?.pages.flat() ?? [], [data]);
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const error = queryError
    ? queryError instanceof Error
      ? queryError.message
      : "Erro ao carregar galeria de carrosséis"
    : null;

  const invalidateGallery = () =>
    queryClient.invalidateQueries({ queryKey: ["carousel-runs"] });

  const handleRefreshGallery = () => {
    // Allow a previously failed/missing deep-link lookup to be retried on refresh.
    pinnedLookupSeqRef.current += 1;
    pinnedLookupRef.current = null;
    setPinnedMissing(false);
    setLookupRefreshKey((key) => key + 1);
    void invalidateGallery();
  };

  const handleOpenManualModal = (run: CarouselRun) => {
    setActiveModalRun(run);
    setModalOpen(true);
  };

  const handleRunUpdated = (updatedRun: CarouselRun) => {
    queryClient.setQueriesData<InfiniteData<CarouselRun[]>>(
      { queryKey: ["carousel-runs"] },
      (old) => {
        if (!old) return old;
        return {
          ...old,
          pages: old.pages.map((page) =>
            page.map((r) =>
              r.id === updatedRun.id ? { ...r, ...updatedRun } : r
            )
          ),
        };
      }
    );
    setPinnedRun((prev) =>
      prev && prev.id === updatedRun.id ? { ...prev, ...updatedRun } : prev
    );
  };

  const handlePublishSuccess = (updatedRun: CarouselRun) => {
    handleRunUpdated(updatedRun);
    showToast("Carrossel marcado como publicado no TikTok com sucesso!", "success");
  };

  const handleGenerateCarousels = async () => {
    if (isGenerating || loading) return;

    const targetAccountIds = resolveGalleryTargetAccountIds(selectedAccountId, accounts);
    if (targetAccountIds.length === 0) {
      showToast("Nenhuma conta ativa para gerar carrossel.", "info");
      return;
    }

    setIsGenerating(true);
    try {
      await executeGalleryGeneration({
        selectedAccountId,
        accounts,
        onToast: showToast,
        onRefresh: invalidateGallery,
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const accountsById = useMemo(() => {
    const map = new Map<string, Account>();
    for (const acc of accounts) {
      map.set(acc.id, acc);
    }
    return map;
  }, [accounts]);

  // Search and account filters only apply to the pages loaded so far; deeper
  // matches are found as more pages are fetched via "Carregar mais".
  const filteredRuns = useMemo(() => {
    let list = filterRunsByAccount(runs, selectedAccountId);
    list = filterRunsBySearch(list, searchQuery);
    return list;
  }, [runs, selectedAccountId, searchQuery]);

  // Reset the pinned-run lookup whenever the deep-linked run or active status
  // filter changes, invalidating any in-flight lookup from the previous lookup.
  useEffect(() => {
    pinnedLookupSeqRef.current += 1;
    pinnedLookupRef.current = null;
    setPinnedRun(null);
    setPinnedMissing(false);
    return () => {
      pinnedLookupSeqRef.current += 1;
    };
  }, [focusedRunId, statusFilter]);

  // If the focused run is not in the loaded pages, fetch it once by id.
  // The fallback lookup only runs on the unfiltered ("all") tab so it never
  // bypasses the server-side status filter or replaces the missing banner.
  useEffect(() => {
    if (!focusedRunId || loading) return;
    if (statusFilter !== "all") {
      pinnedLookupRef.current = null;
      setPinnedRun(null);
      setPinnedMissing(false);
      return;
    }
    if (isRunInView(runs, focusedRunId)) {
      // Re-arm the lookup so it can run again if the run later disappears
      // from the loaded pages (e.g. after a refetch).
      pinnedLookupRef.current = null;
      setPinnedRun(null);
      setPinnedMissing(false);
      return;
    }
    if (pinnedLookupRef.current === focusedRunId) return;

    pinnedLookupRef.current = focusedRunId;
    const requestId = focusedRunId;
    const requestToken = pinnedLookupSeqRef.current;
    setPinnedMissing(false);

    const isStaleLookup = () =>
      pinnedLookupSeqRef.current !== requestToken ||
      focusedRunIdRef.current !== requestId ||
      statusFilterRef.current !== "all";

    getCarouselRun(requestId)
      .then((run) => {
        if (isStaleLookup()) return;
        if (isRunInView(runsRef.current, requestId)) {
          // The run has landed in the loaded pages while the lookup was in
          // flight; clear the pin to avoid rendering a duplicate focused card.
          pinnedLookupRef.current = null;
          setPinnedRun(null);
          setPinnedMissing(false);
          return;
        }
        setPinnedRun(run);
        setPinnedMissing(false);
      })
      .catch(() => {
        if (isStaleLookup()) return;
        if (isRunInView(runsRef.current, requestId)) {
          pinnedLookupRef.current = null;
          setPinnedRun(null);
          setPinnedMissing(false);
          return;
        }
        setPinnedRun(null);
        setPinnedMissing(true);
      });
  }, [focusedRunId, loading, runs, statusFilter, lookupRefreshKey]);

  const focusedInLoadedRuns = isRunInView(runs, focusedRunId);
  const { showMissingBanner: filteredMissingBanner } = checkFocusedRunVisibility(
    filteredRuns,
    focusedRunId,
    loading
  );
  const showMissingBanner = Boolean(
    focusedRunId &&
      !loading &&
      (pinnedMissing ||
        (focusedInLoadedRuns && filteredMissingBanner) ||
        (statusFilter !== "all" && !focusedInLoadedRuns))
  );
  // Never render the pinned card alongside the same run in the loaded grid,
  // and never show a pin belonging to another status tab.
  const visiblePinnedRun =
    pinnedRun &&
    statusFilter === "all" &&
    !isRunInView(runs, pinnedRun.id)
      ? pinnedRun
      : null;

  useEffect(() => {
    if (!focusedRunId || loading) return;

    const el =
      document.getElementById(`run-card-${focusedRunId}`) ||
      document.querySelector(`[data-testid="run-card-${focusedRunId}"]`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [focusedRunId, loading, filteredRuns, pinnedRun]);

  const generateLabel = isGenerating
    ? "Gerando carrossel..."
    : selectedAccountId !== "all"
    ? `Gerar Carrossel (@${selectedAccount?.id ?? selectedAccountId})`
    : "Gerar para Todas as Contas";

  const generateButton = (
    <Button
      variant="primary"
      onClick={handleGenerateCarousels}
      disabled={isGenerating || loading}
    >
      <Sparkles className={isGenerating ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
      <span>{generateLabel}</span>
    </Button>
  );

  const renderRunCard = (run: CarouselRun, isFocused: boolean) => (
    <RunCard
      key={run.id}
      run={run}
      account={accountsById.get(run.account_id)}
      metrics={
        (run as any).metrics ||
        ((run as any).views !== undefined
          ? {
              views: (run as any).views,
              likes: (run as any).likes,
              comments: (run as any).comments,
              shares: (run as any).shares,
            }
          : undefined)
      }
      isFocused={isFocused}
      onDispatched={handleRunUpdated}
      onOpenManualPublish={handleOpenManualModal}
      onRunUpdated={handleRunUpdated}
      onToast={showToast}
    />
  );

  return (
    <div className="flex flex-col gap-3" data-testid="gallery-page">
      <Toast toast={toast} onClose={dismissToast} />

      <PageHeader
        icon={<Images className="h-5 w-5" />}
        title="Galeria de Carrosséis"
        description="Visualize os carrosséis gerados com filmstrip completo de cada slide, despache diretamente para o Telegram e registre publicações manuais no TikTok."
        actions={
          <>
            {generateButton}
            <Button
              variant="secondary"
              onClick={handleRefreshGallery}
              disabled={isFetching || isGenerating}
            >
              <RefreshCw
                className={
                  isFetching ? "h-3.5 w-3.5 animate-spin text-blue-600" : "h-3.5 w-3.5"
                }
              />
              <span>{isFetching ? "Carregando..." : "Atualizar"}</span>
            </Button>
          </>
        }
      />

      <Card className="flex flex-col gap-2 p-2 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          ariaLabel="Filtrar por status"
          value={statusFilter}
          onChange={setStatusFilter}
          items={[
            { id: "all", label: "Todos" },
            { id: "generated", label: "Gerados" },
            { id: "dispatched", label: "Despachados" },
            { id: "published", label: "Publicados" },
            { id: "failed", label: "Com Falha" },
          ]}
        />

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            type="text"
            className="pl-9 pr-9"
            placeholder="Buscar por tema, arquétipo ou conta..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
              onClick={() => setSearchQuery("")}
              aria-label="Limpar busca"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </Card>

      {selectedAccountId !== "all" && (
        <InlineAlert tone="info">
          Exibindo carrosséis da conta{" "}
          <strong>@{selectedAccount?.id ?? selectedAccountId}</strong>
        </InlineAlert>
      )}

      {showMissingBanner && (
        <InlineAlert
          tone="warning"
          role="alert"
          data-testid="focused-run-missing-banner"
        >
          Carrossel não encontrado nesta visualização
        </InlineAlert>
      )}

      {error && (
        <InlineAlert tone="error">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              Tentar novamente
            </Button>
          </div>
        </InlineAlert>
      )}

      {visiblePinnedRun && (
        <section className="flex flex-col gap-3" data-testid="focused-run-pinned-section">
          <h2 className="text-sm font-semibold text-slate-700">
            Carrossel referenciado
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {renderRunCard(visiblePinnedRun, true)}
          </div>
        </section>
      )}

      {loading && runs.length === 0 && (
        <LoadingState label="Carregando carrosséis..." />
      )}

      {!loading && filteredRuns.length === 0 && !error && !visiblePinnedRun && (
        <EmptyState
          icon={<Images className="h-5 w-5" />}
          title="Nenhum carrossel encontrado"
          description={
            searchQuery || statusFilter !== "all"
              ? "Tente ajustar os filtros ou a busca acima."
              : "Clique em Gerar Carrossel acima para criar novos carrosséis."
          }
          action={
            !searchQuery && statusFilter === "all" ? generateButton : undefined
          }
        />
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {filteredRuns.map((run) =>
          renderRunCard(run, Boolean(focusedRunId && run.id === focusedRunId))
        )}
      </div>

      {hasNextPage && (
        <div className="flex justify-center">
          <Button
            variant="secondary"
            onClick={() => void fetchNextPage()}
            disabled={isFetchingNextPage}
            isLoading={isFetchingNextPage}
          >
            Carregar mais
          </Button>
        </div>
      )}

      <ManualTikTokModal
        isOpen={modalOpen}
        run={activeModalRun}
        onClose={() => {
          setModalOpen(false);
          setActiveModalRun(null);
        }}
        onSuccess={handlePublishSuccess}
      />
    </div>
  );
}
