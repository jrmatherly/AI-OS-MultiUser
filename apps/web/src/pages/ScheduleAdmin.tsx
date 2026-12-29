import type { OverviewRow, Reason, ScheduleSettings } from "@aios/core";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { ApiError, api, errorMessage, send } from "../api/client";
import {
  ALL_SCHEDULES,
  ALL_SCHEDULES_COLUMNS,
  ALL_SCHEDULES_INTRO,
  BAD_KEEP_DAYS,
  BAD_LIMIT,
  CANCEL,
  dollars,
  fewerKeepDays,
  PERSON_PAUSED,
  RUN_OUTCOME,
  RUN_REASON,
  SAVE,
  SCHEDULE_KEEP_DAYS,
  SCHEDULE_MONTH_LIMIT,
  SCHEDULE_PAUSED,
  SCHEDULE_RUN_LIMIT,
  SCHEDULES_NO_LIMIT_ADMIN,
  SCHEDULES_STOPPED,
  SETTINGS_CHANGED,
  SETTINGS_SAVED,
  STOP_ALL_SCHEDULES,
  UNKNOWN_USER,
} from "../copy";
import { Alerts, useDirectory } from "./Members";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";
import { inZone, nextLine, type OnWire, timingLine } from "./Schedules";
import { microsOf } from "./Usage";

type Row = OnWire<OverviewRow>;
/** `GET /api/admin/schedules`. Amounts in micro-dollars. */
export type Overview = { settings: ScheduleSettings; schedules: Row[] };

// Their sentences say "you" and mean the schedule's person.
const TO_THE_PERSON = ["month", "background", "access", "locked"];

function lastRun(r: Row): string {
  if (r.lastOutcome === null || r.lastEndedAt === null) return "";
  const why = r.lastReason;
  return [
    RUN_OUTCOME[r.lastOutcome],
    inZone(r.lastEndedAt, r.zone),
    why !== null &&
      !TO_THE_PERSON.includes(why) &&
      // Undefined for one this page does not know.
      RUN_REASON[why as Reason],
  ]
    .filter(Boolean)
    .join(" · ");
}

const FIELDS = [
  ["monthLimit", SCHEDULE_MONTH_LIMIT, BAD_LIMIT],
  ["runLimit", SCHEDULE_RUN_LIMIT, BAD_LIMIT],
  ["keepDays", SCHEDULE_KEEP_DAYS, BAD_KEEP_DAYS],
] as const;
type Field = (typeof FIELDS)[number][0];

