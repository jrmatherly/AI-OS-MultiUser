import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../api/client";
import { Alerts, type Directory, useDirectory } from "./Members";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";
import { AUDIT_PAGE, type AuditRow, auditPage } from "./Teams";

type Verdict = { ok: true; count: number } | { ok: false; brokenAt: number };

const LABELS: Record<string, string> = {
  "sign-in": "Signed in",
  "bootstrap.completed": "Set up the server",
  "invite.created": "Created an invitation",
  "invite.accepted": "Accepted an invitation",
  "member.removed": "Removed a member",
  "member.role-changed": "Changed a member's role",
  "team.member-added": "Added a team member",
  "team.member-removed": "Removed a team member",
  "personal.setup": "Set up their personal space",
  "personal.unlocked": "Unlocked their personal space",
  "personal.passphrase-changed": "Changed their passphrase",
  "personal.rotated": "Replaced their personal key",
  "personal.recovery-used": "Used a recovery code",
  "personal.recovery-replaced": "Made new recovery codes",
  "personal.purged": "Deleted a removed member's personal notes",
  import: "Imported notes",
  export: "Exported notes",
  "admin.password-reset": "Reset a password",
};

/** The only data fields shown, by name, so a key, wrap, proof or slot index never is. */
const FIELDS: [string, string][] = [
  ["role", "role"],
  ["oldRole", "from"],
  ["newRole", "to"],
  ["teamId", "team"],
  ["method", "method"],
  ["providerId", "provider"],
  ["scope", "space"],
  ["created", "created"],
  ["revised", "revised"],
  ["rejected", "rejected"],
  ["count", "files"],
];

/** One line of plain text. Nothing about anyone's personal notes, not even a count. */
export function auditLine(r: AuditRow, d: Directory): string {
  const people = new Map(
    [...d.members, ...d.removed].map((p) => [p.id, p.name]),
  );
  const who = (id: string) => people.get(id) ?? "unknown user";
  const parts = [
    `#${r.seq}`,
    new Date(r.at).toLocaleString(),
    LABELS[r.type] ?? r.type,
  ];
  if (r.actorId !== null) parts.push(`by ${who(r.actorId)}`);
  // An invitation's id is the bearer part of its link.
  if (
    r.subjectId !== null &&
    r.subjectId !== r.actorId &&
    !r.type.startsWith("invite.")
  ) {
    parts.push(who(r.subjectId));
  }
  if (!r.type.startsWith("personal.") && r.data.scope !== "personal") {
    for (const [key, label] of FIELDS) {
      const v = r.data[key];
      if (typeof v !== "string" && typeof v !== "number") continue;
      const shown =
        key === "teamId"
          ? (d.teams.find((t) => t.id === v)?.name ?? "unknown team")
          : v;
      parts.push(`${label} ${shown}`);
    }
  }
  return parts.join(" · ");
}

/** The audit log, oldest first, and whether its hash chain holds. */
export function Audit() {
  const { directory, missing, error: loadError } = useDirectory();
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (after: number) => {
    setBusy(true);
    try {
      const { rows: page } = await auditPage(after);
      // From the start replaces, so a repeated first load cannot double the list.
      setRows((seen) => (after === 0 ? page : [...seen, ...page]));
      setMore(page.length === AUDIT_PAGE);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (missing) return;
    api<Verdict>("/api/audit/verify").then(setVerdict, (e: unknown) =>
      setError(errorMessage(e)),
    );
    void load(0);
  }, [missing, load]);

  if (missing) return <NotFound />;
  const last = rows.at(-1);
  return (
    <main className="wide">
      <h1 tabIndex={-1} ref={focusOnMount}>
        Audit log
      </h1>
      {verdict?.ok === true && (
        <p role="status">Log verified: {verdict.count} entries checked.</p>
      )}
      {verdict?.ok === false && (
        <p role="alert" className="error">
          Log broken at entry {verdict.brokenAt}.
        </p>
      )}
      <Alerts errors={[loadError, error]} />
      {directory !== null && (
        <ul className="activity" aria-label="Audit entries">
          {rows.map((r) => (
            <li key={r.seq}>{auditLine(r, directory)}</li>
          ))}
        </ul>
      )}
      {more && last !== undefined && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => load(last.seq)}
        >
          Show more
        </button>
      )}
    </main>
  );
}
