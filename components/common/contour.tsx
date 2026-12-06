import { forwardRef, type ReactNode, type SVGProps } from "react";

// Contour is drawn on a 20-unit grid. Keep the stroke on the group so a
// control's outer SVG styles cannot change the weight of the artwork.
type IconProps = SVGProps<SVGSVGElement> & { size?: number | string };

function contour(name: string, drawing: ReactNode) {
  const Icon = forwardRef<SVGSVGElement, IconProps>(function Contour(
    {
      size = 24,
      color = "currentColor",
      strokeWidth = 1.6,
      children,
      ...props
    },
    ref,
  ) {
    const labeled =
      props["aria-label"] || props["aria-labelledby"] || props.role || children;
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 20 20"
        stroke={color}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={labeled ? undefined : true}
        {...props}
      >
        {children}
        <g strokeWidth={strokeWidth}>{drawing}</g>
      </svg>
    );
  });
  Icon.displayName = name;
  return Icon;
}

export const PanelLeftIcon = contour(
  "PanelLeft",
  <>
    <rect x="1.8" y="3" width="16.4" height="14" rx="3.5" />
    <path d="M7.3 3v14M4.6 7v2.5" />
  </>,
);
export const SquarePenIcon = contour(
  "SquarePen",
  <>
    <path d="M10 2.5H7c-3.3 0-4.5 1.2-4.5 4.5v6c0 3.3 1.2 4.5 4.5 4.5h6c3.3 0 4.5-1.2 4.5-4.5v-3" />
    <path d="m8 12 .8-3 6.5-6.5a1.7 1.7 0 0 1 2.4 2.4l-6.5 6.5Z" />
  </>,
);
export const SearchIcon = contour(
  "Search",
  <>
    <circle cx="8.7" cy="8.7" r="6.45" />
    <path d="m13.6 13.6 4.15 4.15" />
  </>,
);
export const ReviewIcon = contour(
  "Review",
  <>
    <rect x="2" y="3" width="16" height="14" rx="3.2" />
    <path d="M10 3v14M4.7 8h2.6m5.4 4h2.6M14 10.7v2.6" />
  </>,
);
export const SettingsIcon = contour(
  "Settings",
  <>
    <path d="M2 6h3m5 0h8M2 14h8m5 0h3" />
    <circle cx="7.5" cy="6" r="2.5" />
    <circle cx="12.5" cy="14" r="2.5" />
  </>,
);
export const GitPullRequestIcon = contour(
  "GitPullRequest",
  <>
    <circle cx="4.5" cy="4.5" r="2.15" />
    <circle cx="4.5" cy="15.5" r="2.15" />
    <circle cx="15.5" cy="15.5" r="2.15" />
    <path d="M4.5 6.7v6.6m11 0V8.5c0-2.9-1.3-4-4-4H10m2.2-2.3-2.3 2.3 2.3 2.3" />
  </>,
);
export const CircleCheckIcon = contour(
  "CircleCheck",
  <>
    <circle cx="10" cy="10" r="7.7" />
    <path d="m6.6 10.2 2.25 2.35 4.65-4.9" />
  </>,
);
export const GitBranchIcon = contour(
  "GitBranch",
  <>
    <path d="M5 2v11.2m0 0c0-5.5 10-.7 10-6.5" />
    <circle cx="5" cy="15.6" r="2.4" />
    <circle cx="15" cy="4.4" r="2.4" />
  </>,
);
export const CloudIcon = contour(
  "Cloud",
  <path d="M6.4 15.5H6a4.6 4.6 0 0 1-.7-9.15 5.7 5.7 0 0 1 10.5 1.79 3.73 3.73 0 0 1-.85 7.36H6.4Zm9.4-7.36a4.2 4.2 0 0 0-3.5 1.04" />,
);
export const PaperclipIcon = contour(
  "Paperclip",
  <path
    d="m14.4 9.5-6.1 6.1a4 4 0 0 1-5.65-5.65L10 2.6a2.95 2.95 0 0 1 4.17 4.17l-7 7a1.54 1.54 0 0 1-2.18-2.18l5.9-5.9"
    transform="translate(1.5 .75)"
  />,
);
export const Maximize2Icon = contour(
  "Maximize2",
  <path d="M3 7V4a1 1 0 0 1 1-1h3m6 0h3a1 1 0 0 1 1 1v3M3 13v3a1 1 0 0 0 1 1h3m6 0h3a1 1 0 0 0 1-1v-3" />,
);
export const Minimize2Icon = contour(
  "Minimize2",
  <path d="M3 7h3a1 1 0 0 0 1-1V3m6 0v3a1 1 0 0 0 1 1h3M3 13h3a1 1 0 0 1 1 1v3m6 0v-3a1 1 0 0 1 1-1h3" />,
);
export const ArrowUpIcon = contour(
  "ArrowUp",
  <path strokeWidth="1.95" d="M10 17V3m-6 6 6-6 6 6" />,
);
export const ContrastIcon = contour(
  "Contrast",
  <>
    <circle cx="10" cy="10" r="7.5" />
    <path d="M10 2.5a7.5 7.5 0 0 1 0 15Z" fill="currentColor" stroke="none" />
  </>,
);
export const MoonIcon = contour(
  "Moon",
  <path d="M17.6 12.25A7.94 7.94 0 0 1 7.7 2.4a7.81 7.81 0 1 0 9.9 9.85Z" />,
);
export const SunIcon = contour(
  "Sun",
  <>
    <circle cx="10" cy="10" r="3.8" />
    <path d="M10 1.5V3m0 14v1.5M1.5 10H3m14 0h1.5M4 4l1.1 1.1m9.8 9.8L16 16M4 16l1.1-1.1m9.8-9.8L16 4" />
  </>,
);
export const ChevronDownIcon = contour(
  "ChevronDown",
  <path d="m5 7.5 5 5 5-5" strokeWidth="2" />,
);
export const CheckIcon = contour(
  "Check",
  <path d="m3 10 4.6 4.6L17 5.2" strokeWidth="2" />,
);
export const XIcon = contour("X", <path d="M5 5l10 10M5 15 15 5" />);
export const CornerDownLeftIcon = contour(
  "CornerDownLeft",
  <path d="M17 4v6a2 2 0 0 1-2 2H3m4-4-4 4 4 4" />,
);
export const FolderIcon = contour(
  "Folder",
  <path d="M2 6c0-2 .5-3 3-3h2l2.5 2.5H15c2 0 3 1 3 3V14q0 3-3 3H5q-3 0-3-3Z" />,
);
export const FileTextIcon = contour(
  "FileText",
  <path d="M4 4q0-2 2-2h5l5 5v9q0 2-2 2H6q-2 0-2-2ZM11 2v5h5M7 10h6m-6 3h4" />,
);
export const BugIcon = contour(
  "Bug",
  <>
    <rect x="5" y="5" width="10" height="12" rx="5" />
    <path d="m6 2 2 3m6-3-2 3M2 10h3m10 0h3M2 5l3 2m10 0 3-2M2 16l3-2m10 0 3 2M10 9v4" />
  </>,
);
export const CompassIcon = contour(
  "Compass",
  <>
    <circle cx="10" cy="10" r="8" />
    <path d="m6 14 2-6 6-2-2 6Z" />
  </>,
);
export const FlaskConicalIcon = contour(
  "FlaskConical",
  <path d="M6 2h8M8 2v6l-5 7q-1 2 1 2h12q2 0 1-2l-5-7V2M6 11h8" />,
);

