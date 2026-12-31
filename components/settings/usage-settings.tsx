'use client';

import { Progress } from '@/components/ui/progress';
import { useUsage } from '@/hooks/use-sessions';
import { cn } from '@/lib/utils';

import { SettingsGroup, SettingsQueryState } from './settings-section';

const count = new Intl.NumberFormat('en-US');
const month = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  timeZone: 'UTC',
});

function formatUsd(value: number) {
  return `$${value.toFixed(value > 0 && value < 1 ? 4 : 2)}`;
}

export function UsageSettings() {
  const usage = useUsage();
  const data = usage.data;

  if (!data) {
    return <SettingsQueryState title="Couldn’t load usage" query={usage} />;
  }

  const cost = formatUsd(data.costUsd);
  const summary = [
    ['Estimated cost', cost],
    ['Agent runs', count.format(data.runs)],
    ['Sessions', count.format(data.sessions)],
  ];
  const tokens = [
    {
      label: 'Cached input',
      value: data.cachedInputTokens,
      color: 'bg-primary',
    },
    {
      label: 'Uncached input',
      value: data.inputTokens,
      color: 'bg-primary/45',
    },
    { label: 'Output', value: data.outputTokens, color: 'bg-muted-foreground' },
  ];

  return (
    <>
      <SettingsGroup title={month.format(new Date(data.since))}>
        <dl className="grid grid-cols-[1.35fr_1fr_1fr] divide-x py-4 tabular-nums @md/settings:grid-cols-3">
          {summary.map(([label, value]) => (
            <div
              key={label}
              className="flex flex-col gap-1.5 px-2 first:pl-0 last:pr-0 @md/settings:px-6"
            >
              <dt className="text-xs text-muted-foreground @md/settings:text-sm">
                {label}
              </dt>
              <dd className="text-xl font-medium tracking-tight @md/settings:text-3xl">
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-col gap-2 py-4">
          <div className="flex justify-between text-sm text-muted-foreground">
            <span>Monthly limit</span>
            <span className="tabular-nums">
              {cost} of {formatUsd(data.limitUsd)}
            </span>
          </div>
          <Progress
            value={Math.min(100, (data.costUsd / data.limitUsd) * 100)}
            aria-label="Share of the monthly limit used"
          />
        </div>
        <dl className="flex flex-col divide-y text-sm tabular-nums">
          <div className="flex justify-between py-3">
            <dt>Model usage</dt>
            <dd>{formatUsd(data.modelCostUsd)}</dd>
          </div>
          <div className="flex justify-between py-3">
            <dt>Daytona workspaces</dt>
            <dd>{formatUsd(data.daytonaCostUsd)}</dd>
          </div>
        </dl>
        <p className="pt-3 text-sm text-muted-foreground">
          Model costs use list prices. Daytona charges can take time to appear.
        </p>
      </SettingsGroup>

      <SettingsGroup title="Token usage">
        <div
          aria-hidden
          className="my-4 flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-muted"
        >
          {tokens.map(({ label, color, value }) =>
            value > 0 ? (
              <span key={label} className={color} style={{ flexGrow: value }} />
            ) : null,
          )}
        </div>
        <dl className="flex flex-col divide-y text-sm tabular-nums">
          {tokens.map(({ label, color, value }) => (
            <div
              key={label}
              className="flex items-center justify-between gap-3 py-3"
            >
              <dt className="flex items-center gap-2.5">
                <span className={cn('size-2.5 rounded-sm', color)} />
                {label}
              </dt>
              <dd className="font-medium">{count.format(value)}</dd>
            </div>
          ))}
        </dl>
      </SettingsGroup>
    </>
  );
}
