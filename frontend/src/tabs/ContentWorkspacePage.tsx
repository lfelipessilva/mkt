import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Users } from "lucide-react";
import {
  ACCOUNT_ROLES,
  ROLE_LABELS,
  type ContentItemInput,
  type ContentKind,
  type ContentScope,
  type WorkspaceMediaAsset,
} from "../types";
import { getContentWorkspace, putContentItems } from "../api";
import { queryKeys } from "../queries";
import { ArchetypePanel } from "../components/content/ArchetypePanel";
import { BaitsPanel } from "../components/content/BaitsPanel";
import { CombinationPreview } from "../components/content/CombinationPreview";
import { MediaLibraryPanel } from "../components/content/MediaLibraryPanel";
import { workspacePanelKey } from "../components/content/content-utils";
import {
  Badge,
  Button,
  EmptyState,
  InlineAlert,
  Tabs,
} from "../ui";

export interface ContentWorkspacePageProps {
  scope: ContentScope;
  onSelectScope: (scope: ContentScope) => void;
}

const SCOPE_OPTIONS: Array<{ id: ContentScope; label: string }> = [
  { id: "shared", label: "Compartilhado & Listo" },
  ...ACCOUNT_ROLES.map((role) => ({ id: role, label: ROLE_LABELS[role] })),
];

function assetsByOrigin(
  assets: WorkspaceMediaAsset[],
  origin: string
): WorkspaceMediaAsset[] {
  return assets.filter((asset) => asset.origin === origin);
}