// Navigation and actions
export const ArrowRightIcon = contour(
  "ArrowRight",
  <path d="M3 10h14m-6-6 6 6-6 6" />,
);
export const ArrowLeftIcon = contour(
  "ArrowLeft",
  <path d="M17 10H3m6-6-6 6 6 6" />,
);
export const ArrowDownIcon = contour(
  "ArrowDown",
  <path d="M10 3v14m-6-6 6 6 6-6" />,
);
export const ArrowUpRightIcon = contour(
  "ArrowUpRight",
  <path d="M4.5 15.5 15.4 4.6M6.5 4.5H15q.5 0 .5.5v8.5" />,
);
export const ChevronUpIcon = contour(
  "ChevronUp",
  <path d="m5 12.5 5-5 5 5" strokeWidth="2" />,
);
export const ChevronRightIcon = contour(
  "ChevronRight",
  <path d="m7.5 5 5 5-5 5" strokeWidth="2" />,
);
export const ChevronLeftIcon = contour(
  "ChevronLeft",
  <path d="m12.5 5-5 5 5 5" strokeWidth="2" />,
);
export const ChevronsUpDownIcon = contour(
  "ChevronsUpDown",
  <path d="m6.3 6.8 3.7-3.7 3.7 3.7m-7.4 6.4 3.7 3.7 3.7-3.7" />,
);
export const ChevronsDownUpIcon = contour(
  "ChevronsDownUp",
  <path d="M6.3 3.2 10 6.9l3.7-3.7m-7.4 13.6 3.7-3.7 3.7 3.7" />,
);
export const UnfoldVerticalIcon = contour(
  "UnfoldVertical",
  <path d="M10 7V2m-3 3 3-3 3 3m-3 8v5m-3-3 3 3 3-3M3 10h14" />,
);
export const PlusIcon = contour(
  "Plus",
  <path d="M3.5 10h13M10 3.5v13" strokeWidth="1.85" />,
);
export const MenuIcon = contour(
  "Menu",
  <path d="M2.5 6.5h15M2.5 13.5h15" strokeWidth="1.85" />,
);
export const MoreHorizontalIcon = contour(
  "MoreHorizontal",
  <path d="M4 10h.01M10 10h.01M16 10h.01" strokeWidth="3" />,
);
export const GripVerticalIcon = contour(
  "GripVertical",
  <path
    d="M7.5 4h.01M7.5 10h.01M7.5 16h.01M12.5 4h.01M12.5 10h.01M12.5 16h.01"
    strokeWidth="2.5"
  />,
);
export const LinkIcon = contour(
  "Link",
  <path d="M7.8 12.2 12.2 7.8M5 9.6 3.7 11a3.8 3.8 0 0 0 5.4 5.4l2.7-2.7a3.8 3.8 0 0 0 1-3.2M15 10.4l1.3-1.4a3.8 3.8 0 0 0-5.4-5.4L8.2 6.3a3.8 3.8 0 0 0-1 3.2" />,
);
export const ExternalLinkIcon = contour(
  "ExternalLink",
  <path d="M8.5 3H6Q2.5 3 2.5 6.5V14q0 3.5 3.5 3.5h7.5Q17 17.5 17 14v-2.5M9 11l8.5-8.5m-5.2 0h5.2v5.2" />,
);
export const CopyIcon = contour(
  "Copy",
  <>
    <rect x="6.3" y="6.3" width="11.3" height="11.3" rx="2.9" />
    <path d="M13.6 3.5q-.8-1.2-3-1.2H5.7q-3.4 0-3.4 3.4v4.9q0 2.2 1.2 3" />
  </>,
);
export const PencilIcon = contour(
  "Pencil",
  <path d="m3.45 12.55 9.7-9.7a2.85 2.85 0 0 1 4 4l-9.7 9.7-5.2 1.2ZM11 5l4 4" />,
);
export const Trash2Icon = contour(
  "Trash2",
  <path d="M2.4 5.1h15.2M7 5V3.8Q7 2 9 2h2q2 0 2 1.8V5M4.1 5.3 4.8 15q.2 2.9 3.2 2.9h4q3 0 3.2-2.9l.7-9.7M8 9l.25 5M12 9l-.25 5" />,
);
export const Undo2Icon = contour(
  "Undo2",
  <path d="M6.2 3.4 2.4 7.2 6.2 11M2.5 7.2h10.4a4.5 4.5 0 0 1 0 9H9" />,
);
export const RotateCcwIcon = contour(
  "RotateCcw",
  <path d="M2.5 3.5v5h5M2.8 8.2A7.3 7.3 0 1 1 4 14.3" />,
);
export const RotateCwIcon = contour(
  "RotateCw",
  <path d="M17.5 3.5v5h-5m4.7-.3A7.3 7.3 0 1 0 16 14.3" />,
);
export const RefreshCwIcon = contour(
  "RefreshCw",
  <path d="M17.5 3.5v4.4h-4.4M2.5 16.5v-4.4h4.4M17 7.7a7.4 7.4 0 0 0-13.6-1M3 12.3a7.4 7.4 0 0 0 13.6 1" />,
);
export const LogOutIcon = contour(
  "LogOut",
  <path d="M9.5 2.6H6.2q-4 0-4 4v6.8q0 4 4 4h3.3M9 10h9m-3.5-3.5L18 10l-3.5 3.5" />,
);
export const PlayIcon = contour(
  "Play",
  <path d="M5 4.6q0-2.8 2.5-1.4l9.2 5.4q2.4 1.4 0 2.8l-9.2 5.4Q5 18.2 5 15.4Z" />,
);
export const PowerIcon = contour(
  "Power",
  <path d="M10 2v7M5.4 4.9a7.1 7.1 0 1 0 9.2 0" />,
);

