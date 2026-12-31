'use client';

import { MessageSquareIcon } from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';

import { Markdown } from '@/components/chat/markdown';
import {
  CircleCheckIcon,
  ChevronRightIcon,
  DiffIcon,
  RotateCcwIcon,
} from '@/components/common/contour';
import { isComposing } from '@/components/prompt-input/text';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  parseCommentSegments,
  type ReviewThread,
} from '@/lib/github/pull-request-review';
import { timeAgo } from '@/lib/sessions/time';
import { cn } from '@/lib/utils';

function SuggestionBlock({
  originalLines,
  suggestedLines,
}: {
  originalLines: readonly string[];
  suggestedLines: readonly string[];
}) {
  return (
    <div className="my-2 overflow-hidden rounded-md border border-border font-mono text-xs">
      <div className="border-b border-border bg-muted/50 px-2.5 py-1 font-sans text-muted-foreground">
        Suggested change
      </div>
      {originalLines.map((line, index) => (
        <div
          key={`orig-${index}`}
          className="bg-destructive/10 px-2.5 py-0.5 break-words whitespace-pre-wrap text-foreground/80"
        >
          <span className="mr-2 select-none text-destructive">-</span>
          {line}
        </div>
      ))}
      {suggestedLines.map((line, index) => (
        <div
          key={`sugg-${index}`}
          className="bg-chart-2/10 px-2.5 py-0.5 break-words whitespace-pre-wrap text-foreground/95"
        >
          <span className="mr-2 select-none text-chart-2">+</span>
          {line}
        </div>
      ))}
    </div>
  );
}

function CommentBody({
  body,
  originalLines = [],
}: {
  body: string;
  originalLines?: readonly string[];
}) {
  const segments = parseCommentSegments(body);
  if (!segments.length) {
    return null;
  }
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      {segments.map((segment, index) =>
        segment.type === 'suggestion' ? (
          <SuggestionBlock
            key={index}
            originalLines={originalLines}
            suggestedLines={segment.lines}
          />
        ) : (
          <Markdown key={index} mode="static">
            {segment.text}
          </Markdown>
        ),
      )}
    </div>
  );
}

type DraftStore = {
  bodies: ReadonlyMap<string, string>;
  write: (key: string, body: string) => void;
};

const Drafts = createContext<DraftStore | null>(null);

// Keep text above virtualized files and tab panels. Only composers subscribe to edits.
export function CommentDrafts({ children }: { children: ReactNode }) {
  const [bodies, setBodies] = useState(() => new Map<string, string>());
  const write = (key: string, body: string) =>
    setBodies(current => {
      const next = new Map(current);
      if (body) {
        next.set(key, body);
      } else {
        next.delete(key);
      }
      return next;
    });
  return <Drafts value={{ bodies, write }}>{children}</Drafts>;
}

