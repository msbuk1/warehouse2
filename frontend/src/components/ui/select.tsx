import {
  forwardRef,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";

import { cn } from "@/lib/utils";

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  children: ReactNode;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, children, ...props }, ref) => (
    <span className="select-wrap">
      <select ref={ref} className={cn("select", className)} {...props}>
        {children}
      </select>
    </span>
  ),
);

Select.displayName = "Select";
