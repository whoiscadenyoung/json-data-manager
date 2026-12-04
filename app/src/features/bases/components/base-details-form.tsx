import { Input } from "@caden/ui/components/input";
import { Label } from "@caden/ui/components/label";
import { Textarea } from "@caden/ui/components/textarea";

/** A base's editable details. */
export interface BaseDetails {
  name: string;
  description: string;
  icon: string;
}

/** The name / icon / description fields shared by "New base" and base settings. */
export function BaseDetailsFields({
  disabled = false,
  missingName,
  onChange,
  values,
}: {
  disabled?: boolean;
  missingName: boolean;
  onChange: (next: BaseDetails) => void;
  values: BaseDetails;
}) {
  return (
    <>
      <div className="flex gap-3">
        <div className="flex w-20 flex-col gap-1.5">
          <Label htmlFor="base-icon">Icon</Label>
          <Input
            className="text-center"
            disabled={disabled}
            id="base-icon"
            maxLength={8}
            onChange={(event) => {
              onChange({ ...values, icon: event.target.value });
            }}
            placeholder="🚗"
            value={values.icon}
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Label htmlFor="base-name">
            Name <span className="font-normal text-muted-foreground">(required)</span>
          </Label>
          <Input
            aria-describedby={missingName ? "base-name-error" : undefined}
            aria-invalid={missingName}
            disabled={disabled}
            id="base-name"
            maxLength={120}
            onChange={(event) => {
              onChange({ ...values, name: event.target.value });
            }}
            placeholder="Connected vehicles"
            value={values.name}
          />
          {missingName ? (
            <p className="text-xs text-destructive" id="base-name-error">
              A base needs a name.
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="base-description">
          Description <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Textarea
          disabled={disabled}
          id="base-description"
          onChange={(event) => {
            onChange({ ...values, description: event.target.value });
          }}
          rows={3}
          value={values.description}
        />
      </div>
    </>
  );
}
