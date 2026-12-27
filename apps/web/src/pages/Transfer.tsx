import { type FormEvent, useContext, useState } from "react";
import { Link } from "react-router";
import { ApiError, api, errorMessage, send } from "../api/client";
import { privacySentence } from "../copy";
import { useEscrow } from "../escrow";
import { canWrite, scopeName, scopePath, useScope } from "../notes";
import { b64, openWithPassphrase, Relock } from "../personal";
import { Alerts } from "./Members";
import { NotFound } from "./NotFound";
import { KeyForm, PassphraseField } from "./PersonalUnlock";
import { useMe } from "./Shell";

type Reason =
  | "traversal"
  | "absolute"
  | "symlink"
  | "too-deep"
  | "too-large"
  | "not-markdown"
  | "not-utf8"
  | "duplicate"
  | "invalid-path"
  | "invalid-text"
  | "automation";

type ImportResult = {
  created: number;
  revised: number;
  rejected: { path: string; reason: Reason }[];
};

const REASONS: Record<Reason, string> = {
  traversal: "its path leaves the archive through ..",
  absolute: "its path is absolute",
  symlink: "it is a symbolic link",
  "too-deep": "it is more than 16 folders deep",
  "too-large": "it is larger than 1 MiB",
  "not-markdown": "it is not a Markdown file ending in .md",
  "not-utf8": "its text is not UTF-8",
  duplicate: "another file in the archive has the same path",
  "invalid-path": "its path holds a name this server does not allow",
  "invalid-text": "its title is too long or its text holds a NUL character",
  automation: "Your Automation folder has a note at this path",
};

// The server's other import refusals already say what happened in words.
function importError(e: unknown): string {
  if (!(e instanceof ApiError)) return errorMessage(e);
  const reason =
    e.status === 404
      ? "This space does not exist, or you are not in it."
      : e.status === 403
        ? "You may read this space but not import into it."
        : e.message;
  const committed = (e.body as { committed?: unknown } | null)?.committed;
  return typeof committed === "number" && committed > 0
    ? `${reason} ${committed} ${committed === 1 ? "file was" : "files were"} saved before the import stopped. Importing again adds a new revision to each of them.`
    : reason;
}

/** Import a zip of Markdown into the route's space, and export the space as one. */
export function Transfer() {
  const me = useMe();
  const scope = useScope();
  const relock = useContext(Relock);
  // Read on every scope, shown on the personal one.
  const escrow = useEscrow();
  const [result, setResult] = useState<ImportResult | null>(null);
  const [importing, setImporting] = useState(false);
  const [importFailed, setImportFailed] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState<string | null>(null);

  const name = scopeName(scope, me);

  async function onImport(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    for (const [k, v] of Object.entries(scope)) form.set(k, v);
    setImporting(true);
    setImportFailed(null);
    setResult(null);
    try {
      setResult(
        await api<ImportResult>("/api/import", { method: "POST", body: form }),
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) relock();
      else setImportFailed(importError(err));
    } finally {
      setImporting(false);
    }
  }

  /** `dek` is a personal export's key, which the server asks for on every export. */
  async function download(dek?: string) {
    const r = await send("/api/export", {
      method: "POST",
      body: JSON.stringify({ ...scope, dek }),
    });
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = "export.zip";
    a.click();
    // After the click's task, which is when the download reads the URL.
    setTimeout(() => URL.revokeObjectURL(url));
  }

  async function onExport() {
    setExporting(true);
    setExportFailed(null);
    try {
      await download();
    } catch (err) {
      setExportFailed(errorMessage(err));
    } finally {
      setExporting(false);
    }
  }

  if (name === undefined) return <NotFound />;
  const accepted = result === null ? 0 : result.created + result.revised;
  return (
    <main className="wide">
      <p className="crumb">
        <Link to={scopePath(scope)}>{name}</Link>
      </p>
      <h1>Import and export</h1>

      <section aria-labelledby="import-heading">
        <h2 id="import-heading">Import</h2>
        {canWrite(me, scope) ? (
          <form onSubmit={onImport}>
            <label>
              Zip file
              <input
                name="file"
                type="file"
                accept=".zip,application/zip"
                aria-describedby="import-rule"
                required
              />
            </label>
            <p id="import-rule" className="hint">
              Markdown files (.md), at most 50 MiB unpacked and 5,000 files. A
              file at a path that already has a note adds a revision to it.
            </p>
            <p>
              <button type="submit" disabled={importing}>
                Import
              </button>
            </p>
          </form>
        ) : (
          <p>You may read this space but not import into it.</p>
        )}
        {importing && (
          <p role="status">
            Importing. A large archive can take several seconds.
          </p>
        )}
        {importFailed !== null && (
          <p role="alert" className="error">
            {importFailed}
          </p>
        )}
        {result !== null && (
          <section aria-labelledby="result-heading" className="panel">
            <h3 id="result-heading">Import result</h3>
            <p>
              {accepted} accepted ({result.created} new, {result.revised}{" "}
              revised), {result.rejected.length} rejected.
            </p>
            {result.rejected.length > 0 && (
              <ul aria-label="Rejected files">
                {result.rejected.map((r, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a duplicate's path repeats, and the list never reorders.
                  <li key={i}>
                    <code>{r.path}</code>:{" "}
                    {Object.hasOwn(REASONS, r.reason)
                      ? REASONS[r.reason]
                      : r.reason}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </section>

      <section aria-labelledby="export-heading">
        <h2 id="export-heading">Export</h2>
        <p>A zip of every note in {name}, one Markdown file per note.</p>
        <p className="hint">
          An export may hold file names that do not extract cleanly on Windows
          or macOS, such as names that differ only in letter case or hold
          characters those systems refuse.
        </p>
        {scope.scope === "personal" ? (
          <>
            <Alerts errors={[escrow.error]} />
            {escrow.view !== null && <p>{privacySentence(escrow.view)}</p>}
            <p>
              The zip holds your notes unencrypted. Each export asks for your
              passphrase.
            </p>
            <KeyForm
              submit="Export"
              wait="Opening your key and preparing the zip."
              onSubmit={async (form) => {
                const dek = await openWithPassphrase(
                  String(form.get("passphrase")),
                );
                try {
                  await download(b64(dek));
                } finally {
                  dek.fill(0);
                }
              }}
            >
              <PassphraseField />
            </KeyForm>
          </>
        ) : (
          <p>
            <button type="button" onClick={onExport} disabled={exporting}>
              Export
            </button>
          </p>
        )}
        {exporting && <p role="status">Preparing the zip.</p>}
        {exportFailed !== null && (
          <p role="alert" className="error">
            {exportFailed}
          </p>
        )}
      </section>
    </main>
  );
}