// Panels and tools
const panel = <rect x="1.8" y="3" width="16.4" height="14" rx="3.5" />;
export const PanelRightIcon = contour(
  "PanelRight",
  <>
    {panel}
    <path d="M12.7 3v14m2.7-10v2.5" />
  </>,
);
export const PanelLeftCloseIcon = contour(
  "PanelLeftClose",
  <>
    {panel}
    <path d="M7.3 3v14M14 7.7 11.7 10l2.3 2.3" />
  </>,
);
export const PanelLeftOpenIcon = contour(
  "PanelLeftOpen",
  <>
    {panel}
    <path d="M7.3 3v14m4.4-9.3L14 10l-2.3 2.3" />
  </>,
);
export const PanelRightCloseIcon = contour(
  "PanelRightClose",
  <>
    {panel}
    <path d="M12.7 3v14M6 7.7 8.3 10 6 12.3" />
  </>,
);
export const Columns2Icon = contour(
  "Columns2",
  <>
    {panel}
    <path d="M10 3v14" />
  </>,
);
export const Rows2Icon = contour(
  "Rows2",
  <>
    {panel}
    <path d="M2 10h16" />
  </>,
);
export const SquareTerminalIcon = contour(
  "SquareTerminal",
  <>
    {panel}
    <path d="M5.5 7.3 8.2 10l-2.7 2.7m5.5 0h3.5" />
  </>,
);
export const TerminalIcon = contour(
  "Terminal",
  <path d="m3 5 5 5-5 5m7.5 0H17" />,
);
export const SlidersHorizontalIcon = contour(
  "SlidersHorizontal",
  <path d="M2 4h16M2 10h16M2 16h16M6 2.5v3M14 8.5v3M7 14.5v3" />,
);
export const MonitorIcon = contour(
  "Monitor",
  <>
    <rect x="1.7" y="2.7" width="16.6" height="11.7" rx="3" />
    <path d="M10 14.5v3M6.5 17.5h7" />
  </>,
);
export const GlobeIcon = contour(
  "Globe",
  <>
    <circle cx="10" cy="10" r="8" />
    <ellipse cx="10" cy="10" rx="3.55" ry="8" />
    <path d="M2 10h16" />
  </>,
);
export const BoxSelectIcon = contour(
  "BoxSelect",
  <path d="M2.5 5.5q0-3 3-3m9 0q3 0 3 3m0 9q0 3-3 3m-9 0q-3 0-3-3m0-5.5v2m15-2v2M9 2.5h2m-2 15h2" />,
);
export const MousePointer2Icon = contour(
  "MousePointer2",
  <path d="m3 4.5 4 12q.7 2 1.7 0l2.35-5.45 5.45-2.35q2-1 0-1.7l-12-4Q2.25 2.25 3 4.5Z" />,
);
export const MousePointerClickIcon = contour(
  "MousePointerClick",
  <path d="m8.1 9.5 2.7 7.8q.5 1.4 1.2 0l1.6-3.7 3.7-1.6q1.4-.7 0-1.2L9.5 8.1Q7.4 7.4 8.1 9.5ZM3 3l2 2m4-3v2m-7 5h2m1 4-1.5 1.5M13 5l1.5-1.5" />,
);

