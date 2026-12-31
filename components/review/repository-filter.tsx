'use client';

import { useState } from 'react';

import { ChevronDownIcon } from '@/components/common/contour';
import { CommandPopoverContent } from '@/components/common/command-popover';
import { GitHubMark } from '@/components/common/github-mark';
import {
  RepositoryCommand,
  type RepositoryPage,
} from '@/components/common/repository-command';
import { Button } from '@/components/ui/button';
import { CommandItem } from '@/components/ui/command';
import { Popover, PopoverTrigger } from '@/components/ui/popover';
import { REVIEW_REPO_LIMIT } from '@/lib/github/pull-request-review';

type FilterProps = {
  page?: RepositoryPage;
  value: string | null;
  onChange: (repo: string | null) => void;
};

export function RepositoryFilter({ page, value, onChange }: FilterProps) {
  const [open, setOpen] = useState(false);
  const recent = (page?.repositories.length ?? 0) > REVIEW_REPO_LIMIT;
  const label = recent ? 'Recent repositories' : 'All repositories';
  const choose = (next: string | null) => {
    onChange(next);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={!page}
        render={
          <Button
            variant="ghost"
            size="sm"
            className="min-w-0 max-w-44 sm:max-w-72"
          />
        }
      >
        <GitHubMark className="text-muted-foreground" />
        <span className="truncate">
          {value ?? (recent ? 'Recent repos' : 'All repos')}
        </span>
        <ChevronDownIcon
          data-icon="inline-end"
          className="text-muted-foreground"
        />
      </PopoverTrigger>
      <CommandPopoverContent align="end">
        <RepositoryCommand
          page={page}
          value={value}
          onSelect={repo => choose(repo.fullName)}
        >
          <CommandItem
            value={label}
            data-checked={!value}
            onSelect={() => choose(null)}
          >
            <span className="flex flex-col">
              {label}
              {recent && (
                <span className="text-xs text-muted-foreground">
                  {REVIEW_REPO_LIMIT} most recently pushed
                </span>
              )}
            </span>
          </CommandItem>
        </RepositoryCommand>
      </CommandPopoverContent>
    </Popover>
  );
}
