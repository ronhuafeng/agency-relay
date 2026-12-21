import { Button } from "./components/button";
import { TaskLink } from "./chrome";
import { Icon } from "./icon";

export function TaskClose({href, label = "收起详情"}: {readonly href: string; readonly label?: string}) {
  return <Button asChild variant="ghost" size="icon"><TaskLink href={href} ariaLabel={label} title={label} data-task-close=""><Icon name="close"/></TaskLink></Button>;
}
