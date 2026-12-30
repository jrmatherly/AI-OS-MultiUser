import { modernZone } from "@aios/core/renamed-zones";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { ApiError, send } from "../api/client";
import {
  CANCEL,
  DAY_NAMES,
  EDIT,
  EVERY_DAY,
  NEW_SCHEDULE,
  SAVE,
  SCHEDULE_DAYS,
  SCHEDULE_MAIL,
  SCHEDULE_NAME,
  SCHEDULE_NO_PROMPT,
  SCHEDULE_PERSONAL,
  SCHEDULE_PERSONAL_HINT,
  SCHEDULE_PROMPT,
  SCHEDULE_PROMPT_HINT,
  SCHEDULE_REFUSED,
  SCHEDULE_TIME,
  SCHEDULE_ZONE,
  WEEKDAYS,
} from "../copy";
import { useOpen } from "../open";
import { Alerts } from "./Members";
import { NoteViewLoading } from "./NoteView";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";
import { type Schedule, scheduleRefusal, useListing } from "./Schedules";

const WORK_DAYS = [1, 2, 3, 4, 5];
const ALL_DAYS = [...WORK_DAYS, 6, 7];

const zoneHere = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The browser's zones under the names the server stores, with `own`, the browser's and UTC among them. */
const zones = (own: string) =>
  [
    ...new Set(
      [...Intl.supportedValuesOf("timeZone"), zoneHere(), "UTC", own].map(
        modernZone,
      ),
    ),
  ].sort();

type Field = keyof typeof SCHEDULE_REFUSED;

/** The field a 400 names, or undefined for any other failure. */
function refusedField(e: unknown): Field | undefined {
  if (!(e instanceof ApiError) || e.code !== "INVALID_INPUT") return undefined;
  const field = (e.body as { error?: { field?: string } } | null)?.error?.field;
  return field !== undefined && Object.hasOwn(SCHEDULE_REFUSED, field)
    ? (field as Field)
    : undefined;
}

/** `/scheduled/new` and `/scheduled/:id`. */
export function ScheduleEdit() {
  const { id } = useParams();
  const { listing, missing, error } = useListing();
  if (missing) return <NotFound />;
  if (listing === null) return <NoteViewLoading error={error} />;
  const schedule = listing.schedules.find((s) => s.id === id);
  if (id !== undefined && schedule === undefined) return <NotFound />;
  return (
    <Form
      key={id}
      schedule={schedule}
      mail={listing.mail}
      personal={
        listing.folder.state !== "unavailable" && listing.space !== "none"
      }
    />
  );
}

/** `mail` and `personal`: whether each box is shown. */
function Form({
  schedule,
  mail,
  personal,
}: {
  schedule?: Schedule;
  mail: boolean;
  personal: boolean;
}) {
  const navigate = useNavigate();
  const open = useOpen();
  const form = useRef<HTMLFormElement>(null);
  const [days, setDays] = useState(schedule?.days ?? WORK_DAYS);
  const [refused, setRefused] = useState<{ field: Field; text: string }>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const zone = modernZone(schedule?.zone ?? zoneHere());

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const prompt = String(data.get("prompt"));
    setBusy(true);
    setRefused(undefined);
    setError(null);
    try {
      await send(
        schedule === undefined
          ? "/api/schedules"
          : `/api/schedules/${schedule.id}`,
        {
          method: schedule === undefined ? "POST" : "PUT",
          body: JSON.stringify({
            name: String(data.get("name")),
            prompt,
            // With no box, what it was. On a new one the first is ticked and the second is not.
            mail: mail ? data.has("mail") : (schedule?.mail ?? true),
            personal: personal
              ? data.has("personal")
              : (schedule?.personal ?? false),
            at: String(data.get("at")),
            days,
            zone: String(data.get("zone")),
          }),
        },
      );
      // A person who left while it was saving stays where they went.
      if (open.current) navigate("/scheduled");
    } catch (err) {
      const field = refusedField(err);
      if (field === undefined) setError(scheduleRefusal(err));
      else {
        setRefused({
          field,
          text:
            field === "prompt" && prompt.trim() === ""
              ? SCHEDULE_NO_PROMPT
              : SCHEDULE_REFUSED[field],
        });
        form.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
      }
    } finally {
      setBusy(false);
    }
  }

  /** What ties a field to its refusal, and to `hint` when it has one. */
  const told = (field: Field, hint = "") => {
    const bad = refused?.field === field;
    return {
      name: field,
      "aria-invalid": bad || undefined,
      "aria-describedby":
        `${hint} ${bad ? `${field}-refused` : ""}`.trim() || undefined,
    };
  };
  const refusal = (field: Field): ReactNode =>
    refused?.field === field && (
      <p id={`${field}-refused`} className="error">
        {refused.text}
      </p>
    );

  return (
    <main className="wide">
      <h1 tabIndex={-1} ref={focusOnMount}>
        {schedule === undefined ? NEW_SCHEDULE : `${EDIT} ${schedule.name}`}
      </h1>
      <Alerts errors={[error]} />
      <form ref={form} onSubmit={save}>
        <div>
          <label>
            {SCHEDULE_NAME}
            <input
              {...told("name")}
              defaultValue={schedule?.name}
              autoComplete="off"
            />
          </label>
          {refusal("name")}
        </div>
        <div>
          <label>
            {SCHEDULE_PROMPT}
            <textarea
              {...told("prompt", "prompt-hint")}
              defaultValue={schedule?.prompt}
              rows={8}
            />
          </label>
          {refusal("prompt")}
        </div>
        <p id="prompt-hint" className="hint">
          {SCHEDULE_PROMPT_HINT}
        </p>
        <div>
          <label>
            {SCHEDULE_TIME}
            <input
              {...told("at")}
              type="time"
              defaultValue={schedule?.at ?? "07:00"}
            />
          </label>
          {refusal("at")}
        </div>
        <fieldset>
          <legend>{SCHEDULE_DAYS}</legend>
          <p className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => setDays(ALL_DAYS)}
            >
              {EVERY_DAY}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setDays(WORK_DAYS)}
            >
              {WEEKDAYS}
            </button>
          </p>
          <div className="actions">
            {ALL_DAYS.map((d) => (
              <label key={d} className="check">
                <input
                  {...told("days")}
                  type="checkbox"
                  value={d}
                  checked={days.includes(d)}
                  onChange={(e) =>
                    setDays(
                      e.currentTarget.checked
                        ? [...days, d]
                        : days.filter((x) => x !== d),
                    )
                  }
                />
                {DAY_NAMES[d - 1]}
              </label>
            ))}
          </div>
          {refusal("days")}
        </fieldset>
        <div>
          <label>
            {SCHEDULE_ZONE}
            <select {...told("zone")} defaultValue={zone}>
              {zones(zone).map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </label>
          {refusal("zone")}
        </div>
        {personal && (
          <>
            <label className="check">
              <input
                type="checkbox"
                name="personal"
                aria-describedby="personal-hint"
                defaultChecked={schedule?.personal}
              />
              {SCHEDULE_PERSONAL}
            </label>
            <p id="personal-hint" className="hint">
              {SCHEDULE_PERSONAL_HINT}
            </p>
          </>
        )}
        {mail && (
          <label className="check">
            <input
              type="checkbox"
              name="mail"
              defaultChecked={schedule?.mail ?? true}
            />
            {SCHEDULE_MAIL}
          </label>
        )}
        <p className="actions">
          <button type="submit" disabled={busy}>
            {SAVE}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => navigate("/scheduled")}
          >
            {CANCEL}
          </button>
        </p>
      </form>
    </main>
  );
}
