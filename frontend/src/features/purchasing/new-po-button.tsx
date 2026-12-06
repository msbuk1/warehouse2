import { useState } from "react";

import { Button } from "@/components/ui/button";
import { RecordPicker } from "@/components/ui/record-picker";
import { useToast } from "@/components/ui/toast";
import type { PickerRecord } from "@/lib/sample-data";
import { cn } from "@/lib/utils";

export interface NewPoButtonProps {
  size?: "default" | "sm";
  variant?: "default" | "primary";
  className?: string;
}

export function NewPoButton({ size = "default", variant = "default", className }: NewPoButtonProps) {
  const [open, setOpen] = useState(false);
  const { showToast } = useToast();

  const onSelect = (record: PickerRecord) => {
    if (record.kind === "supplier") {
      showToast(
        `${record.name.toUpperCase()} SELECTED. PO ENTRY LANDS IN SLICE 04.`,
      );
    }
  };

  return (
    <>
      <Button size={size} variant={variant} className={cn(className)} onClick={() => setOpen(true)}>
        [ NEW PO ]
      </Button>
      <RecordPicker
        open={open}
        onClose={() => setOpen(false)}
        kind="supplier"
        onSelect={onSelect}
      />
    </>
  );
}
