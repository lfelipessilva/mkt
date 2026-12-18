import React from "react";
import { cn } from "./cn";

export interface PageHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}

export function PageHeader({
  title,
  actions,
  icon,
  className,
}: PageHeaderProps): React.JSX.Element {
  return (
    <section
      className={cn(
        "flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-sm sm:flex-row sm:items-center sm:justify-between",
        className
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {icon && (
          <div className="flex h-8 w-8 flex-none items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-indigo-500 text-white shadow-sm shadow-blue-600/20">
            {icon}
          </div>
        )}
        <h2 className="truncate text-base font-semibold tracking-tight text-slate-900">
          {title}
        </h2>
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 sm:flex-none">
          {actions}
        </div>
      )}
    </section>
  );
}
