import { useId } from "react";

import { cn } from "@/lib/utils";

/** Monochrome spot illustrations for the three workspace concepts on the landing page. */
export function WorkspaceSketch({
  subject,
  className,
}: {
  subject: "sessions" | "side" | "review";
  className?: string;
}) {
  const hatch = useId();
  const shade = `url(#${hatch})`;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 200 132"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("fill-background text-primary", className)}
    >
      <defs>
        <pattern
          id={hatch}
          width="4"
          height="4"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(34)"
        >
          <path d="M1 0v4" strokeWidth="1.1" />
        </pattern>
      </defs>
      {subject === "sessions" && (
        <g transform="translate(4 1)">
          <path d="M8 113l86-33 90 15-86 32z" fill={shade} stroke="none" />
          {[48, 24, 0].map((offset) => (
            <g key={offset} transform={`translate(0 ${offset})`}>
              <path d="M12 50v6l85 17 81-34v-6" fill="currentColor" />
              <path d="M12 50l82-34 84 17-81 34z" />
              <path d="M23 49l73-29 71 14-71 29z" strokeWidth=".7" />
            </g>
          ))}
          <g transform="matrix(1 .2 -1 .42 94 26)">
            <path
              d="M0 9a9 9 0 0 1 16-5 9 9 0 1 1 12 12 9 9 0 1 1-12 12A9 9 0 1 1 4 16Q0 14 0 9Z"
              fill="currentColor"
            />
            <rect x="10" y="10" width="12" height="12" rx="3" stroke="none" />
          </g>
          <path
            d="m24 22 4 1m4-12 2 5m8-8-2 6m120 67 18-8m-12 12 9-4"
            fill="none"
          />
        </g>
      )}
      {subject === "side" && (
        <>
          <path
            d="M83 60q0-10 12-10h70q12 0 12 12v31q0 11-11 11h-4l3 16-23-16H95q-12 0-12-12Z"
            fill={shade}
          />
          <path d="M78 55q0-10 12-10h70q12 0 12 12v31q0 11-11 11h-4l3 16-23-16H90q-12 0-12-12Z" />
          <path d="M94 61h57m-57 11h61M94 83h35" />
          <g transform="rotate(-9 72 47)">
            <path
              d="M20 31q0-13 13-13h73q13 0 13 13v30q0 13-13 13H57L33 89l3-15h-3q-13 0-13-13Z"
              fill="currentColor"
            />
            <path d="M15 26q0-13 13-13h73q13 0 13 13v30q0 13-13 13H52L28 84l3-15h-3q-13 0-13-13Z" />
            <path
              d="M32 56 43 26m7 1v25m0-8a7 8 0 1 1 0 1m25-13v15q0 6 6 4M69 36h12m4 0 4 15 4-10 4 10 4-15"
              strokeWidth="3"
              fill="none"
            />
          </g>
          <path d="m134 29 5-9m3 16 12-6m-94 65-14 9m18-1-6 9" />
        </>
      )}
      {subject === "review" && (
        <>
          <g transform="rotate(-8 90 66)">
            <path d="M50 22h90v99H50z" fill={shade} />
            <path d="M42 14h89v99H42z" />
            <path d="M34 7h74l15 15v83H34Z" />
            <path d="M108 7v15h15M47 23h33M47 28h22" />
            <path
              d="M48 46h7m-7 14h7m-3.5-3.5v7M48 74h7m-3.5-3.5v7"
              strokeWidth="2.4"
            />
            <path d="M65 46h39M65 60h27m6 0h9M65 74h17M47 89h36" />
          </g>
          <circle cx="135" cy="86" r="29" fill="currentColor" />
          <circle cx="132" cy="82" r="29" />
          <circle cx="132" cy="82" r="24" fill="currentColor" />
          <path
            d="m120 82 8 8 16-17"
            className="stroke-primary-foreground"
            strokeWidth="4"
            fill="none"
          />
          <path d="m141 39 2-12m7 15 9-10m-3 18 11-4" />
        </>
      )}
    </svg>
  );
}
