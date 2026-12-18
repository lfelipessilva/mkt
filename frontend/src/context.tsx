import React, {
  createContext,
  useContext,
  useCallback,
  useMemo,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Account, AccountContextValue } from "./types";
import { getAccounts } from "./api";
import { queryKeys } from "./queries";

export function resolveSelectedAccount(
  accounts: Account[],
  selectedAccountId: string
): Account | null {
  if (selectedAccountId === "all") {
    return null;
  }
  return accounts.find((acc) => acc.id === selectedAccountId) || null;
}

const AccountContext = createContext<AccountContextValue | undefined>(
  undefined
);

export function AccountProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const [selectedAccountId, setSelectedAccountId] = useState("all");

  const accountsQuery = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: getAccounts,
  });

  const accounts = accountsQuery.data ?? [];

  const reloadAccounts = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
  }, [queryClient]);

  const selectedAccount = useMemo(() => {
    return resolveSelectedAccount(accounts, selectedAccountId);
  }, [accounts, selectedAccountId]);

  const error = accountsQuery.error
    ? accountsQuery.error instanceof Error
      ? accountsQuery.error.message
      : "Erro ao carregar contas"
    : null;

  const value: AccountContextValue = useMemo(
    () => ({
      selectedAccountId,
      setSelectedAccountId,
      accounts,
      selectedAccount,
      loading: accountsQuery.isPending,
      error,
      reloadAccounts,
    }),
    [
      selectedAccountId,
      accounts,
      selectedAccount,
      accountsQuery.isPending,
      error,
      reloadAccounts,
    ]
  );

  return (
    <AccountContext.Provider value={value}>{children}</AccountContext.Provider>
  );
}

export function useAccount(): AccountContextValue {
  const context = useContext(AccountContext);
  if (!context) {
    throw new Error("useAccount must be used within an AccountProvider");
  }
  return context;
}
