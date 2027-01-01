import { z } from 'zod';

import type { BrowserHost, BrowserScreenshot } from '@/ai/environment';
import type { AttachImage } from './machine';
import { toolFailure } from './failure';
import { tool } from './tool';

const browserInputSchema = z.strictObject({
  action: z.enum([
    'preview',
    'open',
    'snapshot',
    'screenshot',
    'run',
    'console',
    'ports',
    'close',
  ]),
  url: z
    .string()
    .max(2_000)
    .optional()
    .describe('Target URL (for open, preview, or 1-step screenshot).'),
  port: z
    .int()
    .min(1)
    .max(65_535)
    .optional()
    .describe('Listening port inside the machine (for preview).'),
  title: z
    .string()
    .max(120)
    .optional()
    .describe('Short chip label (for preview).'),
  script: z
    .string()
    .max(16_000)
    .optional()
    .describe(
      'Async Playwright JS body with `(page, context, browser)` (for run).',
    ),
  screenshot: z
    .boolean()
    .optional()
    .describe('Also capture a screenshot after run finishes.'),
  fullPage: z
    .boolean()
    .optional()
    .describe('Capture the full scrollable page instead of the viewport.'),
});

function screenshotResult(shot: BrowserScreenshot, attachImage?: AttachImage) {
  attachImage?.({
    path: `browser:${shot.url || 'page'}`,
    mediaType: shot.mediaType,
    base64: shot.base64,
    assetId: shot.assetId,
  });
  return {
    width: shot.width,
    height: shot.height,
    attached: Boolean(attachImage),
    ...(shot.imageUrl
      ? { imageUrl: shot.imageUrl }
      : toolFailure(
          'IMAGE_SAVE_FAILED',
          'Screenshot captured, but storage failed. No shareable link is available.',
          'Retry the capture once. If saving still fails, tell the user.',
        )),
  };
}

export const browser = (
  host: BrowserHost,
  signal: AbortSignal,
  attachImage?: AttachImage,
) =>
  tool({
    description:
      'Drive Chromium on the session machine using Playwright. ' +
      '`preview`: show a clickable chip for a workspace app URL or port without opening Chromium. ' +
      '`open` / `snapshot` / `console` / `ports`: navigate, read the ARIA snapshot, read console/network errors, list live listening ports. ' +
      '`screenshot`: capture for your vision and return a shareable `imageUrl` to embed as `![alt](imageUrl)`; pass `url` to navigate and capture in one step. ' +
      '`run`: execute async Playwright JS with `(page, context, browser)`. Use unique locators and let clicks and fills auto-wait. ' +
      'In the same script, wait for the expected result with `locator.waitFor()` or `page.waitForURL()` before reading the page or taking a screenshot (`screenshot: true`). ' +
      'Avoid fixed sleeps, `waitForTimeout()` and `networkidle`. If a wait times out, inspect the page for errors before retrying. ' +
      '`close`: stop Chromium.',
    inputSchema: browserInputSchema,
    execute: async input => {
      try {
        switch (input.action) {
          case 'preview':
            return await host.preview(
              { port: input.port, url: input.url, title: input.title },
              signal,
            );
          case 'open':
            if (!input.url?.trim()) {
              return { error: "action='open' requires url." };
            }
            return await host.open(input.url, signal);
          case 'snapshot':
            return await host.snapshot(signal);
          case 'screenshot': {
            const shot = await host.screenshot({
              url: input.url,
              fullPage: input.fullPage,
              signal,
            });
            return {
              url: shot.url,
              title: shot.title,
              ...screenshotResult(shot, attachImage),
            };
          }
          case 'run': {
            if (!input.script?.trim()) {
              return { error: "action='run' requires script." };
            }
            const { screenshot: shot, ...rest } = await host.run(input.script, {
              screenshot: input.screenshot,
              fullPage: input.fullPage,
              signal,
            });
            return shot
              ? { ...rest, ...screenshotResult(shot, attachImage) }
              : rest;
          }
          case 'console':
            return await host.console(signal);
          case 'ports':
            return await host.ports(signal);
          case 'close':
            await host.close();
            return { closed: true };
        }
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  });