// Files and version control
const documentOutline = (
  <path d="M4 4q0-2 2-2h5l5 5v9q0 2-2 2H6q-2 0-2-2ZM11 2v5h5" />
);
export const FileIcon = contour("File", documentOutline);
export const FileCodeIcon = contour(
  "FileCode",
  <>
    {documentOutline}
    <path d="m8.35 10-2 2 2 2m3.3-4 2 2-2 2" />
  </>,
);
export const FileJsonIcon = contour(
  "FileJson",
  <>
    {documentOutline}
    <path d="M8.6 9.5q-1 0-1 1.3 0 1-.9 1.2.9.2.9 1.2 0 1.3 1 1.3m2.8-5q1 0 1 1.3 0 1 .9 1.2-.9.2-.9 1.2 0 1.3-1 1.3" />
  </>,
);
export const FileDiffIcon = contour(
  "FileDiff",
  <>
    {documentOutline}
    <path d="M7.8 10h4.4M10 8v4m-2.2 2h4.4" />
  </>,
);
export const FilesIcon = contour(
  "Files",
  <path d="M6.5 4q0-2 2-2H13l4 4v6q0 2-2 2H8.5q-2 0-2-2ZM13 2v4h4M3 6v9q0 3 3 3h7" />,
);
export const FolderGit2Icon = contour(
  "FolderGit2",
  <>
    <path d="M2 6c0-2 .5-3 3-3h2l2.5 2.5H15q3 0 3 3V9.4M9.5 17H5Q2 17 2 14V6M13 10v7.5M13 15q4.5 0 4.5-2.2" />
    <path d="M13 10h.01M13 17.5h.01M17.5 12.8h.01" strokeWidth="2.8" />
  </>,
);
export const FolderOpenIcon = contour(
  "FolderOpen",
  <path d="M2 14V6q0-3 3-3h2l2.5 2.5H14q2.4 0 2.4 2.9M2 14l1.7-3.7q.7-1.6 2.9-1.6h10q2.4 0 1.6 2.4l-1.4 4q-.65 1.9-3 1.9H5q-3 0-3-3Z" />,
);
export const FolderTreeIcon = contour(
  "FolderTree",
  <>
    <path d="M3 3v10q0 2.5 2.5 2.5H9M3 5h6" />
    <rect x="9" y="2" width="8.5" height="5.6" rx="1.7" />
    <rect x="9" y="12.4" width="8.5" height="5.6" rx="1.7" />
  </>,
);
export const ImageIcon = contour(
  "Image",
  <>
    {panel}
    <circle cx="6.8" cy="7.4" r="1.4" />
    <path d="m3 15.6 3-3q1.4-1.4 2.9.1l1.1 1.1 3.6-3.6q1.3-1.3 2.7 0l1.9 1.9" />
  </>,
);
export const InboxIcon = contour(
  "Inbox",
  <path d="m2 11 2.6-6.3Q5.3 3 7.4 3h5.2q2.1 0 2.8 1.7L18 11v3q0 3-3 3H5q-3 0-3-3Zm0 0h4.6q.8 2.2 3.4 2.2t3.4-2.2H18" />,
);
export const ListChecksIcon = contour(
  "ListChecks",
  <path d="M2 5.4 3.6 7 7 3.6M2 14l1.6 1.6L7 12.2M10.5 5.5H18M10.5 14H18" />,
);
export const DiffIcon = contour(
  "Diff",
  <path d="M5.5 6h9M10 1.5v9M5.5 15.5h9" />,
);
export const GitCommitHorizontalIcon = contour(
  "GitCommitHorizontal",
  <>
    <circle cx="10" cy="10" r="4.3" />
    <path d="M2 10h3.7m8.6 0H18" />
  </>,
);
const gitRail = (
  <>
    <circle cx="4.5" cy="4.5" r="2.15" />
    <circle cx="4.5" cy="15.5" r="2.15" />
    <path d="M4.5 6.7v6.6" />
  </>
);
export const GitPullRequestClosedIcon = contour(
  "GitPullRequestClosed",
  <>
    {gitRail}
    <circle cx="15.5" cy="15.5" r="2.15" />
    <path d="M15.5 13.3V11M12 2.8l5 5m-5 0 5-5" />
  </>,
);
export const GitPullRequestDraftIcon = contour(
  "GitPullRequestDraft",
  <>
    {gitRail}
    <circle cx="15.5" cy="15.5" r="2.15" />
    <path d="M11 4.5h.01M15.3 6h.01M15.5 10h.01" strokeWidth="2.4" />
  </>,
);
export const GitMergeIcon = contour(
  "GitMerge",
  <>
    {gitRail}
    <circle cx="15.5" cy="14" r="2.15" />
    <path d="M4.5 7c0 4.5 5.2 1.5 8.9 6.1" />
  </>,
);

