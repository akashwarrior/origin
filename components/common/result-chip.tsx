import type { ComponentProps, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';

type ResultChipProps = ComponentProps<typeof Button> & {
  icon: ReactNode;
  heading: ReactNode;
  detail: ReactNode;
  action?: ReactNode;
  tooltip?: ReactNode;
};

export function ResultChip({
  icon,
  heading,
  detail,
  action,
  tooltip,
  children,
  ...props
}: ResultChipProps) {
  const button = (
    <Button
      variant="ghost"
      className="h-auto min-w-0 flex-1 justify-start gap-2.5 rounded-lg border-0 p-1.5 text-left transition-colors not-last:rounded-r-none hover:bg-accent dark:hover:bg-muted"
      {...props}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-card text-muted-foreground shadow-xs dark:bg-muted">
        {icon}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate leading-4.5">{heading}</span>
        <span className="truncate text-xs font-normal text-muted-foreground">
          {detail}
        </span>
      </span>
      {children}
    </Button>
  );

  return (
    <div className="flex w-full max-w-90 rounded-lg bg-muted dark:bg-card">
      {tooltip ? (
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipContent className="max-w-72">{tooltip}</TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
      {action}
    </div>
  );
}
