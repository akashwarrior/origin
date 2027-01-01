import { z } from 'zod';

import { tool } from '@/ai/tools/tool';

/** Each result's page text: enough to judge it; fetchUrl reads the whole page. */
const RESULT_TEXT_CHARACTERS = 2_000;

interface ExaResult {
  title?: string | null;
  url?: string;
  publishedDate?: string | null;
  text?: string | null;
}

/** Web search through Exa (needs EXA_API_KEY). Shared by the agent and its subagents. */
export const webSearch = tool({
  description: `Search the web. Returns the top 10 results with up to ${RESULT_TEXT_CHARACTERS / 1000}k characters of each page's text. Read a page in full with fetchUrl.`,
  inputSchema: z.strictObject({
    query: z.string().min(1).max(500),
  }),
  execute: async ({ query }, { signal }) => {
    const apiKey = process.env.EXA_API_KEY;
    if (!apiKey) {
      throw new Error('Web search is not set up (EXA_API_KEY is missing).');
    }
    const response = await fetch('https://api.exa.ai/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({
        query,
        type: 'auto',
        numResults: 10,
        contents: {
          text: { maxCharacters: RESULT_TEXT_CHARACTERS },
          livecrawl: 'fallback',
        },
      }),
      signal,
    });
    if (!response.ok) {
      throw new Error(
        `Exa API error: ${response.status} - ${(await response.text()).slice(0, 500)}`,
      );
    }
    const { results = [] } = (await response.json()) as {
      results?: ExaResult[];
    };
    return {
      results: results.map(({ title, url, publishedDate, text }) => ({
        title: title ?? '',
        url: url ?? '',
        ...(publishedDate && { published: publishedDate.slice(0, 10) }),
        text: (text ?? '').slice(0, RESULT_TEXT_CHARACTERS),
      })),
    };
  },
});
