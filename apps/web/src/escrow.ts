import { useCallback, useEffect, useState } from "react";
import { api, post } from "./api/client";
import {
  custodianKey,
  keyFingerprint,
  sealShare,
  splitKey,
  storedContext,
} from "./crypto/escrow";
import type { Bytes } from "./crypto/keys";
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

/** Enough of the person's shares are with custodians who are current. */
export const covered = (view: EscrowView) =>
  view.me.threshold !== null && view.me.usable >= view.me.threshold;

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

export const refuse = (): Promise<void> =>
  post("/api/personal/escrow/refuse", {});

/** Posts the public half of the key `code` gives, and returns its fingerprint. The code never leaves this browser. */
export async function makeCustodianKey(
  code: string,
  userId: string,
): Promise<string> {
  const { publicKey } = await custodianKey(code, userId);
  await post("/api/custodian/key", { publicKey: b64(publicKey) });
  return keyFingerprint(publicKey);
}
