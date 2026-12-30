"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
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
  XIcon,
} from "@/components/common/contour";
import { GitHubMark } from "@/components/common/github-mark";
import { WorkingMark } from "@/components/common/glyphs";
import { PullRequestChip } from "@/components/common/pull-request-chip";
import { BrandMark } from "@/components/common/logo";
import { SessionStatusIcon } from "@/components/common/session-status";
import { TooltipButton } from "@/components/common/tooltip-button";
import { DEMO_SESSIONS, type DemoSession } from "@/components/landing/demo-sessions";
import { DiffLines, FilePatch } from "@/components/session/file-patch";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Trace, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";

type Panel = "changes" | "terminal";
const navRow = "h-8 w-full min-w-0 justify-start gap-2 px-2 text-[13px] font-normal hover:bg-sidebar-accent";
const enter =
  "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300";

function DemoSidebar({
  session,
  working,
  select,
  collapse,
  review,
}: {
  session: DemoSession;
  working: boolean;
  select: (session: DemoSession) => void;
  collapse: () => void;
  review: () => void;
}) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const visible = DEMO_SESSIONS.filter((item) =>
    item.title.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <aside className="hidden w-[22%] min-w-52 max-w-64 shrink-0 flex-col px-3 pt-2 pb-3 text-sidebar-foreground @min-[820px]/demo:flex">
      <div className="mb-3 flex h-12 items-center gap-2 pl-2 text-lg font-semibold tracking-tight">
        <BrandMark className="size-5" />
        {BRAND.name}
        <TooltipButton label="Hide sidebar" className="ml-auto text-muted-foreground" onClick={collapse}>
          <PanelLeftIcon />
        </TooltipButton>
      </div>
      <Button
        nativeButton={false}
        render={<Link href="/signup" />}
        variant="outline"
        className={cn(navRow, "mb-1.5 font-medium")}
      >
        <SquarePenIcon className="text-primary" /> New session
      </Button>
      {searching ? (
        <InputGroup className="h-8 bg-background">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            autoFocus
            aria-label="Search example sessions"
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                setSearching(false);
              }
              if (event.key === "Enter" && visible[0]) {
                select(visible[0]);
              }
            }}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              aria-label="Close search"
              onClick={() => {
                setQuery("");
                setSearching(false);
              }}
            >
              <XIcon />
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      ) : (
        <Button variant="ghost" className={navRow} onClick={() => setSearching(true)}>
          <SearchIcon /> Search
        </Button>
      )}
      <Button variant="ghost" className={navRow} onClick={review}>
        <ReviewIcon /> Review
      </Button>
      {["Today", "Yesterday"].map((label, index) => {
        const group = visible.filter((item) => (item.time === "1d") === (index === 1));
        return group.length ? (
          <div key={label} className="mt-5 flex min-w-0 flex-col gap-0.5">
            <div className="mb-1 px-2 text-xs text-muted-foreground">{label}</div>
            {group.map((item) => (
              <Button
                key={item.pr}
                variant="ghost"
                aria-current={session === item ? "true" : undefined}
                className={cn(navRow, session === item && "bg-sidebar-accent font-medium")}
                onClick={() => select(item)}
              >
                <SessionStatusIcon
                  status={session === item ? (working ? "working" : "pr-open") : "pr-merged"}
                />
                <span className="truncate">{item.title}</span>
                <span className="ml-auto text-xs font-normal text-muted-foreground">{item.time}</span>
              </Button>
            ))}
          </div>
        ) : null;
      })}
      {!visible.length && <p className="px-2 pt-5 text-xs text-muted-foreground">No matching sessions</p>}
    </aside>
  );
}

