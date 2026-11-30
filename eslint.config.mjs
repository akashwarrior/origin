import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/** What the agent core must not depend on, so it can run outside the web app (a worker, a benchmark). */
const appOnlyImports = [
  "@/lib/*", "!@/lib/brand", "!@/lib/assets", "!@/lib/utils",
  "@/generated/*", "@/components/*", "@/hooks/*", "@/app/*",
  "next", "next/*", "react", "react-dom", "server-only",
];
const boundaryMessage = "The agent core (ai/) must not depend on the web app: no database, Next.js or UI code.";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["ai/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{ group: appOnlyImports, message: boundaryMessage }] }],
    },
  },
  {
    // Vendored registry code (pnpm dlx shadcn add ...): kept as shipped so it can be reinstalled from the
    // registry, so the React Compiler's stricter rules don't apply to it.
    files: ["components/ui/**/*.tsx", "hooks/use-mobile.ts"],
    rules: {
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      "react-hooks/use-memo": "off",
      "react-hooks/exhaustive-deps": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
