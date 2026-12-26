import type { ReactNode } from "react";

import { Checkbox } from "../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export interface PtsChoice<Value> {
  readonly value: Value;
  readonly label: string;
}

/** One setting's fixed choices as a dropdown. */
export function PtsChoiceSelect<Value extends string | number>(props: {
  readonly label: string;
  readonly value: Value;
  readonly choices: readonly PtsChoice<Value>[];
  readonly disabled?: boolean;
  readonly onChange: (value: Value) => void;
}) {
  return (
    <Select
      value={props.value}
      items={props.choices}
      disabled={props.disabled === true}
      onValueChange={(value) => {
        if (value !== null && value !== props.value) props.onChange(value);
      }}
    >
      <SelectTrigger size="sm" aria-label={props.label}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {props.choices.map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>
            {choice.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** A setting that keeps any number of its choices, in the order they are listed. */
export function PtsChoiceChecks<Value extends string>(props: {
  readonly label: string;
  readonly values: readonly Value[];
  readonly choices: readonly PtsChoice<Value>[];
  readonly disabled?: boolean;
  readonly onChange: (values: readonly Value[]) => void;
}): ReactNode {
  const { choices, values } = props;
  return (
    <div role="group" aria-label={props.label} className="flex flex-wrap gap-x-4 gap-y-2">
      {choices.map(({ value, label }) => (
        <label
          key={value}
          className="flex cursor-pointer items-center gap-2 text-sm text-foreground has-disabled:cursor-not-allowed has-disabled:opacity-64"
        >
          <Checkbox
            checked={values.includes(value)}
            disabled={props.disabled === true}
            onCheckedChange={(checked) =>
              props.onChange(
                choices
                  .map((choice) => choice.value)
                  .filter((other) => (other === value ? checked : values.includes(other))),
              )
            }
          />
          {label}
        </label>
      ))}
    </div>
  );
}