function Workspace({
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
  const added = session.after.split("\n");
  return (
    <Tabs
      value={panel}
      onValueChange={(value) => change(value as Panel)}
      className="min-w-0 flex-1 gap-0 @min-[820px]/demo:border-l motion-safe:animate-in motion-safe:fade-in"
    >
      <div className="flex h-14 items-center gap-1 border-b px-2">
        <TabsList aria-label="Session tools" className="gap-1 bg-transparent p-0">
          <TabsTrigger
            value="changes"
            className="h-8 gap-1.5 px-2.5 text-[13px] font-normal data-active:bg-secondary group-data-[variant=default]/tabs-list:data-active:shadow-none dark:data-active:bg-secondary"
          >
            <FileDiffIcon /> Changes
          </TabsTrigger>
          <TabsTrigger
            value="terminal"
            className="h-8 gap-1.5 px-2.5 text-[13px] font-normal data-active:bg-secondary group-data-[variant=default]/tabs-list:data-active:shadow-none dark:data-active:bg-secondary"
          >
            <SquareTerminalIcon /> Terminal
          </TabsTrigger>
        </TabsList>
        <TooltipButton label="Back to conversation" className="ml-auto text-muted-foreground" onClick={close}>
          <PanelRightCloseIcon />
        </TooltipButton>
      </div>
      <TabsContent value="changes" className="min-w-0 p-4">
        <div className="mb-4 flex items-center gap-2 text-sm font-medium">
          <GitPullRequestIcon className="size-4 shrink-0 text-chart-2" />
          {session.title} <span className="text-muted-foreground">#{session.pr}</span>
        </div>
        <div className="overflow-hidden rounded-lg border">
          <FilePatch
            file={{ path: session.file, added: added.length, removed: 1 }}
            open={open}
            onOpenChange={setOpen}
          >
            <DiffLines chunk={["-" + session.before, ...added.map((line) => "+" + line)].join("\n")} wrap />
          </FilePatch>
        </div>
        <Button
          variant="ghost"
          className="mt-3 w-full justify-start gap-2 px-2 text-[13px]"
          onClick={() => change("terminal")}
        >
          <CircleCheckIcon className="text-chart-2" /> All {session.tests.length} checks passed
          <ChevronRightIcon className="ml-auto text-muted-foreground" />
        </Button>
      </TabsContent>
      <TabsContent value="terminal" className="min-w-0 p-4 font-mono text-[13px] leading-6 tracking-normal">
        <p className="mb-4">
          <span className="text-muted-foreground">~/web $ </span>
          {session.command}
        </p>
        {session.tests.map((test) => (
          <div key={test} className="flex gap-2">
            <CheckIcon className="mt-1 size-4 shrink-0 text-chart-2" />
            {test}
          </div>
        ))}
        <p className="mt-4 text-muted-foreground">{session.tests.length} passed</p>
      </TabsContent>
    </Tabs>
  );
}

const delays = [750, 1600, 950, 1250];
const done = delays.length;

function Working({ label }: { label: string }) {
  return (
    <div className="absolute inset-x-0 top-0 flex items-center gap-2 text-sm text-muted-foreground">
      <WorkingMark />
      <span className="shimmer">{label}</span>
    </div>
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
      <Bubble variant="muted" align="end" className={cn("mb-6 max-w-[min(91%,30rem)]", enter)}>
        <BubbleContent className="px-4 py-2.5 text-[15px] leading-[1.55]">{session.request}</BubbleContent>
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
        {/* Keep each step's space so the composer and the page below stay still during playback. */}
        <div className="relative">
          {step === 0 && <Working label="Checking the code" />}
          <p className={cn("text-pretty", step >= 1 ? enter : "invisible")}>{session.diagnosis}</p>
        </div>
        <Trace className="gap-2.5">
          <div className="relative">
            {step === 1 && <Working label="Updating code" />}
            <button
              className={cn("flex max-w-full rounded-md", step >= 2 ? enter : "invisible")}
              onClick={() => inspect("changes")}
            >
              <TraceLine>
                <TraceIcon>
                  <CodeXmlIcon />
                </TraceIcon>
                <TraceTitle>Edited {session.file}</TraceTitle>
                <ChevronRightIcon className="size-3.5 shrink-0" />
              </TraceLine>
            </button>
          </div>
          <div className="relative">
            {step === 2 && <Working label="Running tests" />}
            <button
              className={cn("flex max-w-full rounded-md", step >= 3 ? enter : "invisible")}
              onClick={() => inspect("terminal")}
            >
              <TraceLine>
                <TraceIcon>
                  <SquareTerminalIcon />
                </TraceIcon>
                <TraceTitle>
                  Ran <code className="text-[13px]">{session.command}</code>
                </TraceTitle>
                <ChevronRightIcon className="size-3.5 shrink-0" />
              </TraceLine>
            </button>
          </div>
        </Trace>
        <div className="relative">
          {step === 3 && <Working label="Opening pull request" />}
          <div className={cn("flex flex-col items-start gap-3", step === done ? enter : "invisible")}>
            <p className="text-pretty">{session.result}</p>
            <PullRequestChip title={session.title} number={session.pr} onClick={() => inspect("changes")} />
          </div>
        </div>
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
          <DropdownMenuContent side="top" align="start" sideOffset={8} className="rounded-xl p-1.5">
            <DropdownMenuItem onClick={() => inspect("changes")}>
              <FileDiffIcon /> Show me what changed
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => inspect("terminal")}>
              <SquareTerminalIcon /> Show me the test results
            </DropdownMenuItem>
            <DropdownMenuItem render={<Link href="/signup" />}>
              <SquarePenIcon /> Start my own session
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="mt-2.5 flex items-center gap-1.5 px-2 text-xs text-muted-foreground">
          <GitHubMark className="size-3.5" /> web <span className="opacity-60">/</span>
          <span className="truncate">agent/{session.branch}</span>
        </div>
      </div>
    </div>
  );
}

