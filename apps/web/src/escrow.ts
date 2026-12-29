import { useCallback, useEffect, useState } from "react";
import { ApiError, api, post } from "./api/client";
import {
  combineShares,
  custodianKey,
  keyFingerprint,
  openShare,
  releaseContext,
  requestFingerprint,
  sealShare,
  splitKey,
  storedContext,
} from "./crypto/escrow";
import type { Bytes } from "./crypto/keys";
import {
  forgetRequestKey,
  newRequestKey,
  requestKey,
} from "./crypto/request-key";
import { b64, personalError } from "./personal";

/** `GET /api/personal/escrow`: the server's EscrowView, with the person's requests. Byte fields are base64. */
export type EscrowView = {
  mode: "codes" | "escrow";
  threshold: number;
  /** For this person: mode is escrow and `keys` holds at least `threshold` entries. */
  active: boolean;
  custodians: {
    userId: string;
    name: string;
    email: string;
    keyFingerprint: string;
  }[];
  /** The current custodians other than this person. */
  keys: { userId: string; publicKey: string }[];
  listHash: string | null;
  me: {
    decision: "accepted" | "refused" | "ended" | null;
    current: boolean;
    shares: number;
    usable: number;
    threshold: number | null;
    ended: string | null;
    /** A recovery completed since the key last changed: unlocking replaces it. */
    rotationDue: boolean;
  };
  requests: {
    id: string;
    openedAt: string;
    expiresAt: string;
    status: "open" | "completed" | "cancelled";
    closedAt: string | null;
    releases: {
      custodianId: string;
      name: string | null;
      releasedAt: string;
    }[];
  }[];
};

export const getEscrow = () => api<EscrowView>("/api/personal/escrow");

