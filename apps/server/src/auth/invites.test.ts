import { createServer, type Socket } from "node:net";
import { inviteRef } from "@aios/core";
import { expect, it, vi } from "vitest";
import {
  countUsersWithEmail,
  expireInvitation,
  findUser,
  forEachServerEngine,
  type Kit,
  orgRoleOf,
  signIn,
  storedAuditRows,
} from "../testing/kit.js";
import {
  acceptInviteWithPassword,
  createInvite,
  InviteError,
  readInvite,
} from "./invites.js";
import { createMailer } from "./mail.js";

const PASSWORD = "invitee-secret-1";

/** A request `cookie` header from the `set-cookie` headers a call returned. */
const cookieOf = (setCookies: Headers) =>
  new Headers({
    cookie: setCookies
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; "),
  });

const accept = (kit: Kit, id: string, password = PASSWORD) =>
  acceptInviteWithPassword(kit.deps, { id, name: "Invitee", password });

forEachServerEngine("invitations without SMTP", (get) => {
  it("without SMTP an invitation returns a link and is not mailed", async () => {
    const kit = get();
    const r = await createInvite(kit.deps, kit.users.admin, {
      email: "no-smtp@example.com",
      role: "member",
    });
    expect(r.link).toBe(`${kit.deps.config.publicUrl}/invite/${r.id}`);
    expect(r.mailed).toBe(false);
  });

  it("accepting creates the user with the invited role", async () => {
    const kit = get();
    const email = "editor-invitee@example.com";
    const { id } = await createInvite(kit.deps, kit.users.owner, {
      email,
      role: "editor",
    });
    const headers = await accept(kit, id);
    expect(await orgRoleOf(kit, email)).toBe("editor");
    const session = await kit.auth.api.getSession({
      headers: cookieOf(headers),
    });
    expect(session?.user.email).toBe(email);
  });

  it("an accepted link cannot be used again", async () => {
    const kit = get();
    const email = "twice@example.com";
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "member",
    });
    await accept(kit, id);
    expect(await readInvite(kit.deps, id)).toBeNull();
    await expect(accept(kit, id, "another-secret-1")).rejects.toMatchObject({
      code: "INVALID",
    });
    expect(await countUsersWithEmail(kit, email)).toBe(1);
  });

  it("an expired link reads as null and creates no account", async () => {
    const kit = get();
    const email = "expired@example.com";
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "member",
    });
    await expireInvitation(kit, id);
    expect(await readInvite(kit.deps, id)).toBeNull();
    await expect(accept(kit, id)).rejects.toMatchObject({ code: "INVALID" });
    expect(await countUsersWithEmail(kit, email)).toBe(0);
  });

  it("a member cannot invite", async () => {
    const kit = get();
    await expect(
      createInvite(kit.deps, kit.users.bob, {
        email: "from-bob@example.com",
        role: "member",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("an invitation into team t1 adds the user to t1", async () => {
    const kit = get();
    const email = "team-invitee@example.com";
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "member",
      teamId: kit.teams.t1,
    });
    await accept(kit, id);
    const user = await findUser(kit, email);
    const rows = await (await kit.auth.$context).adapter.findMany<{
      teamId: string;
    }>({
      model: "teamMember",
      where: [{ field: "userId", value: user?.id ?? "" }],
    });
    expect(rows.map((r) => r.teamId)).toEqual([kit.teams.t1]);
  });

  it("without SMTP a password reset request is refused", async () => {
    const kit = get();
    await expect(
      kit.auth.api.requestPasswordReset({
        body: { email: kit.users.carol.email },
      }),
    ).rejects.toMatchObject({ body: { code: "RESET_PASSWORD_DISABLED" } });
  });

  it("invite.created and invite.accepted are audited", async () => {
    const kit = get();
    const plain = "audit-plain@example.com";
    const team = "audit-team@example.com";
    const a = await createInvite(kit.deps, kit.users.admin, {
      email: plain,
      role: "member",
    });
    const b = await createInvite(kit.deps, kit.users.admin, {
      email: team,
      role: "editor",
      teamId: kit.teams.t2,
    });
    await accept(kit, a.id);
    await accept(kit, b.id);
    const refs = [inviteRef(a.id), inviteRef(b.id)];
    const created = (await storedAuditRows(kit, "invite.created")).filter((r) =>
      refs.includes(r.subjectId ?? ""),
    );
    const accepted = (await storedAuditRows(kit, "invite.accepted")).filter(
      (r) => refs.includes(r.subjectId ?? ""),
    );
    expect(created.map((r) => [r.actorId, r.subjectId, r.data])).toEqual([
      [kit.users.admin.id, refs[0], { role: "member" }],
      [kit.users.admin.id, refs[1], { teamId: kit.teams.t2, role: "editor" }],
    ]);
    const ids = [
      (await findUser(kit, plain))?.id,
      (await findUser(kit, team))?.id,
    ];
    expect(accepted.map((r) => [r.actorId, r.subjectId, r.data])).toEqual([
      [ids[0], refs[0], { role: "member" }],
      [ids[1], refs[1], { teamId: kit.teams.t2, role: "editor" }],
    ]);
    const text = JSON.stringify([...created, ...accepted]);
    expect(text).not.toContain(plain);
    expect(text).not.toContain(team);
  });

  it("an invitation's created and accepted rows share a subject that is not its id, and another invitation's differs", async () => {
    const kit = get();
    const a = await createInvite(kit.deps, kit.users.admin, {
      email: "ref-a@example.com",
      role: "member",
      teamId: kit.teams.t1,
    });
    const b = await createInvite(kit.deps, kit.users.admin, {
      email: "ref-b@example.com",
      role: "member",
    });
    await accept(kit, a.id);
    await accept(kit, b.id);
    const created = await storedAuditRows(kit, "invite.created");
    const accepted = await storedAuditRows(kit, "invite.accepted");
    const subjectOf = async (email: string) => {
      const userId = (await findUser(kit, email))?.id;
      const rows = accepted.filter((r) => r.actorId === userId);
      expect(rows).toHaveLength(1);
      return rows[0]?.subjectId;
    };
    const refA = await subjectOf("ref-a@example.com");
    const refB = await subjectOf("ref-b@example.com");
    expect(refA).toMatch(/^[0-9a-f]{16}$/);
    expect(refB).toMatch(/^[0-9a-f]{16}$/);
    expect(refA).not.toBe(refB);
    expect(
      created.filter((r) => r.subjectId === refA).map((r) => r.data),
    ).toEqual([{ teamId: kit.teams.t1, role: "member" }]);
    expect(
      created.filter((r) => r.subjectId === refB).map((r) => r.data),
    ).toEqual([{ role: "member" }]);
    const text = JSON.stringify([...created, ...accepted]);
    expect(text).not.toContain(a.id);
    expect(text).not.toContain(b.id);
  });

  it("without SMTP the new account's email is not verified", async () => {
    const kit = get();
    const email = "unverified@example.com";
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "member",
    });
    await accept(kit, id);
    expect((await findUser(kit, email))?.emailVerified).toBe(false);
  });

  it("a short password or an empty name is refused and the link is still usable", async () => {
    const kit = get();
    const email = "weak@example.com";
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "member",
    });
    await expect(
      acceptInviteWithPassword(kit.deps, {
        id,
        name: "Weak",
        password: "short",
      }),
    ).rejects.toMatchObject({ code: "WEAK_PASSWORD", field: "password" });
    await expect(
      acceptInviteWithPassword(kit.deps, {
        id,
        name: "  ",
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT", field: "name" });
    expect(await countUsersWithEmail(kit, email)).toBe(0);
    expect(await readInvite(kit.deps, id)).not.toBeNull();
    await accept(kit, id);
    expect(await countUsersWithEmail(kit, email)).toBe(1);
  });

  it("a 129-character password is refused and the link is still usable", async () => {
    const kit = get();
    const email = "long@example.com";
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "member",
    });
    const error = await accept(kit, id, "x".repeat(129)).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: "WEAK_PASSWORD", field: "password" });
    expect(String(error)).not.toContain("x".repeat(129));
    expect(await countUsersWithEmail(kit, email)).toBe(0);
    expect(await readInvite(kit.deps, id)).not.toBeNull();
    await accept(kit, id);
    expect(await countUsersWithEmail(kit, email)).toBe(1);
  });

  it("with password sign-in off, accepting is refused and creates no account", async () => {
    const kit = get();
    const email = "no-password-login@example.com";
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "member",
    });
    const deps = {
      ...kit.deps,
      config: { ...kit.deps.config, passwordLogin: false },
    };
    await expect(
      acceptInviteWithPassword(deps, {
        id,
        name: "Invitee",
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await countUsersWithEmail(kit, email)).toBe(0);
    expect(await readInvite(kit.deps, id)).not.toBeNull();
  });

  it("an invitation for an existing account's email is refused and leaves that account alone", async () => {
    const kit = get();
    const { mallory } = kit.users;
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email: mallory.email,
      role: "member",
    });
    await expect(accept(kit, id)).rejects.toMatchObject({ code: "INVALID" });
    expect(await countUsersWithEmail(kit, mallory.email)).toBe(1);
    expect(await orgRoleOf(kit, mallory.email)).toBeNull();
    await signIn(kit, mallory.email, mallory.password);
  });

  it("a failure after the account is created removes that account and keeps the link", async () => {
    const kit = get();
    const email = "gone-team@example.com";
    const team = await kit.auth.api.createTeam({
      body: { name: "doomed", organizationId: kit.organizationId },
      headers: kit.users.admin.headers,
    });
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "member",
      teamId: team.id,
    });
    // Straight through the adapter: removeTeam would also strip it from the invitation.
    await (await kit.auth.$context).adapter.delete({
      model: "team",
      where: [{ field: "id", value: team.id }],
    });
    // acceptInvitation fails on the missing team, after createUser.
    await expect(accept(kit, id)).rejects.toMatchObject({
      body: { code: "TEAM_NOT_FOUND" },
    });
    expect(await countUsersWithEmail(kit, email)).toBe(0);
    expect(await readInvite(kit.deps, id)).not.toBeNull();
  });

  it("a failure after acceptance removes the account and its membership and keeps the link", async () => {
    const kit = get();
    const email = "audit-down@example.com";
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "member",
      teamId: kit.teams.t1,
    });
    const deps = {
      ...kit.deps,
      audit: async () => {
        throw new Error("audit: down");
      },
    };
    await expect(
      acceptInviteWithPassword(deps, {
        id,
        name: "Invitee",
        password: PASSWORD,
      }),
    ).rejects.toThrow("audit: down");
    expect(await countUsersWithEmail(kit, email)).toBe(0);
    expect(await readInvite(kit.deps, id)).not.toBeNull();
    await accept(kit, id);
    expect(await orgRoleOf(kit, email)).toBe("member");
  });
  it("three simultaneous accepts of one link give one success and two INVALID", async () => {
    const kit = get();
    const email = "race@example.com";
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "editor",
    });
    const results = await Promise.allSettled([
      accept(kit, id),
      accept(kit, id),
      accept(kit, id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const reasons = results.flatMap((r) =>
      r.status === "rejected" ? [r.reason] : [],
    );
    expect(reasons).toHaveLength(2);
    for (const reason of reasons) {
      expect(reason).toBeInstanceOf(InviteError);
      expect(reason).toMatchObject({ code: "INVALID" });
    }
    expect(await countUsersWithEmail(kit, email)).toBe(1);
    expect(await orgRoleOf(kit, email)).toBe("editor");
  });

  it("a failed cleanup step does not hide the original error or skip the next step", async () => {
    const kit = get();
    const email = "cleanup-fails@example.com";
    const { id } = await createInvite(kit.deps, kit.users.admin, {
      email,
      role: "member",
    });
    const { internalAdapter } = await kit.auth.$context;
    const spy = vi
      .spyOn(internalAdapter, "deleteUser")
      .mockRejectedValueOnce(new TypeError("delete: down"));
    const deps = {
      ...kit.deps,
      audit: async () => {
        throw new Error("audit: down");
      },
    };
    try {
      await expect(
        acceptInviteWithPassword(deps, {
          id,
          name: "Invitee",
          password: PASSWORD,
        }),
      ).rejects.toThrow("audit: down");
    } finally {
      spy.mockRestore();
    }
    expect(kit.log.lines).toContain(
      "warning: invitation cleanup failed: TypeError",
    );
    expect(kit.log.text()).not.toContain("delete: down");
    // The status revert still ran after the delete failed.
    expect(await readInvite(kit.deps, id)).not.toBeNull();
  });
});

