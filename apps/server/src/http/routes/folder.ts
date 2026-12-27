import { folderStored, noticeFacts, type Tx, wasTold } from "@aios/core";
import type { ServerDeps } from "../../deps.js";

/** A run reads the Automation folder only in `on`. */
export type FolderState = "unavailable" | "off" | "agree" | "on";

/**
 * `unavailable` with scheduled runs or personal notes switched off, `off`
 * without the server's copy of the key, and `agree` until the person has
 * agreed to the notice of now.
 */
export async function folderStateOf(
  deps: Pick<ServerDeps, "config">,
  trx: Tx,
  userId: string,
): Promise<{ state: FolderState; empty: boolean }> {
  const cfg = deps.config.assistant;
  const notice = cfg?.backgroundRuns ? noticeFacts(cfg) : null;
  const { key, empty } = await folderStored(trx, userId);
  if (notice === null) return { state: "unavailable", empty };
  if (!key) return { state: "off", empty };
  const told = await wasTold(trx, userId, notice.version);
  return { state: told ? "on" : "agree", empty };
}
