import type { RunView, ScheduleView, Timing } from "@aios/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ApiError, api, errorMessage, send } from "../api/client";
import {
  ALL_SCHEDULES,
  ANSWER_HIDDEN,
  ANSWERS,
  answersKept,
  CANCEL,
  DELETE,
  DELETE_SCHEDULE,
  EDIT,
  NEW_SCHEDULE,
  NO_SCHEDULES,
  nextRun,
  PAUSE,
  RESUME,
  RUN_NEW,
  RUN_NOW,
  RUN_OUTCOME,
  RUN_REASON,
  RUN_RUNNING,
  SCHEDULE_PAUSED,
  SCHEDULE_REFUSALS,
  SCHEDULED_INTRO,
  SCHEDULES_NO_LIMIT,
  SCHEDULES_NO_LIMIT_ADMIN,
  SCHEDULES_STOPPED,
  scheduled,
  scheduleTiming,
} from "../copy";
import { Alerts } from "./Members";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";
import { isAdmin, useMe } from "./Shell";

/** A type of core's as JSON carries it. */
export type OnWire<T> = {
  [K in keyof T]: T[K] extends Date
    ? string
    : T[K] extends Date | null
      ? string | null
      : T[K];
};
export type Schedule = OnWire<ScheduleView>;
export type Run = OnWire<RunView>;
/** `GET /api/schedules`. `mail`: the server can send any. */
export type Listing = {
  schedules: Schedule[];
  runs: Run[];
  state: "on" | "stopped" | "no-limit";
  keepDays: number;
  mail: boolean;
  /** The Automation folder. A scheduled run reads it only in `on`. */
  folder: { state: "unavailable" | "off" | "agree" | "on"; empty: boolean };
};