/** `/scheduled/all`: the limits, and whose schedules run when and at what cost. */
export function ScheduleAdmin() {
  const { directory, missing, error: loadError } = useDirectory();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<Field | null>(null);
  // Settings that wait for a yes, since they delete answers.
  const [asked, setAsked] = useState<ScheduleSettings | null>(null);
  const [saved, setSaved] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // Not `disabled`, which would take the focus from Save.
  const busy = useRef(false);

  /** Resolves with whether it was read. */
  const load = useCallback(async (stored?: ScheduleSettings) => {
    try {
      setOverview(await api<Overview>("/api/admin/schedules"));
      setError(null);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setGone(true);
      else setError(errorMessage(e));
      // The next question goes by what was saved, not by what was last read.
      if (stored !== undefined)
        setOverview((o) => o && { ...o, settings: stored });
      return false;
    }
  }, []);
  useEffect(() => {
    if (!missing) void load();
  }, [missing, load]);
  // What a save stored can differ from what was typed. A reset shows it and leaves the focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new overview is the trigger, not an input
  useEffect(() => form.current?.reset(), [overview]);

  const focusOn = (field: string) =>
    form.current?.querySelector<HTMLElement>(field)?.focus();

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current) return;
    setSaved(false);
    const data = new FormData(e.currentTarget);
    const typed = (field: Field) => String(data.get(field)).trim();
    const monthLimit = microsOf(typed("monthLimit"));
    const runLimit = microsOf(typed("runLimit"));
    const keepDays = Number(typed("keepDays"));
    const bad: Field | null =
      // Left empty it is unset, and no schedule runs.
      monthLimit === null && typed("monthLimit") !== ""
        ? "monthLimit"
        : runLimit === null
          ? "runLimit"
          : !/^\d+$/.test(typed("keepDays")) || keepDays < 1 || keepDays > 30
            ? "keepDays"
            : null;
    setRefused(bad);
    setError(null);
    if (bad !== null || runLimit === null) {
      focusOn(`[name="${bad}"]`);
      return;
    }
    const next = {
      stopped: data.has("stopped"),
      monthLimit,
      runLimit,
      keepDays,
    };
    if (overview !== null && keepDays < overview.settings.keepDays)
      setAsked(next);
    else void store(next);
  }

  async function store(next: ScheduleSettings) {
    if (busy.current) return;
    busy.current = true;
    try {
      await send("/api/admin/schedules/settings", {
        method: "PUT",
        body: JSON.stringify({ ...next, was: overview?.settings }),
      });
      setSaved(true);
      await load(next);
    } catch (err) {
      if (!(err instanceof ApiError && err.code === "SETTINGS_CHANGED"))
        setError(errorMessage(err));
      else if (await load()) setError(SETTINGS_CHANGED);
    }
    busy.current = false;
  }

  function answer(yes: boolean) {
    // The form is back before the focus goes to it.
    flushSync(() => setAsked(null));
    focusOn(yes ? '[type="submit"]' : '[name="keepDays"]');
    if (yes && asked !== null) void store(asked);
  }

  if (missing || gone) return <NotFound />;
  const settings = overview?.settings;
  const shown = {
    monthLimit:
      settings?.monthLimit == null ? "" : settings.monthLimit / 1_000_000,
    runLimit: (settings?.runLimit ?? 0) / 1_000_000,
    keepDays: settings?.keepDays,
  };
  return (
    <main className="wide">
      <h1 tabIndex={-1} ref={focusOnMount}>
        {ALL_SCHEDULES}
      </h1>
      <p>{ALL_SCHEDULES_INTRO}</p>
      <Alerts errors={[loadError, error]} />
      {settings !== undefined && (
        <>
          <div role="status">
            {settings.stopped && <p>{SCHEDULES_STOPPED}</p>}
            {settings.monthLimit === null && <p>{SCHEDULES_NO_LIMIT_ADMIN}</p>}
          </div>
          {asked !== null && (
            <section aria-labelledby="fewer-days">
              <h2 id="fewer-days" tabIndex={-1} ref={focusOnMount}>
                {fewerKeepDays(asked.keepDays)}
              </h2>
              <p className="actions">
                <button type="button" onClick={() => answer(true)}>
                  {SAVE}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => answer(false)}
                >
                  {CANCEL}
                </button>
              </p>
            </section>
          )}
          {/* Hidden and not taken away, so what was typed stays. */}
          <form ref={form} onSubmit={save} hidden={asked !== null}>
            <label className="check">
              <input
                type="checkbox"
                name="stopped"
                defaultChecked={settings.stopped}
              />
              {STOP_ALL_SCHEDULES}
            </label>
            {FIELDS.map(([name, label, sentence]) => (
              <div key={name}>
                <label>
                  {label}
                  <input
                    name={name}
                    inputMode={name === "keepDays" ? "numeric" : "decimal"}
                    autoComplete="off"
                    defaultValue={shown[name]}
                    aria-invalid={refused === name || undefined}
                    aria-describedby={
                      refused === name ? `${name}-refused` : undefined
                    }
                  />
                </label>
                {refused === name && (
                  <p id={`${name}-refused`} className="error">
                    {sentence}
                  </p>
                )}
              </div>
            ))}
            <p>
              <button type="submit">{SAVE}</button>
            </p>
            <p role="status">{saved && SETTINGS_SAVED}</p>
          </form>
        </>
      )}
      {overview !== null && directory !== null && (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: wider than a phone, so it scrolls in itself, by keyboard too.
        <section className="scroll" aria-label={ALL_SCHEDULES} tabIndex={0}>
          <table>
            <thead>
              <tr>
                {ALL_SCHEDULES_COLUMNS.map((c) => (
                  <th key={c} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {overview.schedules.map((r) => (
                <tr key={r.id}>
                  <th scope="row">
                    {directory.members.find((m) => m.id === r.userId)?.name ??
                      UNKNOWN_USER}
                  </th>
                  <td>{timingLine(r)}</td>
                  <td>
                    {r.paused === "person"
                      ? PERSON_PAUSED
                      : r.paused !== null
                        ? SCHEDULE_PAUSED[r.paused]
                        : nextLine(r.nextDueAt, r.zone)}
                  </td>
                  <td>{lastRun(r)}</td>
                  <td>{dollars(r.spent, "up")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}
