import { Button } from "@caden/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@caden/ui/components/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@caden/ui/components/tabs";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDeleteDialog } from "#/components/confirm-delete-dialog";
import { errorMessage } from "@/lib/errors";
import * as basesStore from "@/lib/store/bases";
import type { BaseRow } from "@/lib/store/bases";

import type { BaseAccess } from "../lib/base-access";
import { BaseDetailsFields, type BaseDetails } from "./base-details-form";
import { BaseMembersPanel } from "./base-members-panel";

function detailsOf(base: BaseRow): BaseDetails {
  return { description: base.description ?? "", icon: base.icon ?? "", name: base.name };
}

/** General tab: details (managers and owners edit) and, for owners, deleting the base. */
function GeneralTab({
  access,
  base,
  onDeleted,
  onSaved,
}: {
  access: BaseAccess;
  base: BaseRow;
  onDeleted: () => void;
  onSaved: () => void;
}) {
  const [values, setValues] = useState(detailsOf(base)),
    [missingName, setMissingName] = useState(false),
    [busy, setBusy] = useState(false),
    [confirming, setConfirming] = useState(false),
    save = async (): Promise<void> => {
      if (values.name.trim() === "") {
        setMissingName(true);
        return;
      }
      setBusy(true);
      try {
        const affected = await basesStore.update({
          baseId: base.id,
          description: values.description,
          icon: values.icon,
          name: values.name,
        });
        if (affected === 0) {
          toast.error("The base wasn't saved. You may not have access.");
          return;
        }
        toast.success("Base saved.");
        onSaved();
      } catch (error) {
        toast.error(errorMessage(error, "Saving the base failed."));
      } finally {
        setBusy(false);
      }
    },
    remove = async (): Promise<void> => {
      setBusy(true);
      try {
        const affected = await basesStore.remove({ baseId: base.id });
        if (affected === 0) {
          toast.error("The base wasn't deleted. Only base owners can delete it.");
          return;
        }
        toast.success(`Deleted “${base.name}”.`);
        onDeleted();
      } catch (error) {
        toast.error(errorMessage(error, "Deleting the base failed."));
      } finally {
        setBusy(false);
        setConfirming(false);
      }
    };
  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <BaseDetailsFields
          disabled={!access.canEditSchema}
          missingName={missingName}
          onChange={(next) => {
            setValues(next);
            setMissingName(false);
          }}
          values={values}
        />
        {access.canEditSchema ? (
          <div className="flex justify-end">
            <Button disabled={busy} type="submit">
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Only base managers and owners can change these details.
          </p>
        )}
      </form>
      {access.canManage ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 p-3">
          <div>
            <p className="text-sm font-medium">Delete this base</p>
            <p className="text-xs text-muted-foreground">
              Removes every table, row and link in it. This can't be undone.
            </p>
          </div>
          <Button
            onClick={() => {
              setConfirming(true);
            }}
            type="button"
            variant="destructive"
          >
            <Trash2 className="mr-1 size-4" />
            Delete base
          </Button>
        </div>
      ) : null}
      <ConfirmDeleteDialog
        description="Every table, row and link in this base is deleted. Maps and views that use its tables lose them. This can't be undone."
        entityLabel="base"
        isPending={busy}
        name={confirming ? base.name : undefined}
        onCancel={() => {
          setConfirming(false);
        }}
        onConfirm={() => {
          void remove();
        }}
      />
    </div>
  );
}

/** Base settings (§5): details and members. Renders open; unmount it to close. */
export function BaseSettingsDialog({
  access,
  base,
  onDeleted,
  onOpenChange,
  onSaved,
}: {
  access: BaseAccess;
  base: BaseRow;
  onDeleted: () => void;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Base settings</DialogTitle>
          <DialogDescription>{base.name}</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="general">
          <TabsList>
            <TabsTrigger value="general">General</TabsTrigger>
            <TabsTrigger value="members">Members</TabsTrigger>
          </TabsList>
          <TabsContent className="pt-3" value="general">
            <GeneralTab access={access} base={base} onDeleted={onDeleted} onSaved={onSaved} />
          </TabsContent>
          <TabsContent className="max-h-[60vh] overflow-y-auto pt-3" value="members">
            <BaseMembersPanel
              baseId={base.id}
              canManage={access.canManage}
              projectId={base.projectId}
            />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
