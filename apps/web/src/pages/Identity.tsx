import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import { ApiError, api, errorMessage, send } from "../api/client";
import { Alerts, Secret, useScreens } from "./Members";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";
import { useMe } from "./Shell";

/** The server's `ProviderView`. SAML entries carry the four optional fields; `invalid` ones carry none. */
export type Provider = {
  id: string;
  label: string;
  kind: "oidc" | "saml";
  source: "deployment" | "stored";
  domains: string[];
  join: "auto" | "invite";
  defaultRole: "member" | "editor";
  invalid?: true;
  entityId?: string;
  ssoUrl?: string;
  certificateExpires?: string[];
  ours?: { entityId: string; acsUrl: string; metadataUrl: string };
  /** A stored SAML provider's own values. */
  certificates?: string[];
  emailAttribute?: string;
  nameAttribute?: string;
};

/** `/api/admin/providers` and the password switch of `/api/sign-in-options`. */
type Settings = {
  providers: Provider[];
  scim: { on: boolean; address: string; providerId?: string };
  passkeys: boolean;
  password: boolean;
};

type Screen =
  | { kind: "list"; notice?: string }
  | { kind: "edit"; provider?: Provider }
  | { kind: "saved"; provider: Provider }
  | { kind: "remove"; provider: Provider };

const TRUST =
  "Whoever controls this provider can sign in as anyone with an address in these domains.";

/** What to tell the owner for each field the server names in a refusal. */
const FIELD_ERRORS: Record<string, string> = {
  certificate:
    "That is not a certificate. Paste the PEM text, from BEGIN CERTIFICATE to END CERTIFICATE.",
  trusted: `Tick the box that says: ${TRUST}`,
  id: "The ID may hold only letters, digits, - and _.",
  domains: "Give at least one domain.",
  entityId: "Give the provider's entity ID.",
  ssoUrl: "The sign-in URL must be an https address.",
  emailAttribute: "Give the attribute that carries the email address.",
  nameAttribute: "Give the attribute that carries the name.",
};

/** The page's sentence for a refused save or removal, else the server's. */
export function refusal(e: unknown): unknown {
  if (!(e instanceof ApiError)) return e;
  const { field, count } =
    (e.body as { error?: { field?: string; count?: number } } | null)?.error ??
    {};
  const message =
    e.code === "ONLY_WAY_IN"
      ? `${count === 1 ? "1 owner or administrator signs" : `${count} owners or administrators sign`} in only through this provider and would be locked out. Another owner must first change each of them to member: see "Removing a provider" in deploy/IDENTITY.md.`
      : e.code === "IN_USE"
        ? "People sign in through this provider, so its entity ID and sign-in URL cannot change."
        : e.code === "ID_TAKEN"
          ? "That ID is taken. Choose another."
          : field !== undefined && Object.hasOwn(FIELD_ERRORS, field)
            ? FIELD_ERRORS[field]
            : field !== undefined
              ? `${e.message}: check ${field}.`
              : undefined;
  return message === undefined
    ? e
    : new ApiError(e.status, e.code, message, e.body);
}

const providerPath = (p: Provider) =>
  `/api/admin/providers/${encodeURIComponent(p.id)}`;

const onOff = (on: boolean) => (on ? "On" : "Off");

/** The form's fields as one `AUTH_SAML_PROVIDERS` entry. */
function entryOf(form: FormData) {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const certificate = text("certificate");
  const pems =
    certificate.match(
      /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
    ) ?? [];
  return {
    id: text("id"),
    label: text("label") || undefined,
    domains: text("domains")
      .split(/[\s,]+/)
      .filter(Boolean),
    join: text("join"),
    defaultRole: text("defaultRole"),
    trusted: form.get("trusted") === "on",
    entityId: text("entityId"),
    ssoUrl: text("ssoUrl"),
    // Two during a rotation.
    certificate: pems.length > 1 ? pems : certificate,
    emailAttribute: text("emailAttribute"),
    nameAttribute: text("nameAttribute"),
  };
}