/** The view, null until it loads, and why it did not. `reload` resolves to the new view, or null. */
export function useEscrow() {
  const [view, setView] = useState<EscrowView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(
    () =>
      getEscrow().then(
        (v) => {
          setError(null);
          setView(v);
          return v;
        },
        (e: unknown) => {
          setError(personalError(e));
          return null;
        },
      ),
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  return { view, error, reload };
}

/** The custodians the person's shares go to: those in `keys`, which leaves the person out. */
export const shareHolders = (view: EscrowView) =>
  view.custodians.filter((c) => view.keys.some((k) => k.userId === c.userId));

export const holdsShares = (view: EscrowView) => view.me.shares > 0;

/** A rotation under `view` makes new shares, to `shareHolders(view)`. */
export const carriesShares = (view: EscrowView) =>
  view.active && view.me.decision === "accepted";

/** Enough of the person's shares are with custodians who are current. */
export const covered = (view: EscrowView) =>
  view.me.threshold !== null && view.me.usable >= view.me.threshold;

/** Covered, or with an open request that can still finish: the answer of someone who is no longer a custodian counts. */
export const canRecover = (view: EscrowView) => {
  const open = view.requests.find(
    (q) => q.status === "open" && Date.parse(q.expiresAt) > Date.now(),
  );
  const gone = (open?.releases ?? []).filter(
    (r) => !view.keys.some((k) => k.userId === r.custodianId),
  ).length;
  return (
    view.me.threshold !== null && view.me.usable + gone >= view.me.threshold
  );
};

const bytes = (s: string): Bytes =>
  Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Splits `dek` to `view.keys` with `view.threshold`, seals each share with storedContext. */
export async function makeShares(
  dek: Bytes,
  userId: string,
  view: EscrowView,
): Promise<{
  listHash: string;
  shares: { custodianId: string; sealed: string }[];
}> {
  if (view.listHash === null) throw new Error("Escrow is not in use");
  const split = await splitKey(dek, view.keys.length, view.threshold);
  try {
    const shares = await Promise.all(
      view.keys.map(async (k, i) => ({
        custodianId: k.userId,
        sealed: b64(
          await sealShare(
            split[i] as Bytes,
            bytes(k.publicKey),
            storedContext(userId, k.userId),
          ),
        ),
      })),
    );
    return { listHash: view.listHash, shares };
  } finally {
    for (const s of split) s.fill(0);
  }
}

export async function join(
  dek: Bytes,
  userId: string,
  view: EscrowView,
): Promise<void> {
  const made = await makeShares(dek, userId, view);
  await post("/api/personal/escrow/join", { ...made, dek: b64(dek) });
}

export const refuse = (dek: Bytes): Promise<void> =>
  post("/api/personal/escrow/refuse", { dek: b64(dek) });

/** `GET /api/personal/escrow/requests/open`. `resealed` is base64, null until the custodian's answer is stored. */
export type OpenRequest = {
  id: string;
  recipientKey: string;
  openedAt: string;
  expiresAt: string;
  releases: {
    custodianId: string;
    name: string | null;
    releasedAt: string;
    resealed: string | null;
  }[];
};

/** The person's open request, or null: the server answers 404 for none and for one past its expiry. */
export const openRequest = () =>
  api<OpenRequest>("/api/personal/escrow/requests/open").catch((e: unknown) => {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  });

/** The code a person reads to the custodians, from the request's key. */
export const requestCode = async (q: { recipientKey: string }) =>
  requestFingerprint(bytes(q.recipientKey));

/** Opens a request with a key kept in this browser. The code derives that key again elsewhere; it never leaves this browser. */
export async function askCustodians(): Promise<{
  id: string;
  fingerprint: string;
  expiresAt: string;
  code: string;
}> {
  const id = crypto.randomUUID();
  const { publicKey, code } = await newRequestKey(id);
  const opened = await post<{ id: string; expiresAt: string }>(
    "/api/personal/escrow/requests",
    { id, recipientKey: b64(publicKey) },
  ).catch(async (e: unknown) => {
    await forgetRequestKey(id);
    throw e;
  });
  return {
    id: opened.id,
    fingerprint: await requestFingerprint(publicKey),
    expiresAt: opened.expiresAt,
    code,
  };
}

/** This browser holds no key for the request, and no request code was typed. */
export class RequestKeyMissingError extends Error {
  constructor() {
    super(
      "This browser does not hold this request. It was started in another browser, or this browser's storage was cleared.",
    );
  }
}

/**
 * The key the answers to `request` rebuild: null until as many are in as the
 * person's split needs. Throws RequestKeyMissingError when this browser holds
 * no key for the request and no `code` is given, and ShareOpenError when an
 * answer does not open. The caller checks a typed code against the request's
 * key first, and checks the result against the server and zero-fills it.
 */
export async function rebuildKey(
  view: EscrowView,
  request: OpenRequest,
  code?: string,
): Promise<Bytes | null> {
  const answers = request.releases.flatMap((r) =>
    r.resealed === null ? [] : [{ ...r, resealed: r.resealed }],
  );
  if (view.me.threshold === null || answers.length < view.me.threshold) {
    return null;
  }
  const key = await requestKey(request.id, code);
  if (key === null) throw new RequestKeyMissingError();
  const shares: Bytes[] = [];
  try {
    for (const a of answers) {
      shares.push(
        await openShare(
          bytes(a.resealed),
          key,
          releaseContext(request.id, a.custodianId),
        ),
      );
    }
    return await combineShares(shares);
  } finally {
    for (const s of shares) s.fill(0);
  }
}

/** The custodian's side: release, open with the code's key, seal to the request's key, store. */
export async function answerRequest(
  code: string,
  custodianId: string,
  request: { id: string; userId: string; recipientKey: string },
): Promise<void> {
  const { privateKey } = await custodianKey(code, custodianId);
  const path = `/api/custodian/requests/${encodeURIComponent(request.id)}/release`;
  const released = await post<{ sealed: string }>(path, {});
  const share = await openShare(
    bytes(released.sealed),
    privateKey,
    storedContext(request.userId, custodianId),
  );
  try {
    // To the key whose fingerprint the custodian checked, not one the release names.
    const resealed = await sealShare(
      share,
      bytes(request.recipientKey),
      releaseContext(request.id, custodianId),
    );
    await api(path, {
      method: "PUT",
      body: JSON.stringify({ resealed: b64(resealed) }),
    });
  } finally {
    share.fill(0);
  }
}

/** Posts the public half of the key `code` gives, and returns its fingerprint. The code never leaves this browser. */
export async function makeCustodianKey(
  code: string,
  userId: string,
): Promise<string> {
  const { publicKey } = await custodianKey(code, userId);
  await post("/api/custodian/key", { publicKey: b64(publicKey) });
  return keyFingerprint(publicKey);
}
