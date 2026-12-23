import Link from "next/link";
import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  MenuIcon,
} from "@/components/common/contour";
import { BrandArt } from "@/components/common/brand-art";
import { BrandMark } from "@/components/common/logo";
import { SessionDemo } from "@/components/landing/session-demo";
import { WorkspaceSketch } from "@/components/landing/sketches";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { BRAND } from "@/lib/brand";
import { cn } from "@/lib/utils";

const SECTIONS = [
  { label: "Demo", href: "#demo" },
  { label: "Workspace", href: "#workspace" },
  { label: "FAQ", href: "#faq" },
] as const;

const FEATURES = [
  {
    id: "sessions",
    title: "Work in parallel",
    copy: `Give each task its own cloud machine. ${BRAND.name} can fix a bug on one branch while you build a feature on another.`,
  },
  {
    id: "side",
    title: "Ask a side question",
    copy: `Use /btw to ask why a test failed or how a file works. ${BRAND.name} answers without interrupting the main task.`,
  },
  {
    id: "review",
    title: "Review the change",
    copy: "Inspect the diff, try the app in the browser, and run your own tests before you merge.",
  },
] as const;

const QUESTIONS = [
  {
    id: "pricing",
    question: `How much does ${BRAND.name} cost?`,
    answer: `${BRAND.name} is free during beta. Each session includes a cloud workspace with an editor, terminal, and browser. We haven’t announced post-beta pricing yet.`,
  },
  {
    id: "github",
    question: "Do I need a GitHub account?",
    answer:
      "You can sign up with email and paste a public repository URL to get started. Connect GitHub to use private repositories or open pull requests.",
  },
  {
    id: "cloud",
    question: `Where does ${BRAND.name} run my code?`,
    answer:
      "Each session runs in its own cloud container. Your local checkout stays untouched, and you can work on several tasks at once.",
  },
  {
    id: "later",
    question: "Can I come back to a session later?",
    answer:
      "Yes. An idle workspace goes to sleep. Send another message to wake it up with your files and installed dependencies intact.",
  },
  {
    id: "merge",
    question: "Can I review the code before merging?",
    answer: `Yes. Inspect the diff in ${BRAND.name}, run your own checks, and review the pull request on GitHub before you merge.`,
  },
] as const;

function Wordmark({ large = false }: { large?: boolean }) {
  return (
    <Link
      href="/"
      aria-label={`${BRAND.name} home`}
      className={cn(
        "flex w-fit items-center [&_svg]:size-[1em]",
        large
          ? "gap-[0.25em] text-[clamp(32px,3vw,52px)] font-[630] tracking-[-0.067em] min-[396px]:max-md:text-[28px] max-[395px]:text-2xl leading-none"
          : "gap-[9px] text-[26px] font-[580] tracking-[-0.062em] max-md:gap-1.5 max-md:text-[23px] leading-none",
      )}
    >
      <BrandMark />
      {BRAND.name}
    </Link>
  );
}

function StartButton({ className }: { className?: string }) {
  return (
    <Button
      nativeButton={false}
      render={<Link href="/signup" />}
      className={cn(
        "group/start h-auto rounded-full font-[530] tracking-[-0.025em] hover:bg-primary/87",
        className,
      )}
    >
      Start for free
      <ArrowRightIcon className="size-[17px] transition-transform group-hover/start:translate-x-[3px]" />
    </Button>
  );
}

const linkClassName = "font-[510] transition-colors hover:text-primary";