forEachServerEngine(
  "invitations with SMTP",
  (get) => {
    it("with SMTP the invitation is mailed", async () => {
      const kit = get();
      const before = kit.mail.sent.length;
      const r = await createInvite(kit.deps, kit.users.admin, {
        email: "mailed@example.com",
        role: "member",
      });
      const sent = kit.mail.sent.slice(before);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.text).toContain(r.link);
      expect(r.mailed).toBe(true);
    });

    it("when SMTP fails the invitation still exists and the failure is reported", async () => {
      const kit = get();
      kit.mail.failNext();
      const r = await createInvite(kit.deps, kit.users.admin, {
        email: "mail-failed@example.com",
        role: "member",
      });
      expect(r.mailed).toBe(false);
      expect(r.mailError).toMatch(/could not be sent/);
      expect(await readInvite(kit.deps, r.id)).not.toBeNull();
    });

    it("a mailed invitation gives a verified email and a failed mail does not", async () => {
      const kit = get();
      const mailed = await createInvite(kit.deps, kit.users.admin, {
        email: "verified@example.com",
        role: "member",
      });
      kit.mail.failNext();
      const failed = await createInvite(kit.deps, kit.users.admin, {
        email: "not-verified@example.com",
        role: "member",
      });
      await accept(kit, mailed.id);
      await accept(kit, failed.id);
      expect((await findUser(kit, "verified@example.com"))?.emailVerified).toBe(
        true,
      );
      expect(
        (await findUser(kit, "not-verified@example.com"))?.emailVerified,
      ).toBe(false);
    });

    it("with SMTP a password reset mail is sent and the new password signs in", async () => {
      const kit = get();
      const email = "resetter@example.com";
      await kit.auth.api.createUser({
        body: { email, password: "old-secret-123", name: "resetter" },
      });
      const before = kit.mail.sent.length;
      await kit.auth.api.requestPasswordReset({ body: { email } });
      const sent = kit.mail.sent.slice(before);
      expect(sent.map((m) => m.to)).toEqual([email]);
      const token = sent[0]?.text.match(/reset-password\/([^?\s]+)/)?.[1];
      expect(token).toBeDefined();
      await kit.auth.api.resetPassword({
        body: { newPassword: "new-secret-123", token },
      });
      await signIn(kit, email, "new-secret-123");
    });

    it("a completed password reset drops that user's key", async () => {
      const kit = get();
      const email = "reset-drop@example.com";
      const { user } = await kit.auth.api.createUser({
        body: { email, password: "old-secret-123", name: "reset-drop" },
      });
      const before = kit.mail.sent.length;
      await kit.auth.api.requestPasswordReset({ body: { email } });
      const token = kit.mail.sent
        .slice(before)[0]
        ?.text.match(/reset-password\/([^?\s]+)/)?.[1];
      await kit.auth.api.resetPassword({
        body: { newPassword: "new-secret-123", token },
      });
      expect(kit.keyBus.droppedUsers).toContain(user.id);
    });
  },
  { withMail: true },
);

it("createMailer's errors do not carry the SMTP password", async () => {
  const mailer = createMailer({
    url: "smtp://user:smtp-password-xyz@127.0.0.1:1",
    from: "aios@example.com",
  });
  const error = await mailer
    .send({ to: "x@example.com", subject: "s", text: "t" })
    .then(
      () => undefined,
      (e: unknown) => e,
    );
  expect(error).toBeInstanceOf(Error);
  expect(
    JSON.stringify(error, Object.getOwnPropertyNames(error)),
  ).not.toContain("smtp-password-xyz");
});

it("createMailer gives up on a host that accepts and never speaks", async () => {
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  const mailer = createMailer(
    { url: `smtp://127.0.0.1:${port}`, from: "aios@example.com" },
    200,
  );
  const started = Date.now();
  try {
    await expect(
      mailer.send({ to: "x@example.com", subject: "s", text: "t" }),
    ).rejects.toBeInstanceOf(Error);
    expect(Date.now() - started).toBeLessThan(200 + 1_500);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
