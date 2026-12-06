import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import {
  SKILL_BODY,
  SKILL_FORM,
  SKILL_NAME,
  SKILL_ORG_BOX,
  SKILL_ORG_WRITERS,
  SKILL_PERSONAL,
  SKILL_PERSONAL_BOX,
  SKILL_PERSONAL_OFF,
  SKILL_SEND,
  SKILL_WHEN,
  SKILLS,
  SKILLS_INTRO,
  skillSent,
  skillState,
  skillsWaiting,
  skillVersionHeading,
} from "../copy";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";
import { type Audience, skillRefusal } from "./SkillVersion";

/** One entry of `GET /api/skills`. */
type Skill = {
  name: string;
  inUse: number | null;
  shipped: boolean;
  waiting: number;
  versions: { version: number }[];
  /** Null for a name a later release dropped that has no version. */
  description: string | null;
  personal: boolean | null;
  audience: Audience | null;
};

type Listing = { skills: Skill[]; personalNotes: boolean };

/** `/skills`: every skill, and the form to send a version. */
export function Skills() {
  const [listing, setListing] = useState<Listing | null>(null);
  const [missing, setMissing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api<Listing>("/api/skills").then(
        (l) => {
          setListing(l);
          setLoadError(null);
        },
        (e) =>
          e instanceof ApiError && e.status === 404
            ? setMissing(true)
            : setLoadError(errorMessage(e)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setSent(null);
    setRefused(null);
    try {
      const r = await post<{ name: string; version: number }>("/api/skills", {
        name: String(data.get("name")),
        description: String(data.get("description")),
        body: String(data.get("body")),
        personal: data.get("personal") !== null,
        audience: data.get("orgWriters") !== null ? "org-writers" : "everyone",
      });
      form.reset();
      setSent(skillSent(r.version, r.name));
      await load();
    } catch (err) {
      setRefused(skillRefusal(err));
    } finally {
      setBusy(false);
    }
  }

  if (missing) return <NotFound />;
  return (
    <main className="wide">
      <h1 tabIndex={-1} ref={focusOnMount}>
        {SKILLS}
      </h1>
      <p>{SKILLS_INTRO}</p>
      {loadError !== null && (
        <p role="alert" className="error">
          {loadError}
        </p>
      )}
      {listing?.skills.map((s) => {
        const id = `skill-${s.name}`;
        const versions = [
          ...(s.shipped ? [0] : []),
          ...s.versions.map((v) => v.version),
        ];
        return (
          <section key={s.name} aria-labelledby={id}>
            <h2 id={id}>{s.name}</h2>
            <p className="value">{s.description}</p>
            <p>{skillState(s.inUse)}</p>
            {s.waiting > 0 && <p>{skillsWaiting(s.waiting)}</p>}
            {s.personal && (
              <p>
                {listing.personalNotes ? SKILL_PERSONAL : SKILL_PERSONAL_OFF}
              </p>
            )}
            {s.audience === "org-writers" && <p>{SKILL_ORG_WRITERS}</p>}
            <ul>
              {versions.map((v) => (
                <li key={v}>
                  <Link to={`/skills/${encodeURIComponent(s.name)}/${v}`}>
                    {skillVersionHeading(v, s.name)}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <h2>{SKILL_FORM}</h2>
      {sent !== null && <p role="status">{sent}</p>}
      {refused !== null && (
        <p role="alert" className="error">
          {refused}
        </p>
      )}
      <form onSubmit={send}>
        <label>
          {SKILL_NAME}
          <input name="name" autoComplete="off" required />
        </label>
        <label>
          {SKILL_WHEN}
          <input name="description" autoComplete="off" required />
        </label>
        <label>
          {SKILL_BODY}
          <textarea name="body" rows={12} required />
        </label>
        <label>
          <input type="checkbox" name="personal" /> {SKILL_PERSONAL_BOX}
        </label>
        <label>
          <input type="checkbox" name="orgWriters" /> {SKILL_ORG_BOX}
        </label>
        <button type="submit" disabled={busy}>
          {SKILL_SEND}
        </button>
      </form>
    </main>
  );
}
