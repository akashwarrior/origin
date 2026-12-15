import type { ReactNode } from "react";

export function AuthHeading({ children }: { children: ReactNode }) {
  return (
    <h1 className="text-[clamp(1.875rem,4vw,2.25rem)] leading-[1.15] font-[550] tracking-[-0.05em] text-balance">
      {children}
    </h1>
  );
}