export function PrCommentComposer({
  draftKey,
  busy,
  hasPendingReview,
  mode,
  suggestionSeed = '',
  onCancel,
  onSubmit,
  className,
}: {
  draftKey: string;
  busy: boolean;
  hasPendingReview: boolean;
  mode: 'thread' | 'reply';
  suggestionSeed?: string;
  onCancel: () => void;
  onSubmit: (body: string, pending: boolean, onSuccess: () => void) => void;
  className?: string;
}) {
  const drafts = useContext(Drafts);
  if (!drafts) {
    throw new Error('PrCommentComposer requires CommentDrafts.');
  }
  const { bodies, write } = drafts;
  const body = bodies.get(draftKey) ?? '';
  const setBody = (value: string) => write(draftKey, value);
  const cancel = () => {
    setBody('');
    onCancel();
  };
  const primaryPending = mode === 'thread';

  const trimmed = body.trim();
  const canSubmit = !busy && !!trimmed;
  function submit(pending: boolean) {
    if (!canSubmit) {
      return;
    }
    onSubmit(trimmed, pending, () => setBody(''));
  }

  const insertSuggestion = () => {
    const block = `\`\`\`suggestion\n${suggestionSeed}\n\`\`\`\n`;
    setBody(!body ? block : `${body.replace(/\n?$/, '\n')}${block}`);
  };

  return (
    <form
      className={cn(
        'flex flex-col gap-2.5 rounded-lg border bg-background p-3 font-sans shadow-xs',
        className,
      )}
      onSubmit={event => {
        event.preventDefault();
        submit(primaryPending);
      }}
    >
      <Textarea
        autoFocus={!body}
        readOnly={busy}
        value={body}
        onChange={event => setBody(event.target.value)}
        placeholder={
          mode === 'reply' ? 'Write a reply…' : 'Leave a review comment…'
        }
        rows={3}
        className="min-h-18 text-sm"
        onKeyDown={event => {
          if (isComposing(event.nativeEvent)) {
            return;
          }
          if (event.key === 'Escape' && !busy) {
            event.stopPropagation();
            cancel();
          }
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit(primaryPending);
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        {suggestionSeed && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-muted-foreground"
            disabled={busy}
            onClick={insertSuggestion}
          >
            <DiffIcon />
            Suggest change
          </Button>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={cancel}
          >
            Cancel
          </Button>
          {mode === 'thread' && !hasPendingReview && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canSubmit}
              onClick={() => submit(false)}
            >
              Add single comment
            </Button>
          )}
          <Button type="submit" size="xs" disabled={!canSubmit}>
            {mode === 'reply'
              ? 'Reply'
              : hasPendingReview
                ? 'Add review comment'
                : 'Start a review'}
          </Button>
        </div>
      </div>
    </form>
  );
}

export function PrCommentThread({
  thread,
  originalLines = [],
  anchor,
  replying,
  resolving,
  onReply,
  onResolve,
  className,
}: {
  thread: ReviewThread;
  originalLines?: readonly string[];
  anchor?: ReactNode;
  replying: boolean;
  resolving: boolean;
  onReply: (commentId: string, body: string, onSuccess: () => void) => void;
  onResolve: (threadId: string, resolved: boolean) => void;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const collapsed = thread.isResolved && !expanded;
  const { id: threadId } = thread;
  const rootCommentId = thread.comments[0]?.id;

  if (collapsed) {
    return (
      <div
        className={cn(
          'flex min-w-0 items-center gap-2 rounded-lg border bg-muted/30 px-2 py-1',
          className,
        )}
      >
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={false}
          onClick={() => setExpanded(true)}
          className="min-w-0 flex-1 justify-start gap-2 font-normal text-muted-foreground"
        >
          <ChevronRightIcon className="size-3.5" />
          <Badge variant="outline" className="text-[11px]">
            Resolved
          </Badge>
          <span className="truncate">
            {thread.comments[0]?.author?.login ?? 'unknown'} ·{' '}
            {thread.comments.length}{' '}
            {thread.comments.length === 1 ? 'comment' : 'comments'}
          </span>
        </Button>
        {anchor}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-3 rounded-lg border bg-background p-3.5 font-sans',
        className,
      )}
    >
      {(anchor || thread.isResolved || thread.isOutdated) && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {anchor}
          {thread.isOutdated && <Badge variant="secondary">Outdated</Badge>}
          {thread.isResolved && <Badge variant="outline">Resolved</Badge>}
        </div>
      )}
      <div className="flex flex-col gap-3">
        {thread.comments.map(comment => (
          <div key={comment.id} className="flex min-w-0 gap-2.5">
            <Avatar className="mt-0.5 size-6 shrink-0">
              <AvatarImage
                src={comment.author?.avatarUrl}
                alt={comment.author?.login ?? ''}
              />
              <AvatarFallback className="text-[10px]">
                {(comment.author?.login ?? '?').charAt(0).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium text-foreground">
                  {comment.author?.login ?? 'ghost'}
                </span>
                <span className="text-muted-foreground">
                  {timeAgo(comment.createdAt)}
                </span>
                {comment.pending && <Badge variant="secondary">Pending</Badge>}
              </div>
              <CommentBody body={comment.body} originalLines={originalLines} />
            </div>
          </div>
        ))}
      </div>
      {replyOpen && rootCommentId && thread.viewerCanReply ? (
        <PrCommentComposer
          draftKey={`reply:${rootCommentId}`}
          busy={replying}
          hasPendingReview={false}
          mode="reply"
          suggestionSeed={originalLines.join('\n')}
          onCancel={() => setReplyOpen(false)}
          onSubmit={(body, _, clear) =>
            onReply(rootCommentId, body, () => {
              clear();
              setReplyOpen(false);
            })
          }
        />
      ) : (
        <div className="flex items-center gap-1.5 border-t pt-2">
          {rootCommentId && thread.viewerCanReply && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setReplyOpen(true)}
            >
              <MessageSquareIcon />
              Reply
            </Button>
          )}
          {threadId &&
            (thread.isResolved
              ? thread.viewerCanUnresolve
              : thread.viewerCanResolve) && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={resolving}
                onClick={() => onResolve(threadId, !thread.isResolved)}
              >
                {thread.isResolved ? <RotateCcwIcon /> : <CircleCheckIcon />}
                {thread.isResolved ? 'Unresolve' : 'Resolve'}
              </Button>
            )}
        </div>
      )}
    </div>
  );
}
