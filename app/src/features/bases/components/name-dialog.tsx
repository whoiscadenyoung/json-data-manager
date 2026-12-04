import { Button } from "@caden/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@caden/ui/components/dialog";
import { Input } from "@caden/ui/components/input";
import { Label } from "@caden/ui/components/label";
import { useRef, useState } from "react";

/** A one-field name form (new table, rename table). Renders open; unmount it to close. */
export function NameDialog({
  busy,
  description,
  initial = "",
  label = "Name",
  missingMessage,
  onOpenChange,
  onSubmit,
  submitLabel,
  title,
}: {
  busy: boolean;
  description: string;
  initial?: string;
  label?: string;
  missingMessage: string;
  onOpenChange: (open: boolean) => void;
  onSubmit: (name: string) => void;
  submitLabel: string;
  title: string;
}) {
  const [name, setName] = useState(initial),
    [missing, setMissing] = useState(false),
    nameRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent className="sm:max-w-md" initialFocus={nameRef}>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() === "") {
              setMissing(true);
              return;
            }
            onSubmit(name.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="base-name-dialog-input">{label}</Label>
            <Input
              aria-describedby={missing ? "base-name-dialog-error" : undefined}
              aria-invalid={missing}
              id="base-name-dialog-input"
              maxLength={120}
              onChange={(event) => {
                setName(event.target.value);
                setMissing(false);
              }}
              ref={nameRef}
              value={name}
            />
            {missing ? (
              <p className="text-xs text-destructive" id="base-name-dialog-error">
                {missingMessage}
              </p>
            ) : null}
          </div>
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
              {busy ? "Saving…" : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