// Account, preferences and system feedback
const ring = <circle cx="10" cy="10" r="7.9" />;
export const ChartPieIcon = contour(
  "ChartPie",
  <path d="M8.3 2.6A7.6 7.6 0 1 0 17.4 11.7H10a1.7 1.7 0 0 1-1.7-1.7ZM11.7 2a7.7 7.7 0 0 1 6.3 6.3h-6.3Z" />,
);
export const BotIcon = contour(
  "Bot",
  <>
    <rect x="3" y="6" width="14" height="11" rx="3.75" />
    <path d="M10 6V2.3H7M7.4 10.5v2m5.2-2v2M1.4 11v1m17.2-1v1" />
  </>,
);
export const BrainIcon = contour(
  "Brain",
  <path d="M10 5a3 3 0 0 0-6 0v1a3.7 3.7 0 0 0-1.2 6.2A3.9 3.9 0 0 0 10 16V5a3 3 0 0 1 6 0v1a3.7 3.7 0 0 1 1.2 6.2A3.9 3.9 0 0 1 10 16M4 6q2 0 2 2m10-2q-2 0-2 2M6 13q0-2 4-2t4 2" />,
);
export const LockIcon = contour(
  "Lock",
  <>
    <rect x="3.5" y="8" width="13" height="10" rx="3" />
    <path d="M6 8V6a4 4 0 0 1 8 0v2m-4 4v2" />
  </>,
);
export const EyeIcon = contour(
  "Eye",
  <>
    <path d="M1.5 10Q5 4 10 4t8.5 6Q15 16 10 16t-8.5-6Z" />
    <circle cx="10" cy="10" r="2.7" />
  </>,
);
export const EyeOffIcon = contour(
  "EyeOff",
  <path d="M3 3l14 14M6 5.2Q3.5 6.5 1.5 10 5 16 10 16q2 0 3.8-1.1M9.3 4Q15 3.6 18.5 10q-.9 1.6-2 2.7M8 8a2.8 2.8 0 0 0 4 4" />,
);
export const MailIcon = contour(
  "Mail",
  <>
    {panel}
    <path d="m2.5 5 5.8 5q1.7 1.4 3.4 0l5.8-5" />
  </>,
);
export const MicIcon = contour(
  "Mic",
  <>
    <rect x="7.1" y="1.9" width="5.8" height="10" rx="2.9" />
    <path d="M4 9a6 6 0 0 0 12 0m-6 6v3" />
  </>,
);
export const SquareIcon = contour(
  "Square",
  <rect x="3.5" y="3.5" width="13" height="13" rx="2.7" />,
);
export const ClockIcon = contour(
  "Clock",
  <>
    {ring}
    <path d="M10 5.5V10l3 2" />
  </>,
);
export const InfoIcon = contour(
  "Info",
  <>
    {ring}
    <path d="M10 9.5v4.4" />
    <path d="M10 6.4h.01" strokeWidth="2.2" />
  </>,
);
const alert = (
  <>
    <path d="M10 6.2v4.3" />
    <path d="M10 13.7h.01" strokeWidth="2.2" />
  </>
);
export const CircleAlertIcon = contour(
  "CircleAlert",
  <>
    {ring}
    {alert}
  </>,
);
export const TriangleAlertIcon = contour(
  "TriangleAlert",
  <>
    <path d="M8.1 3.7q1.9-3.4 3.8 0l6.1 11q1.3 2.5-1.7 2.5H3.7q-3 0-1.7-2.5Z" />
    <g transform="translate(0 .8)">{alert}</g>
  </>,
);
const cross = <path d="m7.4 7.4 5.2 5.2m-5.2 0 5.2-5.2" />;
export const XCircleIcon = contour(
  "XCircle",
  <>
    {ring}
    {cross}
  </>,
);
export const OctagonXIcon = contour(
  "OctagonX",
  <>
    <path d="M7.6 2h4.8q1 0 1.7.7l3.2 3.2q.7.7.7 1.7v4.8q0 1-.7 1.7l-3.2 3.2q-.7.7-1.7.7H7.6q-1 0-1.7-.7l-3.2-3.2Q2 13.4 2 12.4V7.6q0-1 .7-1.7l3.2-3.2Q6.6 2 7.6 2Z" />
    {cross}
  </>,
);
export const CircleDashedIcon = contour(
  "CircleDashed",
  <circle cx="10" cy="10" r="7.9" strokeDasharray="2.5 2.464" />,
);
export const Loader2Icon = contour("Loader2", <path d="M10 2a8 8 0 1 1-8 8" />);

