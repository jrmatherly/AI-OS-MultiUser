import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ApiError, api, errorMessage, send } from "../api/client";
import {
  ANY_OTHER_MODEL,
  BAD_LIMIT,
  BAD_PRICE,
  DEFAULT_LIMIT_FIELD,
  defaultLimitCell,
  defaultLimitNow,
  dollars,
  estimatedAnswers,
  NO_DEFAULT_NOW,
  NO_LIMIT,
  NO_LIMIT_NOW,
  noLongerMember,
  ownLimitCell,
  PRICE_COLUMNS,
  PRICE_SET_HERE,
  PRICES,
  PRICES_INTRO,
  personLimitField,
  personLimitNow,
  personUsesDefault,
  priceField,
  priceShipped,
  REMOVE_DEFAULT,
  REMOVE_LIMIT,
  SAVE,
  UNKNOWN_USER,
  USAGE,
  USAGE_COLUMNS,
  USAGE_MONTH,
  USE_DEFAULT,
  USE_SHIPPED_PRICE,
  unpricedModel,
  usageTotal,
  words,
  YOUR_LIMIT_FIELD,
  yourLimit,
  yourLimitNow,
} from "../copy";
import { isStandalone } from "../desktop";
import { Alerts, useDirectory } from "./Members";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";

/** `GET /api/admin/usage`. Amounts in micro-dollars. */
type UsageView = {
  month: string;
  defaultLimit: number | null;
  people: {
    userId: string;
    spent: number;
    answers: number;
    estimated: number;
  }[];
  limits: { userId: string; limit: number }[];
  unpriced: string[];
};
const RATES = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite5m",
  "cacheWrite1h",
] as const;
type Rates = Record<(typeof RATES)[number], number>;
// Each rate with its column: PRICE_COLUMNS is the model's column, then the rates in this order.
const RATE_FIELDS = RATES.map(
  (k, i) => [k, PRICE_COLUMNS[i + 1] ?? k] as const,
);
/** `shipped` null: a model charged at the "" row, with no row of its own. */
type PriceRow = Rates & { model: string; shipped: boolean | null };
type Prices = { checked: string; prices: PriceRow[] };

/** Dollars as typed, in micro-dollars, or null unless 0 to 1,000,000. */
export function microsOf(text: string): number | null {
  const t = text.trim();
  // Digits only: Number() would also take "1e3" and "0x10".
  if (!/^\d+(\.\d+)?$/.test(t) || Number(t) > 1_000_000) return null;
  return Math.round(Number(t) * 1_000_000);
}

const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

const dayName = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/** This month by UTC and the eleven before it, newest first. */
function lastMonths(): string[] {
  const now = new Date();
  return Array.from({ length: 12 }, (_, i) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))
      .toISOString()
      .slice(0, 7),
  );
}

/** A field in dollars, Save, and a second button when `clear` is given. */
function LimitForm(props: {
  label: string;
  save(micros: number): void;
  bad(): void;
  clear?: { text: string; run(): void };
}) {
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const micros = microsOf(String(new FormData(e.currentTarget).get("limit")));
    if (micros === null) props.bad();
    else props.save(micros);
  }
  return (
    <form onSubmit={submit}>
      <label>
        {props.label}
        <input name="limit" inputMode="decimal" autoComplete="off" />
      </label>
      <button type="submit">{SAVE}</button>
      {props.clear !== undefined && (
        <button type="button" className="secondary" onClick={props.clear.run}>
          {props.clear.text}
        </button>
      )}
    </form>
  );
}

