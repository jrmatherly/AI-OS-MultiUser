import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "./api/client";
import {
  count,
  custodianNames,
  ESCROW_INACTIVE,
  escrowParagraph,
  inactiveNotice,
  keepAdvice,
  loseBothSentence,
  noWayBack,
  PRIVACY_SENTENCE,
  privacySentence,
  UNSUPPORTED,
} from "./copy";
import {
  combineShares,
  custodianKey,
  EscrowUnsupportedError,
  openShare,
  storedContext,
} from "./crypto/escrow";
import { deriveKek, KDF_FLOOR } from "./crypto/kdf";
import { type Bytes, newCode, newDek, wrapDek } from "./crypto/keys";
import { type EscrowView, makeShares } from "./escrow";
import { b64, personalError, rotate } from "./personal";

const USER = "user-1";

/** Three custodians with their codes, so a test can open what was sealed to them. */
async function custodians() {
  return Promise.all(
    ["c-a", "c-b", "c-c"].map(async (userId) => {
      const code = newCode();
      const { privateKey, publicKey } = await custodianKey(code, userId);
      return { userId, privateKey, publicKey: b64(publicKey) };
    }),
  );
}

type Me = EscrowView["me"];

function view(
  over: Partial<Omit<EscrowView, "me">> = {},
  me: Partial<Me> = {},
): EscrowView {
  return {
    mode: "escrow",
    threshold: 2,
    active: true,
    custodians: [
      {
        userId: "c-a",
        name: "Ann",
        email: "ann@example.com",
        keyFingerprint: "A",
      },
      {
        userId: "c-b",
        name: "Bo",
        email: "bo@example.com",
        keyFingerprint: "B",
      },
    ],
    keys: [],
    listHash: "hash",
    requests: [],
    ...over,
    me: {
      decision: null,
      current: false,
      shares: 0,
      usable: 0,
      threshold: null,
      ended: null,
      rotationDue: false,
      ...me,
    },
  };
}

const NO_WAY_BACK =
  "Without your passphrase or a recovery code, these notes cannot be recovered. Nothing has been deleted.";
const LOSE_BOTH =
  "Choose a passphrase to protect it. If you lose both the passphrase and your recovery codes, nobody can open these notes, not even an administrator.";
const TOO_FEW =
  "Too few of your custodians remain. Until you open your notes and make new shares, custodians cannot help you back in. Only your passphrase and your recovery codes can.";

describe("makeShares", () => {
  test("makeShares makes one share per key", async () => {
    const keys = await custodians();
    const made = await makeShares(newDek(), USER, view({ keys }));
    expect(made.listHash).toBe("hash");
    expect(made.shares.map((s) => s.custodianId)).toEqual([
      "c-a",
      "c-b",
      "c-c",
    ]);
  });

  test("two of the shares it makes rebuild the key", async () => {
    const keys = await custodians();
    const dek = newDek();
    const copy = dek.slice();
    const made = await makeShares(dek, USER, view({ keys }));
    const opened = await Promise.all(
      [0, 2].map((i) => {
        const k = keys[i] as (typeof keys)[number];
        const s = made.shares[i] as { custodianId: string; sealed: string };
        const sealed = Uint8Array.from(atob(s.sealed), (c) => c.charCodeAt(0));
        return openShare(sealed, k.privateKey, storedContext(USER, k.userId));
      }),
    );
    expect(await combineShares(opened)).toEqual(copy);
  });
});

