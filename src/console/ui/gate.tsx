import type { ComponentProps, ReactNode } from "react";
import { ConsoleBrand } from "./console-brand";

interface GateProps extends Omit<ComponentProps<"section">, "title" | "className"> {
  readonly title: ReactNode;
  /** What follows from the question, or why the page stands here: paragraphs. */
  readonly lead: ReactNode;
  /** The gate also lists facts to check before deciding. */
  readonly wide?: boolean;
  /** Facts, then the decision in a `gate-actions` row. */
  readonly children?: ReactNode;
}

/** A page outside the workspace: one question or result, its consequence, then the decision. The
 * brand stands outside the section, so the section's links are the page's own. */
export function Gate({ title, lead, wide = false, children, ...section }: GateProps) {
  return <div className="gate"><div className="gate-panel" data-wide={wide ? "" : undefined}>
    <ConsoleBrand />
    <section {...section} className="gate-body">
      <div className="gate-question"><h1 tabIndex={-1}>{title}</h1>{lead}</div>
      {children}
    </section>
  </div></div>;
}
