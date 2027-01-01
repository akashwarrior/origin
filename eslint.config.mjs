import { defineConfig } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

/** What the agent core must not depend on, so it can run outside the web app (a worker, a benchmark). */
const appOnlyImports = [
  '@/lib/*',
  '!@/lib/brand',
  '!@/lib/assets',
  '!@/lib/utils',
  '@/generated/*',
  '@/components/*',
  '@/hooks/*',
  '@/app/*',
  'next',
  'next/*',
  'react',
  'react-dom',
  'server-only',
];
const boundaryMessage =
  'The agent core (ai/) must not depend on the web app: no database, Next.js or UI code.';

const vendored = ['components/ui/**', 'hooks/use-mobile.ts'];
const unchecked = [...vendored, 'generated/**', 'next-env.d.ts'];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: { curly: ['error', 'all'] },
  },
  {
    files: ['**/*.{ts,tsx}'],
    ignores: unchecked,
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      'no-else-return': 'error',
      'no-unneeded-ternary': 'error',
      'no-useless-return': 'error',
      'no-useless-catch': 'error',
      'no-useless-assignment': 'error',
      'no-duplicate-imports': ['error', { allowSeparateTypeImports: true }],
      'no-constant-binary-expression': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: 'TSAsExpression > TSAsExpression.expression',
          message: 'Narrow the value instead of casting it twice.',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/no-redundant-type-constituents': 'error',
      '@typescript-eslint/no-duplicate-type-constituents': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: true },
      ],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    ignores: [...unchecked, '**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-member-access': 'error',
    },
  },
  {
    files: ['ai/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: appOnlyImports, message: boundaryMessage }] },
      ],
    },
  },
  {
    // Vendored registry code (pnpm dlx shadcn add ...): kept as shipped so it can be reinstalled from the
    // registry, so the React Compiler's stricter rules don't apply to it.
    files: vendored,
    rules: {
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/use-memo': 'off',
      'react-hooks/exhaustive-deps': 'off',
    },
  },
]);

export default eslintConfig;
