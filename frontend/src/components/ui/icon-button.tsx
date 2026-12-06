import type { ButtonHTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface IconButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  label: string;
  size?: "default" | "sm";
  children: ReactNode;
}

export function IconButton({
  label,
  size = "default",
  className,
  type = "button",
  children,
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cn("icon-btn", size === "sm" && "icon-btn-sm", className)}
      {...props}
    >
      {children}
    </button>
  );
}