/** A self-contained walkthrough. Keep the conversation in view until someone opens a tool. */
export function SessionDemo() {
  const [session, setSession] = useState<DemoSession>(DEMO_SESSIONS[0]);
  const [collapsed, setCollapsed] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [step, setStep] = useState(0);
  const [visible, setVisible] = useState(false);
  const frame = useRef<HTMLElement>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      threshold: 0.25,
    });
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || step === done) {
      return;
    }
    const reduced =
      matchMedia("(prefers-reduced-motion: reduce)").matches ||
      document.documentElement.hasAttribute("data-reduce-motion");
    const timer = window.setTimeout(() => setStep(reduced ? done : step + 1), reduced ? 0 : delays[step]);
    return () => window.clearTimeout(timer);
  }, [session, step, visible]);

  function select(next: DemoSession) {
    setSession(next);
    setPanel(null);
    setStep(0);
  }

  function inspect(next: Panel) {
    setStep(done);
    setPanel(next);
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
          working={step < done}
          select={select}
          collapse={() => setCollapsed(true)}
          review={() => inspect("changes")}
        />
      )}
      <div
        className={cn(
          "flex min-h-[570px] min-w-0 flex-1 overflow-hidden bg-background @min-[560px]/demo:m-2 @min-[560px]/demo:rounded-xl @min-[560px]/demo:shadow-xs @min-[560px]/demo:ring-1 @min-[560px]/demo:ring-border @min-[1000px]/demo:min-h-[620px]",
          sidebar && "@min-[820px]/demo:ml-0",
        )}
      >
        <div className={cn("flex min-w-0 flex-1 flex-col", panel && "@max-[820px]/demo:hidden")}>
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
                render={<Button variant="ghost" className="min-w-0 shrink gap-2 px-2 font-semibold" />}
              >
                <span className="truncate">{session.title}</span>
                <ChevronDownIcon className="text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-56">
                {DEMO_SESSIONS.map((item) => (
                  <DropdownMenuItem key={item.pr} onClick={() => select(item)}>
                    {item.title}
                    {session === item && <CheckIcon className="ml-auto" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <div className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground">
              {step === done ? (
                <TooltipButton label="Replay demo" onClick={() => select(session)}>
                  <RotateCcwIcon />
                </TooltipButton>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="px-2 text-xs font-normal"
                  onClick={() => setStep(done)}
                >
                  Skip
                </Button>
              )}
              {!panel && (
                <TooltipButton label="Open workspace" onClick={() => inspect("changes")}>
                  <PanelRightIcon />
                </TooltipButton>
              )}
            </div>
          </header>
          <Conversation key={session.pr} session={session} step={step} inspect={inspect} />
        </div>
        {panel && (
          <Workspace session={session} panel={panel} change={setPanel} close={() => setPanel(null)} />
        )}
      </div>
    </section>
  );
}
