'use client';

import { useReducedMotionConfig } from 'motion/react';
import Link from 'next/link';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CodeXmlIcon,
  FileDiffIcon,
  FileTextIcon,
  GitPullRequestIcon,
  PanelLeftIcon,
  PanelRightCloseIcon,
  PanelRightIcon,
  PlusIcon,
  ReviewIcon,
  RotateCcwIcon,
  SearchIcon,
  SquarePenIcon,
  SquareTerminalIcon,
} from '@/components/common/contour';
import { GitHubMark } from '@/components/common/github-mark';
import { WorkingMark } from '@/components/common/glyphs';
import { PullRequestChip } from '@/components/common/pull-request-chip';
import { BrandMark } from '@/components/common/logo';
import { SessionStatusIcon } from '@/components/common/session-status';
import { TooltipButton } from '@/components/common/tooltip-button';
import { DiffLines, FilePatch } from '@/components/session/file-patch';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@/components/ui/trace';
import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/utils';

import { DEMO_SESSIONS, type DemoSession } from './demo-sessions';

type Panel = 'changes' | 'terminal';
const navRow =
  'flex h-8 w-full min-w-0 items-center justify-start gap-2 px-2 text-[13px] font-normal';
const sessionGroups = Object.entries(
  Object.groupBy(DEMO_SESSIONS, item =>
    item.time === '1d' ? 'Yesterday' : 'Today',
  ),
);
const enter =
  'motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300';

const sidebarNav = (
  <>
    <Button
      nativeButton={false}
      render={<Link href="/signup" />}
      variant="outline"
      className={cn(navRow, 'mb-1.5 font-medium')}
    >
      <SquarePenIcon className="text-primary" /> New session
    </Button>
    <div className={navRow}>
      <SearchIcon className="size-4" /> Search
    </div>
    <div className={navRow}>
      <ReviewIcon className="size-4" /> Review
    </div>
  </>
);

function DemoSidebar({
  session,
  status,
  select,
  collapse,
}: {
  session: DemoSession;
  status: 'QUEUED' | 'RUNNING' | 'PR_OPEN';
  select: (session: DemoSession) => void;
  collapse: () => void;
}) {
  return (
    <aside className="hidden w-[22%] min-w-52 max-w-64 shrink-0 flex-col px-3 pt-2 pb-3 text-sidebar-foreground @min-[820px]/demo:flex">
      <div className="mb-3 flex h-12 items-center gap-2 pl-2 text-lg font-semibold tracking-tight">
        <BrandMark className="size-5" />
        {BRAND.name}
        <TooltipButton
          label="Hide sidebar"
          className="ml-auto text-muted-foreground"
          onClick={collapse}
        >
          <PanelLeftIcon />
        </TooltipButton>
      </div>
      {sidebarNav}
      {sessionGroups.map(([label, group]) => (
        <div key={label} className="mt-5 flex min-w-0 flex-col gap-0.5">
          <div className="mb-1 px-2 text-xs text-muted-foreground">{label}</div>
          {group.map(item => (
            <Button
              key={item.pr}
              variant="ghost"
              aria-current={session === item ? 'true' : undefined}
              className={cn(
                navRow,
                'hover:bg-sidebar-accent',
                session === item && 'bg-sidebar-accent font-medium',
              )}
              onClick={() => select(item)}
            >
              <SessionStatusIcon
                status={session === item ? status : 'PR_MERGED'}
              />
              <span className="truncate">{item.title}</span>
              <span className="ml-auto text-xs font-normal text-muted-foreground">
                {item.time}
              </span>
            </Button>
          ))}
        </div>
      ))}
    </aside>
  );
}

const tabClassName =
  'h-8 gap-1.5 px-2.5 text-[13px] font-normal data-active:bg-secondary group-data-[variant=default]/tabs-list:data-active:shadow-none dark:data-active:bg-secondary';

