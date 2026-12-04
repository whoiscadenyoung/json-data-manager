import { Button } from "@caden/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@caden/ui/components/dialog";
import { useState } from "react";

import { BaseDetailsFields, type BaseDetails } from "./base-details-form";

/** The new-base form. The base opens on its first (blank) table once created. */
export function NewBaseDialog({
  busy,
  onOpenChange,
  onSubmit,
}: {
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (values: BaseDetails) => void;
}) {
  const [values, setValues] = useState<BaseDetails>({ description: "", icon: "", name: "" }),
    [missingName, setMissingName] = useState(false);
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (values.name.trim() === "") {
              setMissingName(true);
              return;
            }
            onSubmit({
              description: values.description.trim(),
              icon: values.icon.trim(),
              name: values.name.trim(),
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>New base</DialogTitle>
            <DialogDescription>
              A base is a set of linked tables edited and shared together. It starts with one blank
              table.
            </DialogDescription>
          </DialogHeader>
          <BaseDetailsFields
            missingName={missingName}
            onChange={(next) => {
              setValues(next);
              setMissingName(false);
            }}
            values={values}
          />
          <DialogFooter>
            <Button
              onClick={() => {
                onOpenChange(false);
              }}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button disabled={busy} type="submit">
              {busy ? "Creating…" : "Create base"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