export const SquareSlashIcon = contour(
  "SquareSlash",
  <>
    <rect x="2.3" y="2.3" width="15.4" height="15.4" rx="4" />
    <path d="m8 14 4-8" />
  </>,
);
export const GitCompareIcon = contour(
  "GitCompare",
  <>
    <circle cx="4.2" cy="4.1" r="2" />
    <circle cx="15.8" cy="15.9" r="2" />
    <path d="M4.2 6.1v6.4q0 3.4 3.4 3.4H10m-2.1-2.2 2.2 2.2-2.2 2.2M15.8 13.9V7.5q0-3.4-3.4-3.4H10m2.1 2.2L9.9 4.1l2.2-2.2" />
  </>,
);
export const GitForkIcon = contour(
  "GitFork",
  <>
    <circle cx="4" cy="4" r="2.1" />
    <circle cx="16" cy="4" r="2.1" />
    <circle cx="10" cy="16" r="2.1" />
    <path d="M4 6q0 4 4 4h4q4 0 4-4m-6 4v4" />
  </>,
);
export const CodeXmlIcon = contour(
  "CodeXml",
  <path d="M5.3 6 1.6 10l3.7 4m9.4-8 3.7 4-3.7 4M12 3 8 17" />,
);
export const FileSearchIcon = contour(
  "FileSearch",
  <>
    <path d="M8 18H6q-2 0-2-2V4q0-2 2-2h5l5 5v1.5M11 2v5h5M15 15l3 3" />
    <circle cx="12.5" cy="12.5" r="3.4" />
  </>,
);
export const BoxIcon = contour(
  "Box",
  <path d="M8.5 2.3q1.5-.8 3 0l5 2.7Q18 5.8 18 7.5v5Q18 14.2 16.5 15l-5 2.7q-1.5.8-3 0l-5-2.7Q2 14.2 2 12.5v-5Q2 5.8 3.5 5ZM2.7 5.9l7.3 4 7.3-4M10 10v8" />,
);
export const WebhookIcon = contour(
  "Webhook",
  <path d="m5.5 13.8 3-5.3a3.6 3.6 0 1 1 5-3M14.6 13.8H9a3.55 3.55 0 1 1-5.6-3M10 5.6l3 5a3.6 3.6 0 1 1-1.6 5.2" />,
);
export const CalendarDaysIcon = contour(
  "CalendarDays",
  <>
    <rect x="2.3" y="3.8" width="15.4" height="14" rx="3.4" />
    <path d="M6.4 2v3.6M13.6 2v3.6M2.5 8.1h15M6.7 11.5h.01m3.3 0h.01m3.3 0h.01m-6.6 3h.01m3.3 0h.01" />
  </>,
);

export const UploadIcon = contour(
  "Upload",
  <path d="M10 12V2.5m-4 4 4-4 4 4M2.5 12v2q0 3.5 3.5 3.5h8q3.5 0 3.5-3.5v-2" />,
);
export const ImagePlusIcon = contour(
  "ImagePlus",
  <>
    <path d="M10.5 3H5.3q-3.5 0-3.5 3.5v7q0 3.5 3.5 3.5h9.4q3.5 0 3.5-3.5V10M3 15.6l3-3q1.4-1.4 2.9.1l1.1 1.1 3.6-3.6q1.3-1.3 2.7 0l1.9 1.9M13 5h5m-2.5-2.5v5" />
    <circle cx="6.8" cy="7.4" r="1.4" />
  </>,
);