function DemoWorkspace({
  session,
  panel,
  change,
  close,
}: {
  session: DemoSession;
  panel: Panel;
  change: (value: Panel) => void;
  close: () => void;
}) {
  const [open, setOpen] = useState(true);
  const added = session.after.split('\n');
  const patch = ['-' + session.before, ...added.map(line => '+' + line)].join(
    '\n',
  );
  return (
    <Tabs
      value={panel}
      onValueChange={(value: unknown) => {
        if (value === 'changes' || value === 'terminal') {
          change(value);
        }
      }}
      className="min-w-0 flex-1 gap-0 @min-[820px]/demo:border-l motion-safe:animate-in motion-safe:fade-in"
    >
      <div className="flex h-14 items-center gap-1 border-b px-2">
        <TabsList
          aria-label="Session tools"
          className="gap-1 bg-transparent p-0"
        >
          <TabsTrigger value="changes" className={tabClassName}>
            <FileDiffIcon /> Changes
          </TabsTrigger>
          <TabsTrigger value="terminal" className={tabClassName}>
            <SquareTerminalIcon /> Terminal
          </TabsTrigger>
        </TabsList>
        <TooltipButton
          label="Back to conversation"
          className="ml-auto text-muted-foreground"
          onClick={close}
        >
          <PanelRightCloseIcon />
        </TooltipButton>
      </div>
      <TabsContent value="changes" className="min-w-0 p-4">
        <div className="mb-4 flex items-center gap-2 text-sm font-medium">
          <GitPullRequestIcon className="size-4 shrink-0 text-chart-2" />
          {session.title}{' '}
          <span className="text-muted-foreground">#{session.pr}</span>
        </div>
        <div className="overflow-hidden rounded-lg border">
          <FilePatch
            file={{ path: session.file, added: added.length, removed: 1 }}
            open={open}
            onOpenChange={setOpen}
          >
            <DiffLines chunk={patch} wrap />
          </FilePatch>
        </div>
        <Button
          variant="ghost"
          className="mt-3 w-full justify-start gap-2 px-2 text-[13px]"
          onClick={() => change('terminal')}
        >
          <CircleCheckIcon className="text-chart-2" /> All{' '}
          {session.tests.length} checks passed
          <ChevronRightIcon className="ml-auto text-muted-foreground" />
        </Button>
      </TabsContent>
      <TabsContent
        value="terminal"
        className="min-w-0 p-4 font-mono text-[13px] leading-6 tracking-normal"
      >
        <p className="mb-4">
          <span className="text-muted-foreground">~/web $ </span>
          {session.command}
        </p>
        {session.tests.map(test => (
          <div key={test} className="flex gap-2">
            <CheckIcon className="mt-1 size-4 shrink-0 text-chart-2" />
            {test}
          </div>
        ))}
        <p className="mt-4 text-muted-foreground">
          {session.tests.length} passed
        </p>
      </TabsContent>
    </Tabs>
  );
}

const STEPS = [
  { label: 'Checking the code', delay: 750 },
  { label: 'Updating code', delay: 1600 },
  { label: 'Running tests', delay: 950 },
  { label: 'Opening pull request', delay: 1250 },
];
const DONE = STEPS.length;

// Reserve the final content's space so the composer stays still during playback.
function DemoStep({
  current,
  index,
  children,
}: {
  current: number;
  index: number;
  children: ReactNode;
}) {
  return (
    <div className="relative">
      {current === index && (
        <div className="absolute inset-x-0 top-0 flex items-center gap-2 text-sm text-muted-foreground">
          <WorkingMark />
          <span className="shimmer">{STEPS[index].label}</span>
        </div>
      )}
      <div className={current > index ? enter : 'invisible'}>{children}</div>
    </div>
  );
}

