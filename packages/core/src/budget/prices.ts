/** Micro-dollars for a million tokens of each kind. */
export type Rates = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
};
/** `model` "" is every model with no row of its own. `long` is set only on shipped rows, and `priceFor` works one out for an own row that matches one: past `above` prompt tokens (input, cache read and both cache writes) the request is charged at `long.rates`. */
export type Price = Rates & {
  model: string;
  long?: { above: number; rates: Rates };
};
export type Tokens = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
};
/** What one response says it served. `model` null when no response named one. */
export type Served = {
  model: string | null;
  tokens: Tokens;
  fast: boolean;
  usInference: boolean;
  webSearches: number;
};

export const PRICES_CHECKED = "2026-12-25";
export const WEB_SEARCH_MICROS = 10_000;

/** In the pricing page's column order: input, 5 min cache write, 1 h cache write, cache read, output. */
const r = (
  input: number,
  cacheWrite5m: number,
  cacheWrite1h: number,
  cacheRead: number,
  output: number,
): Rates => ({ input, output, cacheRead, cacheWrite5m, cacheWrite1h });

const OPUS_5 = r(5_000_000, 6_250_000, 10_000_000, 500_000, 25_000_000);
const FALLBACK = r(10_000_000, 12_500_000, 20_000_000, 1_000_000, 50_000_000);

// Source: https://platform.claude.com/docs/en/about-claude/pricing, checked on PRICES_CHECKED.
export const SHIPPED_PRICES: readonly Price[] = [
  {
    model: "claude-fable-5-2",
    ...r(8_000_000, 10_000_000, 16_000_000, 200_000, 40_000_000),
  },
  {
    model: "claude-fable-5-1",
    ...r(10_000_000, 12_500_000, 20_000_000, 250_000, 50_000_000),
  },
  { model: "claude-fable-5", ...FALLBACK },
  ...["claude-opus-5-6", "claude-opus-5-5"].map((model) => ({
    model,
    ...r(4_000_000, 5_000_000, 8_000_000, 200_000, 20_000_000),
  })),
  ...[
    "claude-opus-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
    "claude-opus-4-6",
    "claude-opus-4-5",
  ].map((model) => ({ model, ...OPUS_5 })),
  ...["claude-sonnet-5-6", "claude-sonnet-5-5"].map((model) => ({
    model,
    ...r(2_000_000, 2_500_000, 4_000_000, 100_000, 10_000_000),
  })),
  {
    model: "claude-sonnet-5",
    ...r(2_000_000, 2_500_000, 4_000_000, 200_000, 10_000_000),
  },
  {
    model: "claude-sonnet-4-6",
    ...r(3_000_000, 3_750_000, 6_000_000, 300_000, 15_000_000),
  },
  {
    model: "claude-haiku-5-5",
    ...r(100_000, 125_000, 200_000, 10_000, 500_000),
    long: {
      above: 100_000,
      rates: r(500_000, 625_000, 1_000_000, 50_000, 2_500_000),
    },
  },
  {
    model: "claude-haiku-4-5",
    ...r(1_000_000, 1_250_000, 2_000_000, 100_000, 5_000_000),
  },
  { model: "", ...FALLBACK },
];

const DATE_SUFFIX = 9; // "-" or "@" and eight digits

/** The served name is the row's, or the row's followed by "-" or "@" and exactly eight digits. */
function matches(served: string, row: string): boolean {
  if (served === row) return true;
  if (served.length !== row.length + DATE_SUFFIX || !served.startsWith(row)) {
    return false;
  }
  const sep = served[row.length];
  if (sep !== "-" && sep !== "@") return false;
  for (let i = row.length + 1; i < served.length; i++) {
    const c = served.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

/** A Bedrock id's plain name: no `us.anthropic.` before it and no `-v1:0` after it. Any other name is left as it is. */
const bare = (m: string) =>
  m.replace(/^(?:[a-z-]+\.)?anthropic\.(.+?)(?:-v\d+(?::\d+)?)?$/, "$1");

/** The row for a served name, an own row before a shipped one, else the "" row. In each list the name as served comes before its plain name. Pure. */
export function priceFor(model: string | null, own: readonly Price[]): Price {
  if (model !== null) {
    const find = (rows: readonly Price[], name: string) =>
      rows.find((p) => p.model !== "" && matches(name, p.model));
    for (const rows of [own, SHIPPED_PRICES]) {
      const hit = find(rows, model) ?? find(rows, bare(model));
      if (hit === undefined) continue;
      const list =
        rows === own ? find(SHIPPED_PRICES, bare(hit.model)) : undefined;
      if (list?.long === undefined) return hit;
      // An own row sets no long tier, so the list's proportion holds: saving the shown rates changes nothing, and a discount or a markup reaches long prompts too.
      const { above, rates } = list.long;
      const scaled = (k: keyof Rates) => hit[k] * (rates[k] / list[k]);
      return {
        ...hit,
        long: {
          above,
          rates: r(
            scaled("input"),
            scaled("cacheWrite5m"),
            scaled("cacheWrite1h"),
            scaled("cacheRead"),
            scaled("output"),
          ),
        },
      };
    }
  }
  return (
    own.find((p) => p.model === "") ??
    (SHIPPED_PRICES.find((p) => p.model === "") as Price)
  );
}

/** Whole micro-dollars, rounded up. Pure. */
export function costOf(served: Served, price: Price): number {
  const t = served.tokens;
  const prompt = t.input + t.cacheRead + t.cacheWrite5m + t.cacheWrite1h;
  const rates =
    price.long !== undefined && prompt > price.long.above
      ? price.long.rates
      : price;
  // BigInt, because tokens times a rate an administrator set can pass 2^53.
  const n = BigInt;
  let sum =
    n(t.input) * n(rates.input) +
    n(t.output) * n(rates.output) +
    n(t.cacheRead) * n(rates.cacheRead) +
    n(t.cacheWrite5m) * n(rates.cacheWrite5m) +
    n(t.cacheWrite1h) * n(rates.cacheWrite1h);
  if (served.fast) sum *= 2n;
  // United States inference is 1.1 times: times 11, then divided by ten more.
  let per = 1_000_000n;
  if (served.usInference) {
    sum *= 11n;
    per *= 10n;
  }
  const micros = (sum + per - 1n) / per;
  return Number(micros) + served.webSearches * WEB_SEARCH_MICROS;
}
