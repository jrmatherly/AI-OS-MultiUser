import { describe, expect, it } from "vitest";
import { MAX_MICROS } from "./budget.js";
import {
  costOf,
  type Price,
  priceFor,
  type Rates,
  type Served,
  SHIPPED_PRICES,
  WEB_SEARCH_MICROS,
} from "./prices.js";

const shipped = (model: string): Price => {
  const p = SHIPPED_PRICES.find((r) => r.model === model);
  if (p === undefined) throw new Error(`no shipped row ${model}`);
  return p;
};

const served = (over: Partial<Served> & Partial<Served["tokens"]>): Served => ({
  model: over.model ?? null,
  tokens: {
    input: over.input ?? 0,
    output: over.output ?? 0,
    cacheRead: over.cacheRead ?? 0,
    cacheWrite5m: over.cacheWrite5m ?? 0,
    cacheWrite1h: over.cacheWrite1h ?? 0,
  },
  fast: over.fast ?? false,
  usInference: over.usInference ?? false,
  webSearches: over.webSearches ?? 0,
});

const rates = (n: number): Rates => ({
  input: n,
  output: n,
  cacheRead: n,
  cacheWrite5m: n,
  cacheWrite1h: n,
});

const KINDS = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite5m",
  "cacheWrite1h",
] as const;