/** The person's schedules and runs. `missing`: scheduled runs are off. */
export function useListing() {
  const [listing, setListing] = useState<Listing | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** `quiet`: nobody asked for this read, so a failure is not told. */
  const reload = useCallback(async (quiet = false) => {
    try {
      setListing(await api<Listing>("/api/schedules"));
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setMissing(true);
      else if (!quiet) setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { listing, missing, error, reload };
}

/** A refusal's own sentence, or the usual message. */
export const scheduleRefusal = (e: unknown) =>
  e instanceof ApiError && Object.hasOwn(SCHEDULE_REFUSALS, e.code)
    ? SCHEDULE_REFUSALS[e.code as keyof typeof SCHEDULE_REFUSALS]
    : errorMessage(e);

/** `at`, by the clock of the schedule's zone. */
export function inZone(at: string, zone: string): string {
  const text = (timeZone: string) =>
    new Date(at).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });
  try {
    return text(zone);
  } catch {
    // An older browser does not know every zone the server does.
    return `${text("UTC")} UTC`;
  }
}

/** Empty for a time that has passed: all schedules are stopped, no limit is set, or the run waits its turn. */
export const nextLine = (at: string | null, zone: string) =>
  at !== null && Date.parse(at) > Date.now() ? nextRun(inZone(at, zone)) : "";

/** When a run was due, with its schedule's zone: a list mixes the zones of several. */
export const dueLine = (r: Run, zone: string) =>
  `${inZone(r.dueAt, zone)} · ${zone}`;

export const timingLine = (t: Timing) =>
  `${scheduleTiming(t.at, t.days)} · ${t.zone}`;

/** An answer the person can open and has not. */
const isNew = (r: Run) => r.outcome === "done" && !r.opened && !r.hidden;

const runState = (r: Run) =>
  isNew(r)
    ? RUN_NEW
    : r.outcome === null
      ? RUN_RUNNING
      : RUN_OUTCOME[r.outcome];

const POLL_MS = 5_000;

/** `/scheduled`: the person's schedules, and the runs of all of them, newest first. */
export function Schedules() {
  const admin = isAdmin(useMe());
  const { listing, missing, error: loadError, reload } = useListing();
  const [deleting, setDeleting] = useState<Schedule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const polls = !missing && listing?.runs.some((r) => r.outcome === null);
  useEffect(() => {
    if (!polls) return;
    let timer: ReturnType<typeof setTimeout>;
    let left = false;
    const next = () => {
      timer = setTimeout(async () => {
        await reload(true);
        if (!left) next();
      }, POLL_MS);
    };
    next();
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [polls, reload]);

  /** Sends one change and reads the list again. A second press meanwhile does nothing. */
  async function change(s: Schedule, method: string, act = "") {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    try {
      await send(`/api/schedules/${s.id}${act}`, { method });
    } catch (e) {
      setError(scheduleRefusal(e));
    }
    await reload();
    if (method === "DELETE") setDeleting(null);
    busy.current = false;
  }

  if (missing) return <NotFound />;
  if (deleting !== null) {
    return (
      <main className="wide" key="delete">
        <h1 tabIndex={-1} ref={focusOnMount}>
          {DELETE} {deleting.name}
        </h1>
        <p>{DELETE_SCHEDULE}</p>
        <p className="actions">
          <button type="button" onClick={() => change(deleting, "DELETE")}>
            {DELETE}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => setDeleting(null)}
          >
            {CANCEL}
          </button>
        </p>
      </main>
    );
  }
  const schedules = listing?.schedules ?? [];
  const runs = listing?.runs ?? [];
  return (
    <main className="wide" key="list">
      <h1 tabIndex={-1} ref={focusOnMount}>
        {scheduled(runs.filter(isNew).length)}
      </h1>
      <p>{SCHEDULED_INTRO}</p>
      <Alerts errors={[loadError, error]} />
      {listing?.state === "stopped" && <p>{SCHEDULES_STOPPED}</p>}
      {listing?.state === "no-limit" && (
        <p>{admin ? SCHEDULES_NO_LIMIT_ADMIN : SCHEDULES_NO_LIMIT}</p>
      )}
      <p className="actions">
        <Link className="button" to="/scheduled/new">
          {NEW_SCHEDULE}
        </Link>
        {admin && <Link to="/scheduled/all">{ALL_SCHEDULES}</Link>}
      </p>
      {listing !== null && schedules.length === 0 && <p>{NO_SCHEDULES}</p>}
      {schedules.map((s) => {
        const id = `schedule-${s.id}`;
        const going = runs.some(
          (r) => r.scheduleId === s.id && r.outcome === null,
        );
        return (
          <section key={s.id} aria-labelledby={id}>
            <h2 id={id}>{s.name}</h2>
            <p>{timingLine(s)}</p>
            <p role="status">
              {[
                s.paused !== null
                  ? SCHEDULE_PAUSED[s.paused]
                  : nextLine(s.nextDueAt, s.zone),
                going && RUN_RUNNING,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p className="actions">
              <button type="button" onClick={() => change(s, "POST", "/run")}>
                {RUN_NOW}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  change(s, "POST", s.paused === null ? "/pause" : "/resume")
                }
              >
                {s.paused === null ? PAUSE : RESUME}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setError(null);
                  setDeleting(s);
                }}
              >
                {DELETE}
              </button>
              <Link to={`/scheduled/${s.id}`}>{EDIT}</Link>
            </p>
          </section>
        );
      })}
      {listing !== null && runs.length > 0 && (
        <section aria-labelledby="answers">
          <h2 id="answers">{ANSWERS}</h2>
          <ul className="activity">
            {runs.map((r) => {
              const s = schedules.find((x) => x.id === r.scheduleId);
              // Both come from one read, so each run has its schedule.
              if (s === undefined) return null;
              const why = r.hidden
                ? ANSWER_HIDDEN
                : r.reason !== null && RUN_REASON[r.reason];
              return (
                <li key={r.id}>
                  {isNew(r) ? <strong>{RUN_NEW}</strong> : runState(r)}
                  {" · "}
                  {r.outcome === "done" && !r.hidden ? (
                    <Link to={`/scheduled/answers/${r.id}`}>{s.name}</Link>
                  ) : (
                    s.name
                  )}
                  {` · ${dueLine(r, s.zone)}`}
                  {why && ` · ${why}`}
                </li>
              );
            })}
          </ul>
          <p>{answersKept(listing.keepDays)}</p>
        </section>
      )}
    </main>
  );
}
