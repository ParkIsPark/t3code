import type { ReactNode } from "react";

export function PtsPanelSection(props: {
  readonly title: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="border-b border-border/60 pb-2 last:border-b-0">
      <div className="flex h-9 items-center gap-1 pr-2 pl-3">
        <h3 className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
          {props.title}
        </h3>
        {props.actions}
      </div>
      {props.children}
    </section>
  );
}

export function PtsPanelNote(props: { readonly children: ReactNode }) {
  return <p className="px-3 pb-2 text-xs text-pretty text-muted-foreground">{props.children}</p>;
}
