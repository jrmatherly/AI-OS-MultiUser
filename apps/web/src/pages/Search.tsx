import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { errorMessage, post } from "../api/client";
import { renderSnippet } from "../markdown/render";
import { noteScope, scopeName } from "../notes";
import { useMe } from "./Shell";

type Hit = {
  id: string;
  scope: "org" | "team";
  teamId?: string;
  path: string;
  title: string;
  snippet: string;
};

/** Organization and team notes. The query stays out of the page's address, which a browser keeps in its history. */
export function Search() {
  const me = useMe();
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = String(new FormData(e.currentTarget).get("q") ?? "");
    setBusy(true);
    setError(null);
    try {
      // In the body: once unlocked the term is personal text, and a proxy logs addresses.
      const r = await post<{ shared: Hit[] }>("/api/search", { q });
      setHits(r.shared);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="wide">
      <h1>Search</h1>
      <form className="search" onSubmit={onSubmit}>
        <label>
          Search notes
          <input
            name="q"
            type="search"
            minLength={2}
            maxLength={200}
            required
          />
        </label>
        <button type="submit" disabled={busy}>
          Search
        </button>
      </form>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {hits !== null && hits.length === 0 && <p>No notes match.</p>}
      {hits !== null && hits.length > 0 && (
        <ul className="notes" aria-label="Results">
          {hits.map((h) => (
            <li key={h.id}>
              <Link to={`/notes/${h.id}`}>{h.title}</Link>
              <span className="path">
                {scopeName(noteScope(h), me) ?? "Team"} · {h.path}
              </span>
              <p className="snippet">{renderSnippet(h.snippet)}</p>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