/** The server's identity settings for an owner: sign-in methods, SCIM, and the SAML providers they may store. */
export function Identity() {
  const owner = useMe().orgRole === "owner";
  const [settings, setSettings] = useState<Settings | null>(null);
  const [refused, setRefused] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { screen, shown, error, busy, go, act } = useScreens<Screen>({
    kind: "list",
  });
  const reload = useCallback(async () => {
    try {
      const admin = await api<Omit<Settings, "password">>(
        "/api/admin/providers",
      );
      const { password } = await api<{ password: boolean }>(
        "/api/sign-in-options",
      );
      setSettings({ ...admin, password });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setRefused(true);
      else setLoadError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    if (owner) void reload();
  }, [owner, reload]);

  if (!owner || refused) return <NotFound />;
  const alerts = <Alerts errors={[loadError, error]} />;
  const heading = (text: string) => (
    <h1 tabIndex={-1} ref={focusOnMount}>
      {text}
    </h1>
  );
  const cancel = (
    <button
      type="button"
      className="secondary"
      onClick={() => go({ kind: "list" })}
    >
      Cancel
    </button>
  );

  async function save(e: FormEvent<HTMLFormElement>, before?: Provider) {
    e.preventDefault();
    const entry = entryOf(new FormData(e.currentTarget));
    await act(async () => {
      try {
        const provider = await api<Provider>(
          before === undefined ? "/api/admin/providers" : providerPath(before),
          {
            method: before === undefined ? "POST" : "PUT",
            body: JSON.stringify(entry),
          },
        );
        return { kind: "saved", provider };
      } catch (err) {
        throw refusal(err);
      }
    }, reload);
  }

  let page: ReactNode;
  switch (screen.kind) {
    case "edit": {
      const p = screen.provider;
      page = (
        <>
          {heading(
            p === undefined ? "Add a SAML provider" : `Change ${p.label}`,
          )}
          {alerts}
          <form onSubmit={(e) => save(e, p)}>
            <label>
              ID
              <input
                name="id"
                defaultValue={p?.id}
                readOnly={p !== undefined}
                pattern="[A-Za-z0-9_\-]+"
                autoComplete="off"
                spellCheck={false}
                aria-describedby="id-rule"
                required
              />
            </label>
            <p id="id-rule" className="hint">
              Letters, digits, - and _. It is part of the addresses you give the
              provider, so it cannot change later.
            </p>
            <label>
              Name on the sign-in button
              <input name="label" defaultValue={p?.label} autoComplete="off" />
            </label>
            <label>
              Domains
              <input
                name="domains"
                defaultValue={p?.domains.join(", ")}
                placeholder="example.com"
                autoComplete="off"
                spellCheck={false}
                aria-describedby="domains-rule"
                required
              />
            </label>
            <p id="domains-rule" className="hint">
              Separate them with commas.
            </p>
            <label>
              Who may join
              <select name="join" defaultValue={p?.join ?? "invite"}>
                <option value="invite">Only people with an invitation</option>
                <option value="auto">Anyone in these domains</option>
              </select>
            </label>
            <label>
              Role for people who join
              <select
                name="defaultRole"
                defaultValue={p?.defaultRole ?? "member"}
              >
                <option value="member">Member</option>
                <option value="editor">Editor</option>
              </select>
            </label>
            <label>
              Provider's entity ID
              <input
                name="entityId"
                defaultValue={p?.entityId}
                placeholder="https://idp.example.com/saml"
                autoComplete="off"
                spellCheck={false}
                required
              />
            </label>
            <label>
              Provider's sign-in URL
              <input
                name="ssoUrl"
                type="url"
                defaultValue={p?.ssoUrl}
                placeholder="https://idp.example.com/saml/sso"
                autoComplete="off"
                spellCheck={false}
                required
              />
            </label>
            {p !== undefined && (
              <p className="hint">
                While people sign in through it, its entity ID and sign-in URL
                cannot change.
              </p>
            )}
            <label>
              Provider's certificate
              <textarea
                name="certificate"
                rows={6}
                defaultValue={p?.certificates?.join("\n")}
                spellCheck={false}
                aria-describedby="certificate-rule"
                required
              />
            </label>
            <p id="certificate-rule" className="hint">
              The PEM text, from BEGIN CERTIFICATE to END CERTIFICATE. List two
              while you replace one.
            </p>
            <label>
              Email attribute
              <input
                name="emailAttribute"
                defaultValue={p?.emailAttribute ?? "email"}
                placeholder="email"
                autoComplete="off"
                spellCheck={false}
                required
              />
            </label>
            <label>
              Name attribute
              <input
                name="nameAttribute"
                defaultValue={p?.nameAttribute ?? "displayName"}
                placeholder="displayName"
                autoComplete="off"
                spellCheck={false}
                required
              />
            </label>
            <label className="check">
              <input type="checkbox" name="trusted" required />
              {TRUST}
            </label>
            <p className="actions">
              <button type="submit" disabled={busy}>
                Save
              </button>
              {cancel}
            </p>
          </form>
        </>
      );
      break;
    }
    case "saved": {
      const { provider: p } = screen;
      page = (
        <>
          {heading(`Saved ${p.label}`)}
          <p>Give the provider these three values.</p>
          {p.ours !== undefined && (
            <>
              <Secret
                label="Our entity ID"
                value={p.ours.entityId}
                copy="Copy the entity ID"
              />
              <Secret
                label="Our ACS address"
                value={p.ours.acsUrl}
                copy="Copy the ACS address"
              />
              <Secret
                label="Our metadata address"
                value={p.ours.metadataUrl}
                copy="Copy the metadata address"
              />
            </>
          )}
          <p className="actions">
            <button type="button" onClick={() => go({ kind: "list" })}>
              Done
            </button>
          </p>
        </>
      );
      break;
    }
    case "remove": {
      const { provider: p } = screen;
      page = (
        <>
          {heading(`Remove ${p.label}?`)}
          <p>
            Everyone else who signed in through this provider is signed out,
            their connected apps are disconnected and their passkeys are
            removed. If you signed in through it, you stay signed in here and
            are signed out everywhere else. The server refuses while an owner or
            administrator has no other way to sign in.
          </p>
          {alerts}
          <p className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  try {
                    await send(providerPath(p), { method: "DELETE" });
                  } catch (e) {
                    // A removal that failed part way has closed the provider.
                    await reload();
                    throw refusal(e);
                  }
                  return { kind: "list", notice: `Removed ${p.label}.` };
                }, reload)
              }
            >
              Remove {p.label}
            </button>
            {cancel}
          </p>
        </>
      );
      break;
    }
    case "list":
      page = (
        <>
          {heading("Identity")}
          {screen.notice !== undefined && <p role="status">{screen.notice}</p>}
          {alerts}
          {settings !== null && <List settings={settings} go={go} />}
        </>
      );
  }
  return (
    <main className="wide" key={shown}>
      {page}
    </main>
  );
}