/** The public landing page (Sketch): hero, a working example session, the workspace, FAQ and footer. */
export function LandingPage() {
  return (
    <div
      id="top"
      className="isolate min-h-svh overflow-x-clip tracking-[-0.022em] [--body:clamp(16px,1.2vw,19px)] [--edge:max(6.8vw,calc((100vw-1260px)/2))] [--scale:clamp(40px,4.15vw,69px)] [--space:clamp(84px,8.7vw,148px)] max-md:[--edge:5.4vw] max-md:[--scale:clamp(36px,8.5vw,49px)] max-md:[--space:64px]"
    >
      <header className="relative z-10 grid h-[clamp(78px,7vw,102px)] grid-cols-[1fr_auto_1fr] items-center gap-6 px-(--edge) text-[15px] max-[970px]:text-[14px] max-md:flex max-md:h-[66px] max-md:gap-4">
        <Wordmark />
        <nav
          aria-label="Main"
          className="flex gap-[clamp(20px,2.3vw,42px)] max-[970px]:gap-[17px] max-md:hidden"
        >
          {SECTIONS.map((section) => (
            <a key={section.href} href={section.href} className={linkClassName}>
              {section.label}
            </a>
          ))}
        </nav>
        <div className="flex items-center justify-self-end max-md:ml-auto">
          <Link href="/login" className={cn("flex items-center gap-1", linkClassName)}>
            Sign in
            <ArrowUpRightIcon className="size-3.5" />
          </Link>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Open menu"
                  className="-mr-2.5 ml-4 size-11 md:hidden"
                />
              }
            >
              <MenuIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {SECTIONS.map((section) => (
                <DropdownMenuItem key={section.href} render={<a href={section.href} />}>
                  {section.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <main>
        <section
          aria-labelledby="hero-title"
          className="relative mx-(--edge) pt-[clamp(65px,6.4vw,115px)] pb-[clamp(80px,7.6vw,135px)] max-md:flex max-md:flex-col max-md:items-center max-md:pt-0 max-md:pb-12 max-md:text-center"
        >
          <BrandArt
            sizes="(max-width: 768px) 95vw, 55vw"
            className="absolute top-[48%] -right-[1%] -z-10 w-[49%] -translate-y-1/2 contrast-[1.08] brightness-[1.03] mask-[radial-gradient(ellipse_51%_48%_at_52%_55%,black_55%,transparent_100%)] max-[1000px]:-right-[6%] max-md:relative max-md:top-auto max-md:right-0 max-md:mt-[max(-99px,-21%)] max-md:mb-[max(-72px,-15%)] max-md:w-[min(76%,340px)] max-md:translate-y-0"
          />
          <h1
            id="hero-title"
            className="-ml-[0.04em] text-[min(6.15vw,92px)] leading-[1.06] font-[385] tracking-[-0.065em] text-balance max-md:text-[min(11.8vw,72px)]"
          >
            Your AI engineer
            <br />
            in the cloud.
          </h1>
          <p className="mt-[26px] max-w-[min(46%,23em)] text-[clamp(18px,1.42vw,22px)] leading-[1.55] tracking-[-0.025em] text-balance text-muted-foreground max-[1000px]:max-w-1/2 max-md:mt-5 max-md:max-w-[24em] max-md:text-[17px]">
            Give {BRAND.name} a task in your repo. It writes the code, runs your tests, and opens a pull
            request for you to review.
          </p>
          <div className="mt-8 flex items-center gap-[clamp(23px,2.1vw,38px)] max-md:mt-[25px] max-[500px]:gap-[17px] max-[500px]:text-[14px]">
            <StartButton className="min-h-[52px] gap-[22px] px-[22px] text-base max-[500px]:min-h-[46px] max-[500px]:gap-2.5 max-[500px]:px-4 max-[500px]:text-[14px]" />
            <a href="#demo" className={cn("flex min-h-11 items-center gap-[7px]", linkClassName)}>
              Try the demo
              <ArrowDownIcon className="size-4" />
            </a>
          </div>
        </section>

        <SessionDemo />

        <section
          id="workspace"
          aria-labelledby="workspace-title"
          className="mx-(--edge) my-(--space) scroll-mt-[clamp(28px,6vh,80px)]"
        >
          <h2
            id="workspace-title"
            className="text-(length:--scale) leading-[1.07] font-normal tracking-[-0.058em] text-balance"
          >
            A workspace for every task.
          </h2>
          <div className="mt-[clamp(48px,5vw,84px)] grid grid-cols-3 gap-[6%] max-[1000px]:gap-[3%] max-md:grid-cols-1 max-md:gap-[38px]">
            {FEATURES.map((feature) => (
              <article
                key={feature.id}
                className="flex flex-col items-start min-[491px]:max-md:grid min-[491px]:max-md:grid-cols-[26%_1fr] min-[491px]:max-md:gap-x-6"
              >
                <WorkspaceSketch
                  subject={feature.id}
                  className="mb-[26px] -ml-[11px] w-[clamp(130px,12vw,190px)] min-[491px]:max-md:row-span-2 min-[491px]:max-md:m-0 min-[491px]:max-md:w-full max-[490px]:mb-[19px] max-[490px]:-ml-2.5 max-[490px]:w-[125px]"
                />
                <h3 className="text-[clamp(23px,1.9vw,31px)] leading-[1.07] font-[480] tracking-[-0.043em] text-balance">
                  {feature.title}
                </h3>
                <p className="mt-3.5 text-(length:--body) leading-[1.55] text-pretty text-muted-foreground">
                  {feature.copy}
                </p>
              </article>
            ))}
          </div>
        </section>

        <section
          id="faq"
          aria-labelledby="faq-title"
          className="mx-(--edge) grid scroll-mt-24 grid-cols-[39%_53%] justify-between border-t py-(--space) max-md:grid-cols-1 max-md:gap-[30px]"
        >
          <h2
            id="faq-title"
            className="max-w-[8em] text-(length:--scale) leading-[1.07] font-normal tracking-[-0.058em] text-balance max-md:max-w-[13em]"
          >
            Frequently asked questions
          </h2>
          <Accordion defaultValue={["pricing"]}>
            {QUESTIONS.map((item) => (
              <AccordionItem
                key={item.id}
                value={item.id}
                id={item.id}
                className="scroll-mt-[90px] first:**:data-[slot=accordion-trigger]:pt-[9px]"
              >
                <AccordionTrigger className="items-center gap-3.5 rounded-none border-0 py-[21px] text-[clamp(17px,1.32vw,21px)] font-[510] tracking-[-0.032em] hover:text-primary hover:no-underline **:data-[slot=accordion-trigger-icon]:size-[18px] aria-expanded:**:data-[slot=accordion-trigger-icon]:text-primary">
                  {item.question}
                </AccordionTrigger>
                <AccordionContent className="pb-6 text-(length:--body) leading-[1.55] text-muted-foreground">
                  {item.answer}
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>
      </main>

      <footer className="border-t bg-muted/60 px-(--edge) pt-[clamp(46px,5vw,88px)] pb-[50px] text-[15px]">
        <div className="grid grid-cols-[3fr_1fr_0.75fr] gap-8 pb-[clamp(44px,4.5vw,74px)] max-md:grid-cols-2 min-[396px]:max-md:gap-x-[18px] min-[396px]:max-md:gap-y-[34px] min-[396px]:max-md:text-[14px] max-[395px]:gap-x-3 max-[395px]:gap-y-7 max-[395px]:text-[13px]">
          <div className="max-md:col-span-full max-md:flex max-md:flex-wrap max-md:items-center max-md:justify-between max-md:gap-4">
            <Wordmark large />
            <StartButton className="mt-7 min-h-11 gap-3 px-[19px] text-[15px] max-md:mt-0 max-md:gap-[7px] max-md:text-[14px] min-[396px]:max-md:px-[15px] max-[395px]:px-[11px]" />
          </div>
          <nav aria-label="Product" className="flex flex-col items-start gap-3">
            <strong className="mb-[5px] font-[560]">Product</strong>
            <a href="#demo" className={cn(linkClassName, "font-[435] text-muted-foreground")}>
              Interactive demo
            </a>
            <a href="#workspace" className={cn(linkClassName, "font-[435] text-muted-foreground")}>
              Workspace
            </a>
            <a href="#faq" className={cn(linkClassName, "font-[435] text-muted-foreground")}>
              FAQ
            </a>
          </nav>
          <nav aria-label={BRAND.name} className="flex flex-col items-start gap-3">
            <strong className="mb-[5px] font-[560]">{BRAND.name}</strong>
            <a href="#pricing" className={cn(linkClassName, "font-[435] text-muted-foreground")}>
              Pricing
            </a>
            <Link href="/login" className={cn(linkClassName, "font-[435] text-muted-foreground")}>
              Sign in
            </Link>
          </nav>
        </div>
        <div className="flex items-center justify-between border-t pt-[19px] pb-[25px] text-muted-foreground">
          <small className="text-[14px]">
            © {new Date().getFullYear()} {BRAND.name}
          </small>
          <a
            href="#top"
            className={cn("flex min-h-9 items-center gap-1.5 text-[14px]", linkClassName, "font-[435]")}
          >
            Back to top
            <ArrowUpIcon className="size-[15px]" />
          </a>
        </div>
      </footer>
    </div>
  );
}
