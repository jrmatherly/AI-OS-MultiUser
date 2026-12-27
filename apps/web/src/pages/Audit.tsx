import { useCallback, useEffect, useMemo, useState } from "react";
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
  "personal.folder-on": "Turned on their Automation folder",
  "personal.folder-off": "Turned off their Automation folder",
  import: "Imported notes",
  export: "Exported notes",
  "admin.password-reset": "Reset a password",
  "connector.consented": "Approved an app",
  "connector.connected": "Connected an app",
  "connector.disconnected": "Disconnected an app",
  "desktop.approved": "Signed in the desktop app",
  "directory.added": "Added by the directory",
  "directory.linked": "Linked to the directory",
  "directory.removed": "Removed by the directory",
  "directory.refused": "The directory was refused",
  "directory.released": "Released an address",
  "passkey.added": "Added a passkey",
  "passkey.removed": "Removed a passkey",
  "provider.added": "Added an identity provider",
  "provider.changed": "Changed an identity provider",
  "provider.removed": "Removed an identity provider",
  "escrow.custodian-enrolled": "Made a custodian key",
  "escrow.custodian-removed": "Stopped being a custodian",
  "escrow.joined": "Joined recovery through custodians",
  "escrow.refused": "Refused recovery through custodians",
  "escrow.requested": "Asked the custodians for a recovery",
  "escrow.released": "Released a share for a recovery",
  "escrow.completed": "Completed a recovery",
  "escrow.cancelled": "Cancelled a recovery",
  "escrow.ended": "Ended recovery through custodians",
  "vault.created": "Made a vault",
  "vault.deleted": "Deleted their vault",
  "assistant.turn": "Assistant turn",
  "assistant.approval": "Assistant change approval",
  "assistant.notice": "Assistant notice agreed",
  "skill.submitted": "Skill version sent",
  "skill.approved": "Skill approved",
  "skill.refused": "Skill version turned down",
  "skill.withdrawn": "Skill stopped",
  "skill.run": "Skill started",
  "assistant.network": "Assistant network record",
  "budget.limit": "Spending limit set",
  "budget.default": "Default spending limit set",
  "budget.reached": "Spending limit reached",
  "budget.price": "Model price set",
  "schedule.created": "Schedule created",
  "schedule.changed": "Schedule changed",
  "schedule.deleted": "Schedule deleted",
  "schedule.run": "Scheduled run ended",
  "schedule.settings": "Schedule settings changed",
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
  ["client", "app"],
  ["by", "by"],
  ["connections", "apps"],
  ["reason", "why"],
  ["passkeys", "passkeys"],
  ["fields", "changed"],
  ["fingerprints", "certificates"],
  ["accounts", "people"],
  ["custodians", "custodians"],
  ["requestId", "request"],
  ["name", "skill"],
  ["version", "version"],
];

/** Names by id, built once per load of the directory rather than per line. */
export type Names = {
  people: Map<string, string>;
  teams: Map<string, string>;
};

export const namesOf = (d: Directory): Names => ({
  people: new Map([...d.members, ...d.removed].map((p) => [p.id, p.name])),
  teams: new Map(d.teams.map((t) => [t.id, t.name])),
});

/** One line of plain text. Nothing about anyone's personal notes, not even a count. */
export function auditLine(r: AuditRow, names: Names): string {
  const who = (id: string) => names.people.get(id) ?? "unknown user";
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
  if (
    !r.type.startsWith("personal.") &&
    !r.type.startsWith("vault.") &&
    r.data.scope !== "personal"
  ) {
    for (const [key, label] of FIELDS) {
      const v = r.data[key];
      if (typeof v !== "string" && typeof v !== "number") continue;
      // A directory row has no actor, so `by` names it. A disconnect's `by`
      // is its cause, which its line has never shown.
      if (key === "by" && !r.type.startsWith("directory.")) continue;
      // The notice's version is a hash, not a number anyone reads.
      if (key === "version" && !r.type.startsWith("skill.")) continue;
      const shown =
        key === "teamId" ? (names.teams.get(String(v)) ?? "unknown team") : v;
      // A disconnect's count is of connections, and escrow's of shares, not files.
      const named =
        key !== "count"
          ? label
          : r.type === "connector.disconnected"
            ? "connections"
            : r.type.startsWith("escrow.")
              ? "shares"
              : label;
      parts.push(`${named} ${shown}`);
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
  // The first row a "Show more" added, which takes focus from its button.
  const [firstNew, setFirstNew] = useState<number | null>(null);
  const names = useMemo(
    () => (directory === null ? null : namesOf(directory)),
    [directory],
  );

  const load = useCallback(async (after: number) => {
    setBusy(true);
    try {
      const { rows: page } = await auditPage(after);
      const last = page.at(-1);
      // A full page may be the last one; asking for one more row tells.
      const next =
        page.length === AUDIT_PAGE && last !== undefined
          ? (await auditPage(last.seq, 1)).rows.length > 0
          : false;
      // From the start replaces, so a repeated first load cannot double the list.
      setRows((seen) => (after === 0 ? page : [...seen, ...page]));
      setMore(next);
      if (after !== 0) setFirstNew(page[0]?.seq ?? null);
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
      {names !== null && (
        <ul className="activity" aria-label="Audit entries">
          {rows.map((r) => {
            const focus = r.seq === firstNew;
            return (
              <li
                key={r.seq}
                tabIndex={focus ? -1 : undefined}
                ref={focus ? focusOnMount : undefined}
              >
                {auditLine(r, names)}
              </li>
            );
          })}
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
