import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface ListRowProps {
  children: ReactNode;
  interactive?: boolean;
  selected?: boolean;
  className?: string;
  onClick?: () => void;
}

export function ListRow({
  children,
  interactive = false,
  selected = false,
  className,
  onClick,
}: ListRowProps) {
  if (interactive) {
    return (
      <button
        type="button"
        className={cn("list-row", selected && "is-selected", className)}
        aria-pressed={selected}
        onClick={onClick}
      >
        {children}
      </button>
    );
  }
  return (
    <div className={cn("list-row", selected && "is-selected", className)}>
      {children}
    </div>
  );
}