/** `/usage`: what each person used this month, their limits and the prices. For one person alone: one sum, one limit and the prices. */
export function Usage() {
  const { directory, missing, error: loadError } = useDirectory();
  const [month, setMonth] = useState<string | null>(null);
  const [usage, setUsage] = useState<UsageView | null>(null);
  const [prices, setPrices] = useState<Prices | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const selected = useRef(month);
  selected.current = month;

  const load = useCallback(async () => {
    try {
      const query = month === null ? "" : `?month=${month}`;
      const u = await api<UsageView>(`/api/admin/usage${query}`);
      // An older load that answers after a newer pick is dropped.
      if (selected.current !== null && u.month !== selected.current) return;
      setUsage(u);
      setPrices(await api<Prices>("/api/admin/prices"));
      setError(null);
    } catch (e) {
      if (month !== selected.current) return;
      if (e instanceof ApiError && e.status === 404) setGone(true);
      else {
        // Else the last month's table would stand under the new month's name.
        setUsage(null);
        setError(errorMessage(e));
      }
    }
  }, [month]);
  useEffect(() => {
    if (!missing) void load();
  }, [missing, load]);

  /** Sends one change, says `done` and reads the page again. */
  async function change(
    method: string,
    path: string,
    body: unknown,
    done: string | null,
    bad: string,
  ) {
    setStatus(null);
    setError(null);
    try {
      await send(path, { method, body: JSON.stringify(body) });
      setStatus(done);
      await load();
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === "INVALID_INPUT"
          ? bad
          : errorMessage(e),
      );
    }
  }
  const refuse = (sentence: string) => {
    setStatus(null);
    setError(sentence);
  };

  if (missing || gone) return <NotFound />;
  const fallback = usage?.defaultLimit ?? null;
  const alone = isStandalone();
  const limitText = (userId: string) => {
    const own = usage?.limits.find((l) => l.userId === userId);
    if (own !== undefined) return ownLimitCell(dollars(own.limit, "down"));
    return fallback === null
      ? NO_LIMIT
      : defaultLimitCell(dollars(fallback, "down"));
  };
  const members = directory?.members ?? [];
  const memberIds = new Set(members.map((m) => m.id));
  const rows = [
    ...members.map((m) => ({ userId: m.id, name: m.name })),
    ...(usage?.people ?? [])
      .filter((p) => !memberIds.has(p.userId))
      .map((p) => {
        const left = directory?.removed.find((r) => r.id === p.userId);
        return {
          userId: p.userId,
          name: left === undefined ? UNKNOWN_USER : noLongerMember(left.name),
        };
      }),
  ];
  const used = (userId: string) =>
    usage?.people.find((p) => p.userId === userId);
  const total = (usage?.people ?? []).reduce((n, p) => n + p.spent, 0);
  const estimated = (usage?.people ?? []).reduce((n, p) => n + p.estimated, 0);
  const months = lastMonths();
  const shown = month ?? usage?.month ?? months[0];

  const anyOther = prices?.prices.find((p) => p.model === "");
  const priceRows: PriceRow[] =
    prices === null || anyOther === undefined
      ? []
      : [
          ...prices.prices.filter((p) => p.model !== ""),
          ...(usage?.unpriced ?? []).map((model) => ({
            ...anyOther,
            model,
            shipped: null,
          })),
          anyOther,
        ];

  return (
    <main className="wide">
      <h1 tabIndex={-1} ref={focusOnMount}>
        {USAGE}
      </h1>
      <p>{words().USAGE_INTRO}</p>
      {status !== null && <p role="status">{status}</p>}
      <Alerts errors={[loadError, error]} />
      <label>
        {USAGE_MONTH}
        <select value={shown} onChange={(e) => setMonth(e.currentTarget.value)}>
          {months.map((m) => (
            <option key={m} value={m}>
              {monthName(m)}
            </option>
          ))}
        </select>
      </label>
      {usage !== null && directory !== null && (
        <>
          {!alone && (
            <table>
              <thead>
                <tr>
                  {USAGE_COLUMNS.map((c) => (
                    <th key={c} scope="col">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.userId}>
                    <th scope="row">{r.name}</th>
                    <td>{dollars(used(r.userId)?.spent ?? 0, "up")}</td>
                    <td>{limitText(r.userId)}</td>
                    <td>{used(r.userId)?.answers ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p>{usageTotal(monthName(usage.month), dollars(total, "up"))}</p>
          {estimated > 0 && <p>{estimatedAnswers(estimated)}</p>}
          {alone && (
            <p>
              {yourLimit(fallback === null ? null : dollars(fallback, "down"))}
            </p>
          )}
          <LimitForm
            label={alone ? YOUR_LIMIT_FIELD : DEFAULT_LIMIT_FIELD}
            bad={() => refuse(BAD_LIMIT)}
            save={(limit) =>
              change(
                "PUT",
                "/api/admin/usage/default-limit",
                { limit },
                (alone ? yourLimitNow : defaultLimitNow)(
                  dollars(limit, "down"),
                ),
                BAD_LIMIT,
              )
            }
            clear={
              fallback === null
                ? undefined
                : {
                    text: alone ? REMOVE_LIMIT : REMOVE_DEFAULT,
                    run: () =>
                      change(
                        "PUT",
                        "/api/admin/usage/default-limit",
                        { limit: null },
                        alone ? NO_LIMIT_NOW : NO_DEFAULT_NOW,
                        BAD_LIMIT,
                      ),
                  }
            }
          />
          {(alone ? [] : members).map((m) => {
            const path = `/api/admin/usage/limits/${encodeURIComponent(m.id)}`;
            const own = usage.limits.some((l) => l.userId === m.id);
            return (
              <LimitForm
                key={m.id}
                label={personLimitField(m.name)}
                bad={() => refuse(BAD_LIMIT)}
                save={(limit) =>
                  change(
                    "PUT",
                    path,
                    { limit },
                    personLimitNow(m.name, dollars(limit, "down")),
                    BAD_LIMIT,
                  )
                }
                clear={
                  own
                    ? {
                        text: USE_DEFAULT,
                        run: () =>
                          change(
                            "PUT",
                            path,
                            { limit: null },
                            personUsesDefault(m.name),
                            BAD_LIMIT,
                          ),
                      }
                    : undefined
                }
              />
            );
          })}
        </>
      )}
      <h2>{PRICES}</h2>
      <p>{PRICES_INTRO}</p>
      {usage?.unpriced.map((model) => (
        <p key={model}>{unpricedModel(model)}</p>
      ))}
      {prices !== null && (
        <table>
          <thead>
            <tr>
              {PRICE_COLUMNS.map((c) => (
                <th key={c} scope="col">
                  {c}
                </th>
              ))}
              <td />
            </tr>
          </thead>
          <tbody>
            {priceRows.map((p) => {
              const name = p.model === "" ? ANY_OTHER_MODEL : p.model;
              const form = `price-${p.model}`;
              async function save(e: FormEvent<HTMLFormElement>) {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const rates = RATES.map((k) => microsOf(String(data.get(k))));
                if (rates.some((r) => r === null)) return refuse(BAD_PRICE);
                await change(
                  "PUT",
                  "/api/admin/prices",
                  {
                    model: p.model,
                    ...Object.fromEntries(RATES.map((k, i) => [k, rates[i]])),
                  },
                  null,
                  BAD_PRICE,
                );
              }
              return (
                // Keyed by the rates too, so a saved price shows in its fields.
                <tr key={`${p.model}:${RATES.map((k) => p[k]).join()}`}>
                  <th scope="row">{name}</th>
                  {RATE_FIELDS.map(([k, column]) => (
                    <td key={k}>
                      <input
                        form={form}
                        name={k}
                        inputMode="decimal"
                        autoComplete="off"
                        aria-label={priceField(column, name)}
                        defaultValue={String(p[k] / 1_000_000)}
                      />
                    </td>
                  ))}
                  <td>
                    {p.shipped === true && (
                      <p>{priceShipped(dayName(prices.checked))}</p>
                    )}
                    {p.shipped === false && <p>{PRICE_SET_HERE}</p>}
                    <form id={form} onSubmit={save}>
                      <button type="submit">{SAVE}</button>
                      {p.shipped === false && (
                        <button
                          type="button"
                          className="secondary"
                          onClick={() =>
                            change(
                              "DELETE",
                              "/api/admin/prices",
                              { model: p.model },
                              null,
                              BAD_PRICE,
                            )
                          }
                        >
                          {USE_SHIPPED_PRICE}
                        </button>
                      )}
                    </form>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </main>
  );
}