describe("prices", () => {
  it("a served name matches its row exactly or with a date after it, and nothing looser", () => {
    const sonnet = shipped("claude-sonnet-5-5");
    for (const name of [
      "claude-sonnet-5-5",
      "claude-sonnet-5-5-20261001",
      "claude-sonnet-5-5@20261001",
    ]) {
      expect(priceFor(name, [])).toEqual(sonnet);
    }
    expect(priceFor("claude-haiku-4-5-20251001", [])).toEqual(
      shipped("claude-haiku-4-5"),
    );
    const fallback = shipped("");
    for (const name of [
      "claude-sonnet-5-7",
      "claude-sonnet-5-5-fast",
      "claude-sonnet-5-5-2026100",
      "claude-sonnet-5-5-eu",
      "my-deployment",
      "claude-haiku-5-5-v2",
      "claude-haiku-5-5-v1:0",
      "fake",
      null,
    ]) {
      expect(priceFor(name, [])).toEqual(fallback);
    }
    const own: Price[] = [{ model: "my-deployment", ...rates(1) }];
    expect(priceFor("my-deployment-v2", own)).toEqual(fallback);
  });

  it("a Bedrock name finds its shipped price", () => {
    for (const [name, row] of [
      ["anthropic.claude-haiku-5-5", "claude-haiku-5-5"],
      ["us.anthropic.claude-haiku-5-5", "claude-haiku-5-5"],
      ["global.anthropic.claude-haiku-5-5", "claude-haiku-5-5"],
      ["eu.anthropic.claude-haiku-5-5", "claude-haiku-5-5"],
      ["us-gov.anthropic.claude-haiku-5-5", "claude-haiku-5-5"],
      ["anthropic.claude-haiku-4-5-20251001-v1:0", "claude-haiku-4-5"],
      ["global.anthropic.claude-opus-4-6-v1", "claude-opus-4-6"],
    ] as const) {
      expect([name, priceFor(name, [])]).toEqual([name, shipped(row)]);
    }
  });

  it("an own price for the exact name wins over one for the plain name", () => {
    const plain: Price = { model: "claude-sonnet-5-5", ...rates(1) };
    const exact: Price = {
      model: "us.anthropic.claude-sonnet-5-5",
      ...rates(2),
    };
    for (const own of [
      [plain, exact],
      [exact, plain],
    ]) {
      expect(priceFor(exact.model, own)).toEqual(exact);
      expect(priceFor("global.anthropic.claude-sonnet-5-5", own)).toEqual(
        plain,
      );
      expect(priceFor(plain.model, own)).toEqual(plain);
    }
  });

  it("own prices for us. and global. each keep to their own", () => {
    const own: Price[] = [
      { model: "us.anthropic.claude-sonnet-5-5", ...rates(1) },
      { model: "global.anthropic.claude-sonnet-5-5", ...rates(2) },
    ];
    for (const row of own) expect(priceFor(row.model, own)).toEqual(row);
    for (const name of ["anthropic.claude-sonnet-5-5", "claude-sonnet-5-5"]) {
      expect(priceFor(name, own)).toEqual(shipped("claude-sonnet-5-5"));
    }
  });

  it("an own price under a Bedrock name keeps the long tier", () => {
    const { long, ...base } = shipped("claude-haiku-5-5");
    const model = "us.anthropic.claude-haiku-5-5";
    expect(long).toBeDefined();
    expect(priceFor(model, [{ ...base, model }])).toEqual({
      ...base,
      model,
      long,
    });
  });

  it("an administrator's row wins over the shipped one, and their default over the shipped default", () => {
    const own: Price[] = [
      { model: "claude-sonnet-5-5", ...rates(7) },
      { model: "", ...rates(9) },
    ];
    expect(priceFor("claude-sonnet-5-5-20261001", own)).toEqual(own[0]);
    expect(priceFor("claude-haiku-4-5", own)).toEqual(
      shipped("claude-haiku-4-5"),
    );
    expect(priceFor("fake", own)).toEqual(own[1]);
    expect(priceFor(null, own)).toEqual(own[1]);
  });

  it("an own price for a model with a long tier keeps the shipped long tier", () => {
    const haiku = shipped("claude-haiku-5-5");
    const { long: _, ...base } = haiku;
    const own: Price[] = [
      base,
      { model: "claude-sonnet-5-5", ...rates(7_000_000) },
    ];
    const long = served({ input: 150_000 });
    for (const name of ["claude-haiku-5-5", "claude-haiku-5-5-20261001"]) {
      expect(costOf(long, priceFor(name, own))).toBe(costOf(long, haiku));
    }
    const dated: Price[] = [{ ...base, model: "claude-haiku-5-5-20261001" }];
    expect(costOf(long, priceFor("claude-haiku-5-5-20261001", dated))).toBe(
      costOf(long, haiku),
    );
    // A model with no long tier is charged at its own row alone, as before.
    expect(priceFor("claude-sonnet-5-5", own)).toEqual(own[1]);
    expect(costOf(long, priceFor("claude-sonnet-5-5", own))).toBe(1_050_000);
  });

  it("an own price moves the long rates in the shipped proportion, kind by kind", () => {
    const { long: _, ...base } = shipped("claude-haiku-5-5");
    // Input a tenth dearer, output at half the list price, the rest as shipped.
    const own: Price[] = [{ ...base, input: 110_000, output: 250_000 }];
    const price = priceFor("claude-haiku-5-5", own);
    expect(costOf(served({ input: 100_000 }), price)).toBe(11_000);
    expect(costOf(served({ input: 200_000 }), price)).toBe(110_000);
    expect(price.long?.rates).toEqual({
      input: 550_000,
      output: 1_250_000,
      cacheRead: 50_000,
      cacheWrite5m: 625_000,
      cacheWrite1h: 1_000_000,
    });
  });

  it("a row's name is compared as text", () => {
    const own: Price[] = [
      { model: ".*", ...rates(1) },
      { model: "claude(", ...rates(2) },
    ];
    expect(priceFor("claude-sonnet-5-5", own)).toEqual(
      shipped("claude-sonnet-5-5"),
    );
    expect(priceFor("claude(-20261001", own)).toEqual(own[1]);
    expect(priceFor(".*", own)).toEqual(own[0]);
  });

  it("the 5.6 models have rows of their own, not the default's", () => {
    // Input, 5 min cache write, 1 h cache write, cache read, output.
    for (const [
      model,
      input,
      cacheWrite5m,
      cacheWrite1h,
      cacheRead,
      output,
    ] of [
      ["claude-opus-5-6", 4_000_000, 5_000_000, 8_000_000, 200_000, 20_000_000],
      [
        "claude-sonnet-5-6",
        2_000_000,
        2_500_000,
        4_000_000,
        100_000,
        10_000_000,
      ],
    ] as const) {
      expect(priceFor(model, [])).toEqual({
        model,
        input,
        cacheWrite5m,
        cacheWrite1h,
        cacheRead,
        output,
      });
    }
  });

  it("every shipped long rate is a whole multiple of its short one", () => {
    // An own price is scaled by this ratio, and costOf's BigInt throws on a fraction.
    for (const row of SHIPPED_PRICES) {
      if (row.long === undefined) continue;
      for (const k of KINDS) expect(row.long.rates[k] % row[k]).toBe(0);
    }
  });

  it("the shipped default is at least every shipped row, kind by kind", () => {
    const fallback = shipped("");
    for (const row of SHIPPED_PRICES) {
      for (const k of KINDS) {
        expect(fallback[k]).toBeGreaterThanOrEqual(row[k]);
        if (row.long !== undefined) {
          expect(fallback[k]).toBeGreaterThanOrEqual(row.long.rates[k]);
        }
      }
    }
  });

  it("the cost is the tokens at their rates, rounded up to a whole micro-dollar", () => {
    const s = served({
      input: 1_000,
      output: 200,
      cacheRead: 4_000,
      cacheWrite5m: 500,
    });
    expect(costOf(s, shipped("claude-sonnet-4-6"))).toBe(9_075);
    expect(costOf(served({ input: 1 }), shipped("claude-haiku-5-5"))).toBe(1);
  });

  it("Haiku 5.5 is charged by the prompt's length", () => {
    const haiku = shipped("claude-haiku-5-5");
    expect(costOf(served({ input: 100_000 }), haiku)).toBe(10_000);
    expect(costOf(served({ input: 100_001 }), haiku)).toBe(50_001);
    // 90,000 at 0.50 and 10,001 at 0.05 dollars a million.
    expect(costOf(served({ input: 90_000, cacheRead: 10_001 }), haiku)).toBe(
      45_501,
    );
  });

  it("fast doubles the cost, United States inference adds a tenth, and each web search adds 10,000", () => {
    const sonnet = shipped("claude-sonnet-4-6");
    const base = {
      input: 1_000,
      output: 200,
      cacheRead: 4_000,
      cacheWrite5m: 500,
    };
    expect(costOf(served({ ...base, fast: true }), sonnet)).toBe(18_150);
    expect(costOf(served({ ...base, usInference: true }), sonnet)).toBe(9_983);
    expect(
      costOf(served({ ...base, fast: true, usInference: true }), sonnet),
    ).toBe(19_965);
    expect(costOf(served({ ...base, webSearches: 2 }), sonnet)).toBe(29_075);
    expect(WEB_SEARCH_MICROS).toBe(10_000);
  });

  it("a multiplier never adds a micro-dollar of its own", () => {
    const haiku = shipped("claude-haiku-5-5");
    expect(costOf(served({ input: 500 }), haiku)).toBe(50);
    expect(costOf(served({ input: 500, usInference: true }), haiku)).toBe(55);
  });

  it("a cost past 2^53 in its working is still exact", () => {
    const price: Price = { model: "x", ...rates(MAX_MICROS) };
    expect(costOf(served({ output: 2_000_000 }), price)).toBe(
      2_000_000_000_000,
    );
  });
});
