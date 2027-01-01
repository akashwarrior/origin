import type { ReactNode } from 'react';

import { ChevronRightIcon } from '@/components/common/contour';
import { Button } from '@/components/ui/button';
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockLine,
} from '@/components/ui/code-block';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import type { RepoDiff } from '@/lib/sessions/session-types';
import { cn } from '@/lib/utils';

export function DiffLines({
  chunk,
  wrap = false,
}: {
  chunk: string;
  wrap?: boolean;
}) {
  const lines = chunk.split('\n');
  const firstHunk = lines.findIndex(line => line.startsWith('@@'));
  const body = lines.slice(Math.max(0, firstHunk));
  return (
    <CodeBlock size="sm" className="rounded-none border-0 border-t">
      <CodeBlockContent
        wrap={wrap}
        className={
          wrap ? 'text-[13px] leading-6 tracking-normal' : 'text-xs leading-5'
        }
      >
        {body.map((line, index) => (
          <CodeBlockLine
            key={index}
            variant={
              line.startsWith('+')
                ? 'added'
                : line.startsWith('-')
                  ? 'removed'
                  : line.startsWith('@@')
                    ? 'highlighted'
                    : 'default'
            }
            className={cn(
              'group-data-[size=sm]/code-block:pl-6 after:start-2',
              line.startsWith('@@') && 'text-muted-foreground',
              line.startsWith('+') && 'bg-chart-2/10 after:text-chart-2',
            )}
          >
            {/^[+-]/.test(line) || (firstHunk >= 0 && line.startsWith(' '))
              ? line.slice(1)
              : line}
          </CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}

export function FilePatch({
  file,
  open,
  onOpenChange,
  children,
}: {
  file: RepoDiff['files'][number];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      className="group/file border-b last:border-b-0"
    >
      <CollapsibleTrigger
        render={
          <Button
            variant="ghost"
            className="h-9 w-full justify-start rounded-none bg-muted/40 font-mono text-xs font-normal"
          />
        }
      >
        <ChevronRightIcon className="size-3.5 text-muted-foreground transition-transform group-data-open/file:rotate-90" />
        <span className="min-w-0 flex-1 truncate text-left">{file.path}</span>
        {file.untracked ? (
          <span className="text-chart-2">New</span>
        ) : (
          <>
            <span className="text-chart-2">+{file.added}</span>
            <span className="text-destructive">−{file.removed}</span>
          </>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}
