import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Users } from "lucide-react";
import {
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
  LoadingState,
  PageHeader,
  SectionCard,
} from "../ui";

export interface ContentWorkspacePageProps {
  scope: ContentScope;
  onSelectScope: (scope: ContentScope) => void;
}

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
      Editar em Compartilhado
    </Button>
  ) : undefined;

  const header = isShared ? (
    <PageHeader
      title="Compartilhado & Listo"
      description="Conteúdo, mídias randoms e marca Listo compartilhados entre todos os tipos."
    />
  ) : (
    <PageHeader
      title={ROLE_LABELS[scope]}
      description={`Conteúdo, mídias e combinações específicos de ${ROLE_LABELS[scope]}.`}
      actions={editSharedButton}
    />
  );

  return (
    <div
      className="flex flex-col gap-5"
      data-testid={`content-workspace-${scope}`}
    >
      {header}

      {workspaceQuery.isError && !workspace && (
        <InlineAlert tone="error">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {workspaceQuery.error instanceof Error
                ? workspaceQuery.error.message
                : "Erro ao carregar o workspace de conteúdo."}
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

      {!isShared && (
        <SectionCard
          title={`Contas do tipo (${accounts.length})`}
          description="Contas deste tipo que utilizam o conteúdo configurado abaixo."
          icon={<Users className="h-4 w-4" />}
        >
          {loading ? (
            <LoadingState label="Carregando contas..." className="py-4" />
          ) : accounts.length === 0 ? (
            <EmptyState
              title="Nenhuma conta deste tipo"
              description="Cadastre ou importe contas nas Configurações de Contas para vinculá-las a este tipo."
            />
          ) : (
            <ul className="flex flex-wrap gap-2">
              {accounts.map((account) => (
                <li
                  key={account.id}
                  title={account.persona}
                  className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs"
                >
                  <span className="font-semibold text-slate-800">
                    @{account.id}
                  </span>
                  {account.display_name && (
                    <span className="text-slate-500">
                      {account.display_name}
                    </span>
                  )}
                  <Badge tone={account.enabled ? "emerald" : "neutral"}>
                    {account.enabled ? "Ativa" : "Inativa"}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      )}

      {isShared ? (
        <>
          <MediaLibraryPanel
            key={workspacePanelKey("shared", "media")}
            title="Mídias Compartilhadas"
            description="Imagens random compartilhadas exibidas em todos os tipos."
            scope="shared"
            categories={["random"]}
            itemsByCategory={{ random: randomOwnAssets }}
            loading={loading}
            onChanged={handleMediaChanged}
          />
          <MediaLibraryPanel
            key={workspacePanelKey("listo", "media")}
            title="Mídias Listo"
            description="Imagens da marca Listo usadas no slide final dos carrosséis."
            scope="listo"
            categories={["listo"]}
            itemsByCategory={{ listo: listoAssets }}
            loading={loading}
            onChanged={handleMediaChanged}
          />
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
        </>
      ) : (
        <>
          <MediaLibraryPanel
            key={workspacePanelKey(scope, "media")}
            title={`Mídias — ${ROLE_LABELS[scope]}`}
            description="Capas e imagens random específicas deste tipo. As imagens compartilhadas aparecem somente leitura."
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
          {workspace && <CombinationPreview workspace={workspace} />}
        </>
      )}
    </div>
  );
}