function List({
  settings: { providers, scim, passkeys, password },
  go,
}: {
  settings: Settings;
  go: (s: Screen) => void;
}) {
  const paired = providers.find((p) => p.id === scim.providerId);
  const now = Date.now();
  return (
    <>
      <section aria-labelledby="methods">
        <h2 id="methods">Sign-in methods</h2>
        <ul className="people" aria-label="Sign-in methods">
          <li>
            <span className="name">Passwords</span>
            <span className="meta">
              {onOff(password)}, set by the deployment
            </span>
          </li>
          <li>
            <span className="name">Passkeys</span>
            <span className="meta">
              {onOff(passkeys)}, set by the deployment
            </span>
          </li>
        </ul>
      </section>
      <section aria-labelledby="provisioning">
        <h2 id="provisioning">Provisioning</h2>
        <p>SCIM: {onOff(scim.on)}, set by the deployment.</p>
        {scim.on && (
          <>
            <p className="secret">
              Address
              <code>{scim.address}</code>
            </p>
            <p>
              Paired with {paired?.label ?? scim.providerId}. Only people the
              directory has sent sign in through it.
            </p>
          </>
        )}
      </section>
      <section aria-labelledby="providers">
        <h2 id="providers">Identity providers</h2>
        <ul className="people" aria-label="Identity providers">
          {providers.map((p) => (
            <li key={p.id}>
              <span className="name">{p.label}</span>
              <span className="meta">{providerLine(p, now)}</span>
              {p.source === "stored" && p.ours !== undefined && (
                <span className="meta">{oursLine(p.ours)}</span>
              )}
              {actionsOf(p).length > 0 && (
                <span className="actions">
                  {actionsOf(p).map((action) => (
                    <button
                      key={action}
                      type="button"
                      className="secondary"
                      aria-label={`${action} ${p.label}`}
                      onClick={() =>
                        go({
                          kind: action === "Change" ? "edit" : "remove",
                          provider: p,
                        })
                      }
                    >
                      {action}
                    </button>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ul>
        <p className="actions">
          <button type="button" onClick={() => go({ kind: "edit" })}>
            Add a SAML provider
          </button>
        </p>
      </section>
    </>
  );
}

/** One provider's line: protocol, domains, rule, source and certificate dates. */
export function providerLine(p: Provider, now: number): string {
  const domains = p.domains.join(", ");
  if (p.invalid) return `${domains}, not valid: it admits nobody. Remove it.`;
  return [
    p.kind === "saml" ? "SAML" : "OpenID Connect",
    domains,
    `${p.join === "auto" ? "anyone in these domains joins" : "by invitation"} as ${p.defaultRole}`,
    ...(p.source === "deployment" ? ["set by the deployment"] : []),
    ...(p.certificateExpires ?? []).map(
      (date) =>
        `certificate valid until ${new Date(date).toLocaleDateString()}${Date.parse(date) < now ? " (expired)" : ""}`,
    ),
  ].join(", ");
}

/** What the owner gives a stored provider, for when they need it again. */
export const oursLine = (ours: NonNullable<Provider["ours"]>) =>
  `Give the provider: our entity ID ${ours.entityId}, our ACS address ${ours.acsUrl}, our metadata address ${ours.metadataUrl}`;

/** A deployment's provider has no controls; a stored one the server reads as invalid can only go. */
export const actionsOf = (p: Provider): ("Change" | "Remove")[] =>
  p.source === "deployment"
    ? []
    : p.invalid
      ? ["Remove"]
      : ["Change", "Remove"];