function TraceAction({
  icon,
  children,
  onClick,
}: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="flex max-w-full rounded-md"
      onClick={onClick}
    >
      <TraceLine>
        <TraceIcon>{icon}</TraceIcon>
        <TraceTitle>{children}</TraceTitle>
        <ChevronRightIcon className="size-3.5 shrink-0" />
      </TraceLine>
    </button>
  );
}

function Conversation({
  session,
  step,
  inspect,
}: {
  session: DemoSession;
  step: number;
  inspect: (panel: Panel) => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[710px] flex-1 flex-col px-5 pt-7 pb-4 @min-[560px]/demo:px-8 @min-[820px]/demo:pt-9">
      <Bubble
        variant="muted"
        align="end"
        className={cn('mb-6 max-w-[min(91%,30rem)]', enter)}
      >
        <BubbleContent className="px-4 py-2.5 text-[15px] leading-[1.55]">
          {session.request}
        </BubbleContent>
      </Bubble>
      <div className="mb-3 flex items-center gap-2 font-semibold">
        <BrandMark className="size-5" /> {BRAND.name}
      </div>
      <div className="flex flex-col gap-3 text-[15px] leading-[1.55]">
        <Trace>
          <TraceLine>
            <TraceIcon>
              <FileTextIcon />
            </TraceIcon>
            <TraceTitle>Read {session.file}</TraceTitle>
          </TraceLine>
        </Trace>
        <DemoStep current={step} index={0}>
          <p className="text-pretty">{session.diagnosis}</p>
        </DemoStep>
        <Trace className="gap-2.5">
          <DemoStep current={step} index={1}>
            <TraceAction
              icon={<CodeXmlIcon />}
              onClick={() => inspect('changes')}
            >
              Edited {session.file}
            </TraceAction>
          </DemoStep>
          <DemoStep current={step} index={2}>
            <TraceAction
              icon={<SquareTerminalIcon />}
              onClick={() => inspect('terminal')}
            >
              Ran <code className="text-[13px]">{session.command}</code>
            </TraceAction>
          </DemoStep>
        </Trace>
        <DemoStep current={step} index={3}>
          <div className="flex flex-col items-start gap-3">
            <p className="text-pretty">{session.result}</p>
            <PullRequestChip
              title={session.title}
              number={session.pr}
              onClick={() => inspect('changes')}
            />
          </div>
        </DemoStep>
      </div>
      <div className="mt-auto pt-7">
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Choose a follow-up for the demo"
            className="flex min-h-15 w-full items-center gap-3 rounded-3xl border border-input bg-background px-3 text-left text-[15px] text-muted-foreground shadow-[0_2px_7px_#1519280a,0_4px_14px_#15192806] transition-colors hover:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <PlusIcon className="ml-1 size-[18px] text-foreground" />
            Message {BRAND.name}
            <span className="ml-auto grid size-8 place-items-center rounded-full bg-primary text-primary-foreground">
              <ArrowUpIcon className="size-4" />
            </span>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            sideOffset={8}
            className="rounded-xl p-1.5"
          >
            <DropdownMenuItem onClick={() => inspect('changes')}>
              <FileDiffIcon /> Show me what changed
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => inspect('terminal')}>
              <SquareTerminalIcon /> Show me the test results
            </DropdownMenuItem>
            <DropdownMenuItem render={<Link href="/signup" />}>
              <SquarePenIcon /> Start my own session
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="mt-2.5 flex items-center gap-1.5 px-2 text-xs text-muted-foreground">
          <GitHubMark className="size-3.5" /> web{' '}
          <span className="opacity-60">/</span>
          <span className="truncate">
            {BRAND.branchPrefix}/{session.branch}
          </span>
        </div>
      </div>
    </div>
  );
}

