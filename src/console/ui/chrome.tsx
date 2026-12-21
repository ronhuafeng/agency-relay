import type { ComponentProps } from "react";

/** Ordinary page navigation stays native; the marker lets pending writes guard departure. */
export function DashLink({ current, action, ariaLabel, ...props }: ComponentProps<"a"> & {
  readonly current?: boolean;
  readonly action?: string;
  readonly ariaLabel?: string;
}) {
  return (
    <a
      {...props}
      data-dashboard-link=""
      data-action={action}
      aria-current={current ? "true" : props["aria-current"]}
      aria-label={ariaLabel ?? props["aria-label"]}
    >
      {props.children}
    </a>
  );
}

/** Exact task selection keeps safe in-document drafts, focus and close/return context. */
export function TaskLink(props: ComponentProps<typeof DashLink>) {
  return <DashLink {...props} data-task-link="" />;
}