export function ContentWorkspacePage({
  scope,
  onSelectScope,
}: ContentWorkspacePageProps): React.JSX.Element {
  const queryClient = useQueryClient();
  const isShared = scope === "shared";

  const workspaceQuery = useQuery({
    queryKey: queryKeys.workspace(scope),
    queryFn: () => getContentWorkspace(scope),
  });

  const workspace = workspaceQuery.data;
  const loading = workspaceQuery.isPending;

  const archetypes = workspace?.archetypes ?? [];
  const baits = workspace?.baits ?? [];
  const accounts = Array.isArray(workspace?.accounts) ? workspace.accounts : [];

  const ownArchetypes = isShared
    ? archetypes
    : archetypes.filter((item) => item.scope === scope || item.origin === scope);
  const sharedArchetypes = isShared
    ? []
    : archetypes.filter((item) => item.origin === "shared");
  const ownBaits = isShared
    ? baits
    : baits.filter((item) => item.scope === scope || item.origin === scope);
  const sharedBaits = isShared
    ? []
    : baits.filter((item) => item.origin === "shared");

  const media = workspace?.media;
  const coverAssets = assetsByOrigin(media?.cover ?? [], scope);
  const randomOwnAssets = isShared
    ? assetsByOrigin(media?.random ?? [], "shared")
    : assetsByOrigin(media?.random ?? [], scope);
  const sharedRandomAssets = assetsByOrigin(media?.random ?? [], "shared");
  const listoAssets = assetsByOrigin(media?.listo ?? [], "listo");

  const invalidateContent = async (kind: ContentKind): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.workspace(scope) }),
      queryClient.invalidateQueries({
        queryKey: queryKeys.contentItems(scope, kind),
      }),
      ...(isShared
        ? [queryClient.invalidateQueries({ queryKey: ["content-workspace"] })]
        : []),
    ]);
  };

  const handleSave = async (
    kind: ContentKind,
    items: ContentItemInput[]
  ): Promise<void> => {
    await putContentItems(scope, kind, items);
    await invalidateContent(kind);
  };

  const handleMediaChanged = (): void => {
    void queryClient.invalidateQueries({ queryKey: ["media"] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.workspace(scope) });
    if (isShared) {
      void queryClient.invalidateQueries({ queryKey: ["content-workspace"] });
    }
  };

  const editSharedButton = !isShared ? (
    <Button
      variant="outline"
      size="sm"
      onClick={() => onSelectScope("shared")}
    >
      <Pencil className="h-3.5 w-3.5" />
      Editar compartilhado
    </Button>
  ) : undefined;

  return (
    <div
      className="flex flex-col gap-2.5"
      data-testid={`content-workspace-${scope}`}
    >
      <div className="flex flex-col gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1.5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <Tabs
              variant="pills"
              ariaLabel="Selecionar tipo de conteúdo"
              value={scope}
              onChange={(id) => onSelectScope(id as ContentScope)}
              items={SCOPE_OPTIONS}
            />
          </div>
          {editSharedButton && (
            <div className="flex flex-none items-center gap-2">
              {editSharedButton}
            </div>
          )}
        </div>

        {!isShared && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
            <Users className="h-3 w-3 flex-none text-slate-400" />
            {loading ? (
              <span>Carregando contas...</span>
            ) : accounts.length === 0 ? (
              <span>Nenhuma conta deste tipo</span>
            ) : (
              accounts.map((account) => (
                <span
                  key={account.id}
                  title={account.persona}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-medium text-slate-600"
                >
                  @{account.id}
                  <Badge tone={account.enabled ? "emerald" : "neutral"}>
                    {account.enabled ? "Ativa" : "Inativa"}
                  </Badge>
                </span>
              ))
            )}
          </div>
        )}
      </div>

      {workspaceQuery.isError && !workspace && (
        <InlineAlert tone="error">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {workspaceQuery.error instanceof Error
                ? workspaceQuery.error.message
                : "Erro ao carregar o conteúdo."}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void workspaceQuery.refetch()}
            >
              Tentar novamente
            </Button>
          </div>
        </InlineAlert>
      )}

      {loading && !workspace ? (
        <EmptyState
          title="Carregando conteúdo"
          description="Buscando imagens, arquétipos e baits do escopo selecionado."
        />
      ) : isShared ? (
        <>
          <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-2">
            <MediaLibraryPanel
              key={workspacePanelKey("shared", "media")}
              title="Imagens compartilhadas"
              scope="shared"
              categories={["random"]}
              itemsByCategory={{ random: randomOwnAssets }}
              loading={loading}
              onChanged={handleMediaChanged}
            />
            <MediaLibraryPanel
              key={workspacePanelKey("listo", "media")}
              title="Imagens Listo"
              scope="listo"
              categories={["listo"]}
              itemsByCategory={{ listo: listoAssets }}
              loading={loading}
              onChanged={handleMediaChanged}
            />
          </div>
          <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-2">
            <ArchetypePanel
              key={workspacePanelKey("shared", "archetypes")}
              scope="shared"
              items={archetypes}
              loading={loading}
              onSave={handleSave}
            />
            <BaitsPanel
              key={workspacePanelKey("shared", "baits")}
              scope="shared"
              items={baits}
              loading={loading}
              onSave={handleSave}
            />
          </div>
        </>
      ) : (
        <>
          <MediaLibraryPanel
            key={workspacePanelKey(scope, "media")}
            title="Imagens"
            scope={scope}
            categories={["cover", "random"]}
            itemsByCategory={{
              cover: coverAssets,
              random: randomOwnAssets,
            }}
            sharedItemsByCategory={{ random: sharedRandomAssets }}
            loading={loading}
            onChanged={handleMediaChanged}
          />
          <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-2">
            <ArchetypePanel
              key={workspacePanelKey(scope, "archetypes")}
              scope={scope}
              items={ownArchetypes}
              sharedItems={sharedArchetypes}
              loading={loading}
              onSave={handleSave}
              onEditShared={() => onSelectScope("shared")}
            />
            <BaitsPanel
              key={workspacePanelKey(scope, "baits")}
              scope={scope}
              items={ownBaits}
              sharedItems={sharedBaits}
              loading={loading}
              onSave={handleSave}
              onEditShared={() => onSelectScope("shared")}
            />
          </div>
          {workspace && <CombinationPreview workspace={workspace} />}
        </>
      )}
    </div>
  );
}