export function SessionDemo() {
  const [session, setSession] = useState<DemoSession>(DEMO_SESSIONS[0]);
  const [collapsed, setCollapsed] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [step, setStep] = useState(0);
  const [visible, setVisible] = useState(false);
  const frame = useRef<HTMLElement>(null);
  const reduceMotion = useReducedMotionConfig();
  const finished = step === DONE;

  useEffect(() => {
    const element = frame.current;
    if (!element || finished) {
      return;
    }
    const threshold = 0.25;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.intersectionRatio >= threshold),
      { threshold },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [finished]);

  useEffect(() => {
    if (!visible || finished) {
      return;
    }
    const timer = window.setTimeout(
      () => setStep(reduceMotion ? DONE : step + 1),
      reduceMotion ? 0 : STEPS[step].delay,
    );
    return () => window.clearTimeout(timer);
  }, [session, step, visible, finished, reduceMotion]);

  function select(next: DemoSession) {
    setSession(next);
    setPanel(null);
    setStep(0);
  }

  function inspect(next: Panel) {
    setStep(DONE);
    setPanel(next);
    if (frame.current && frame.current.getBoundingClientRect().top < 0) {
      frame.current.scrollIntoView({ block: 'start' });
    }
  }

  const sidebar = !panel && !collapsed;
  return (
    <section
      ref={frame}
      id="demo"
      aria-label="Interactive example session"
      className="@container/demo mx-(--edge) flex scroll-my-[8vh] overflow-hidden rounded-[18px] bg-sidebar text-sm tracking-[-0.018em] shadow-[0_2px_6px_#14182a08,0_24px_64px_-20px_#19214426] ring-1 ring-border"
    >
      {sidebar && (
        <DemoSidebar
          session={session}
          status={finished ? 'PR_OPEN' : visible ? 'RUNNING' : 'QUEUED'}
          select={select}
          collapse={() => setCollapsed(true)}
        />
      )}
      <div
        className={cn(
          'flex min-h-[570px] min-w-0 flex-1 overflow-hidden bg-background @min-[560px]/demo:m-2 @min-[560px]/demo:rounded-xl @min-[560px]/demo:shadow-xs @min-[560px]/demo:ring-1 @min-[560px]/demo:ring-border @min-[1000px]/demo:min-h-[620px]',
          sidebar && '@min-[820px]/demo:ml-0',
        )}
      >
        <div
          className={cn(
            'flex min-w-0 flex-1 flex-col',
            panel && '@max-[820px]/demo:hidden',
          )}
        >
          <header className="flex h-14 shrink-0 items-center gap-1 border-b px-3">
            <BrandMark className="ml-1 size-4 @min-[820px]/demo:hidden" />
            {!panel && collapsed && (
              <TooltipButton
                label="Show sidebar"
                className="hidden text-muted-foreground @min-[820px]/demo:inline-flex"
                onClick={() => setCollapsed(false)}
              >
                <PanelLeftIcon />
              </TooltipButton>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    className="min-w-0 shrink gap-2 px-2 font-semibold"
                  />
                }
              >
                <span className="truncate">{session.title}</span>
                <ChevronDownIcon className="text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-56">
                {DEMO_SESSIONS.map(item => (
                  <DropdownMenuItem key={item.pr} onClick={() => select(item)}>
                    {item.title}
                    {session === item && <CheckIcon className="ml-auto" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <div className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground">
              {finished ? (
                <TooltipButton
                  label="Replay demo"
                  onClick={() => select(session)}
                >
                  <RotateCcwIcon />
                </TooltipButton>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="px-2 text-xs font-normal"
                  onClick={() => setStep(DONE)}
                >
                  Skip
                </Button>
              )}
              {!panel && (
                <TooltipButton
                  label="Open workspace"
                  onClick={() => inspect('changes')}
                >
                  <PanelRightIcon />
                </TooltipButton>
              )}
            </div>
          </header>
          <Conversation
            key={session.pr}
            session={session}
            step={step}
            inspect={inspect}
          />
        </div>

        {panel && (
          <DemoWorkspace
            session={session}
            panel={panel}
            change={setPanel}
            close={() => setPanel(null)}
          />
        )}
      </div>
    </section>
  );
}