describe("the three sentences", () => {
  test("each of the three sentences is today's text for a person who holds no shares, under either mode", () => {
    for (const v of [
      view(),
      view({ mode: "codes", active: false, listHash: null, custodians: [] }),
      view({}, { decision: "refused" }),
      view({}, { decision: "ended", ended: "2026-11-01T00:00:00.000Z" }),
    ]) {
      expect(privacySentence(v)).toBe(PRIVACY_SENTENCE);
      expect(loseBothSentence(v)).toBe(LOSE_BOTH);
      expect(noWayBack(v)).toBe(NO_WAY_BACK);
    }
  });

  test("a covered person under an escrow that is not active for them still reads the custodian sentence", () => {
    const v = view(
      { active: false, listHash: null },
      { decision: "accepted", shares: 2, usable: 2, threshold: 2 },
    );
    expect(privacySentence(v)).toBe(
      "Your personal notes are encrypted. Administrators cannot read them through this app, and neither can anyone holding the database or a backup. Two custodians acting together can recover them, and each recovery made through this app is recorded and shown to you. Someone who controls the server itself could read them.",
    );
    expect(loseBothSentence(v)).toBe(
      "Choose a passphrase to protect it. If you lose both the passphrase and your recovery codes, ask the custodians.",
    );
    expect(noWayBack(v)).toBeNull();
  });

  test("a person with one usable share of two reads the too-few sentence", () => {
    const v = view(
      {},
      { decision: "accepted", shares: 2, usable: 1, threshold: 2 },
    );
    expect(privacySentence(v)).toBe(TOO_FEW);
    expect(loseBothSentence(v)).toBe(TOO_FEW);
    expect(noWayBack(v)).toBe(TOO_FEW);
  });

  test("a person whose open request can still be finished reads the custodian sentence", () => {
    const later = new Date(Date.now() + 60_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    // One of two shares is usable. `from` answered the request.
    const asked = (
      from: string,
      over: Partial<EscrowView["requests"][number]> = {},
    ) =>
      view(
        {
          keys: [{ userId: "c-b", publicKey: "" }],
          requests: [
            {
              id: "r",
              openedAt: past,
              expiresAt: later,
              status: "open",
              closedAt: null,
              releases: [{ custodianId: from, name: null, releasedAt: past }],
              ...over,
            },
          ],
        },
        { decision: "accepted", shares: 1, usable: 1, threshold: 2 },
      );
    // c-a answered, then stopped being a custodian: c-b's answer is enough.
    expect(privacySentence(asked("c-a"))).toContain(
      "Two custodians acting together can recover them",
    );
    expect(noWayBack(asked("c-a"))).toBeNull();
    // c-b's own answer counts once, and a request that has ended not at all.
    for (const v of [
      asked("c-b"),
      asked("c-a", { expiresAt: past }),
      asked("c-a", { status: "cancelled" }),
    ]) {
      expect(privacySentence(v)).toBe(TOO_FEW);
      expect(noWayBack(v)).toBe(TOO_FEW);
    }
  });

  test("set-up under escrow with too few custodians in place reads the not-yet-active paragraph", () => {
    // Two named, one of them not in place: fewer keys than the threshold.
    const one = view({
      active: false,
      listHash: null,
      custodians: [
        {
          userId: "c-a",
          name: "Ann",
          email: "ann@example.com",
          keyFingerprint: "A",
        },
      ],
      keys: [{ userId: "c-a", publicKey: "" }],
    });
    expect(inactiveNotice(one)).toBe(ESCROW_INACTIVE);
    expect(ESCROW_INACTIVE).toBe(
      "This organization has turned on recovery through custodians, but too few custodians are in place so far. Until they are, only your passphrase and your recovery codes open these notes. You will be asked before any custodian can help recover them.",
    );
    expect(inactiveNotice(view())).toBeNull();
    expect(
      inactiveNotice(view({ mode: "codes", active: false, listHash: null })),
    ).toBeNull();
  });

  test("the privacy sentence uses the threshold the person's shares were made with", () => {
    const v = view(
      { threshold: 2 },
      { decision: "accepted", shares: 4, usable: 4, threshold: 3 },
    );
    expect(privacySentence(v)).toContain(" Three custodians acting together ");
  });
});

describe("the custodians named", () => {
  const people = [
    {
      userId: "c-a",
      name: "Ann",
      email: "ann@example.com",
      keyFingerprint: "A",
    },
    { userId: "me", name: "Me", email: "me@example.com", keyFingerprint: "M" },
    { userId: "c-b", name: "Bo", email: "bo@example.com", keyFingerprint: "B" },
  ];
  const keysOf = (ids: string[]) =>
    ids.map((userId) => ({ userId, publicKey: "" }));

  test("a reader who is a custodian is named in the paragraph only through the others", () => {
    const v = view({ custodians: people, keys: keysOf(["c-a", "c-b"]) });
    const paragraph = escrowParagraph(v);
    expect(paragraph).toContain(
      "can let you back in: Ann (ann@example.com) and Bo (bo@example.com).",
    );
    expect(paragraph).not.toContain("Me (me@example.com)");
  });

  test("escrowParagraph is the brief's text with N and the names", () => {
    const v = view({ custodians: people, keys: keysOf(["c-a", "me", "c-b"]) });
    expect(escrowParagraph(v)).toBe(
      "This organization has turned on recovery through custodians. If you lose your passphrase and your recovery codes, any two of these people, acting together, can let you back in: Ann (ann@example.com), Me (me@example.com) and Bo (bo@example.com). They can do this without your passphrase. Every recovery made through this app is recorded and shown to you. Two custodians who also obtained this server's data and its secrets could recover your notes without the app, and that would leave no record. Custodians cannot use this app to recover the notes of someone who has left the organization.",
    );
  });

  test("custodianNames joins one, two and three names with commas and and", () => {
    const names = (ids: string[]) =>
      custodianNames(view({ custodians: people, keys: keysOf(ids) }));
    expect(names(["c-a"])).toBe("Ann (ann@example.com)");
    expect(names(["c-a", "c-b"])).toBe(
      "Ann (ann@example.com) and Bo (bo@example.com)",
    );
    expect(names(["c-a", "me", "c-b"])).toBe(
      "Ann (ann@example.com), Me (me@example.com) and Bo (bo@example.com)",
    );
  });

  test("count is a word up to ten and a numeral above", () => {
    expect(count(2)).toBe("two");
    expect(count(3, true)).toBe("Three");
    expect(count(10)).toBe("ten");
    expect(count(11)).toBe("11");
    expect(count(11, true)).toBe("11");
  });
});

describe("rotate", () => {
  const passphrase = "a long enough passphrase";
  let bodies: Record<string, unknown>;

  async function stubServer() {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const kek = await deriveKek(passphrase, salt, KDF_FLOOR);
    const material = {
      clientWrappedDek: b64(await wrapDek(kek, newDek())),
      kdfSalt: b64(salt as Bytes),
      kdfParams: KDF_FLOOR,
    };
    bodies = {};
    vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
      if (path === "/api/personal/key-material") {
        return new Response(JSON.stringify(material), { status: 200 });
      }
      bodies[path] = JSON.parse(String(init.body));
      return new Response(null, { status: 204 });
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("a rotation by a person who refused sends no shares", async () => {
    await stubServer();
    const keys = await custodians();
    await rotate(passphrase, USER, view({ keys }, { decision: "refused" }));
    expect(bodies["/api/personal/rotate"]).not.toHaveProperty("escrow");
  });

  test("a rotation by a person who joined sends them", async () => {
    await stubServer();
    const keys = await custodians();
    await rotate(
      passphrase,
      USER,
      view(
        { keys },
        { decision: "accepted", shares: 3, usable: 3, threshold: 2 },
      ),
    );
    const body = bodies["/api/personal/rotate"] as {
      escrow: { listHash: string; shares: { custodianId: string }[] };
    };
    expect(body.escrow.listHash).toBe("hash");
    expect(body.escrow.shares).toHaveLength(3);
  });
});

test("a browser that cannot use escrow is told so", () => {
  expect(personalError(new EscrowUnsupportedError())).toBe(UNSUPPORTED);
});

const refused = (code: string) =>
  new ApiError(409, code, "the server's text", null);

test("personalError says too few custodians remain for ESCROW_TOO_FEW", () => {
  expect(personalError(refused("ESCROW_TOO_FEW"))).toBe(TOO_FEW);
});

test("personalError has its own words for each escrow code", () => {
  expect(personalError(refused("ESCROW_LIST_CHANGED"))).toBe(
    "The custodians changed, so nothing was saved. Reload this page to see who they are now, then try again.",
  );
  expect(personalError(refused("ESCROW_NOT_ACTIVE"))).toBe(
    "Recovery through custodians is not active for you right now, so nothing was saved.",
  );
});

test("keepAdvice gives each of its states its own sentence", () => {
  const browser = { typed: false, desktop: false };
  const app = { typed: false, desktop: true };
  expect(keepAdvice({ ...browser, code: true })).toBe(
    "Keep using this browser, and keep the request code below. Either one is enough to finish the request. With neither, you have to start a new request.",
  );
  expect(keepAdvice({ ...browser, code: false })).toBe(
    "Keep using this browser, or keep the request code you were shown when you started. Either one is enough to finish the request. With neither, you have to start a new request.",
  );
  const typed = [false, true].map((desktop) =>
    keepAdvice({ code: false, typed: true, desktop }),
  );
  expect(typed).toEqual([
    "Keep the request code you typed. This page needs it again if you leave or reload it.",
    "Keep the request code you typed. This page needs it again if you leave or reload it.",
  ]);
  const desktop = [
    keepAdvice({ ...app, code: true }),
    keepAdvice({ ...app, code: false }),
  ];
  expect(desktop).toEqual([
    "Keep the request code below. This app needs it again after it quits.",
    "Keep the request code you were shown when you started. This app needs it again after it quits.",
  ]);
  for (const s of [...typed, ...desktop]) {
    expect(s).not.toContain("Either one is enough");
  }
});
