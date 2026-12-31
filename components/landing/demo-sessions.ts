// Local examples for the public product walkthrough. These never contact GitHub or start a machine.
export const DEMO_SESSIONS = [
  {
    title: 'Fix order exports',
    request:
      'The orders CSV includes every order, even when I filter by status. Can you fix that and open a PR?',
    diagnosis:
      'The table applies the status filter, but the export route skips it. I’ll use the same query for both.',
    file: 'api/orders/export.ts',
    command: 'pnpm test orders',
    before: '  const orders = await listOrders({ team });',
    after:
      '  const filters = readOrderFilters(request);\n  const orders = await listOrders({\n    ...filters, team,\n  });',
    result:
      'The CSV now matches the filtered table. I added a regression test for exporting paid orders and checked that clearing the filter still exports everything.',
    tests: [
      'Exports only paid orders',
      'Includes all statuses without a filter',
      'Keeps orders scoped to the current team',
    ],
    pr: 284,
    branch: 'filtered-exports',
    time: '2m',
  },
  {
    title: 'Search by branch',
    request:
      'Let me find a session by typing part of its branch name. Keep title search working too.',
    diagnosis:
      'The search only checks titles. I’ll add a case-insensitive branch match and handle sessions without a branch.',
    file: 'lib/search.ts',
    command: 'pnpm test search',
    before: '  return title.includes(query);',
    after:
      "  const branch = session.branch ?? '';\n  return title.includes(query) ||\n    branch.toLowerCase().includes(query);",
    result:
      'Searching for “checkout” now finds sessions on branches like fix/checkout-retry. Title matches still work, even for sessions without a branch.',
    tests: [
      'Matches a partial branch name',
      'Ignores case',
      'Finds titles without a branch',
    ],
    pr: 283,
    branch: 'branch-search',
    time: '1h',
  },
  {
    title: 'Keep cart on refresh',
    request:
      'Refreshing the checkout page empties the cart. Restore the saved items before showing checkout.',
    diagnosis:
      'The first render saves an empty cart before the stored items load. I’ll read the saved cart during initialization.',
    file: 'checkout/use-cart.ts',
    command: 'pnpm test cart',
    before: '  const [items, setItems] = useState([]);',
    after:
      '  const [items, setItems] = useState(\n    () => readSavedCart() ?? []\n  );',
    result:
      'Cart contents now survive a refresh. I also checked that first-time visitors get an empty cart and clearing it stays permanent.',
    tests: [
      'Restores saved items',
      'Handles a missing cart',
      'Keeps a cleared cart empty',
    ],
    pr: 281,
    branch: 'restore-cart',
    time: '4h',
  },
  {
    title: 'Fix free shipping',
    request:
      'Free shipping starts at $50, but we still charge for shipping on an order of exactly $50. Fix the boundary case.',
    diagnosis:
      'The shipping rule uses a strict comparison. I’ll include the threshold and test totals on both sides of it.',
    file: 'checkout/shipping.ts',
    command: 'pnpm test shipping',
    before: '  return cents > 5000 ? 0 : shippingFee;',
    after: '  return cents >= 5000 ? 0 : shippingFee;',
    result:
      'An order of exactly $50 now ships free. I checked the totals one cent above and below the threshold too.',
    tests: [
      'Charges shipping at $49.99',
      'Ships free at $50.00',
      'Ships free at $50.01',
    ],
    pr: 279,
    branch: 'free-shipping',
    time: '1d',
  },
  {
    title: 'Sort newest invoices first',
    request:
      'Show the most recent invoices first. The order should stay consistent when two invoices have the same timestamp.',
    diagnosis:
      'Invoices are sorted in ascending order. I’ll reverse it and use the invoice ID to break ties.',
    file: 'billing/invoices.ts',
    command: 'pnpm test invoices',
    before: "  orderBy: { createdAt: 'asc' },",
    after:
      "  orderBy: [\n    { createdAt: 'desc' },\n    { id: 'desc' },\n  ],",
    result:
      'The newest invoices appear first. Identical timestamps now sort by ID, so invoices keep their position across pages.',
    tests: [
      'Shows the latest invoice first',
      'Orders ties by ID',
      'Keeps pagination stable',
    ],
    pr: 278,
    branch: 'invoice-order',
    time: '1d',
  },
] as const;

export type DemoSession = (typeof DEMO_SESSIONS)[number];
