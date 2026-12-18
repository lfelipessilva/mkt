import React from "react";
import { cn } from "./cn";

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  as?: "div" | "section";
}

export function Card({
  as = "div",
  className,
  children,
  ...props
}: CardProps): React.JSX.Element {
  const Element = as;
  return (
    <Element
      className={cn(
        "rounded-lg border border-slate-200 bg-white shadow-sm",
        className
      )}
      {...props}
    >
      {children}
    </Element>
  );
}

export interface SectionCardProps extends Omit<CardProps, "title"> {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  icon?: React.ReactNode;
  contentClassName?: string;
  padding?: "sm" | "md";
}

export function SectionCard({
  title,
  description,
  actions,
  icon,
  className,
  contentClassName,
  padding = "md",
  children,
  ...props
}: SectionCardProps): React.JSX.Element {
  const compact = padding === "sm";

  return (
    <Card className={cn(compact ? "p-3" : "p-4", className)} {...props}>
      <div
        className={cn(
          "flex flex-col sm:flex-row sm:items-center sm:justify-between",
          compact ? "gap-2" : "gap-2.5"
        )}
      >
        <div className={cn("flex min-w-0 items-center", compact ? "gap-2" : "gap-2.5")}>
          {icon && (
            <div
              className={cn(
                "flex flex-none items-center justify-center rounded-md bg-blue-50 text-blue-600",
                compact ? "h-7 w-7" : "h-8 w-8"
              )}
            >
              {icon}
            </div>
          )}
          <div className="min-w-0">
            <h3
              className={cn(
                "font-semibold tracking-tight text-slate-900",
                compact ? "text-sm leading-6" : "text-[15px]"
              )}
            >
              {title}
            </h3>
            {description && (
              <p className="mt-0.5 text-xs leading-snug text-slate-500">
                {description}
              </p>
            )}
          </div>
        </div>
        {actions && (
          <div className="flex flex-none flex-wrap items-center gap-1.5">
            {actions}
          </div>
        )}
      </div>
      {children && (
        <div className={cn(compact ? "mt-2" : "mt-3", contentClassName)}>
          {children}
        </div>
      )}
    </Card>
  );
}
