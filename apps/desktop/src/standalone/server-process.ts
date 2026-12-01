import {
  restoreStandalone,
  type Standalone,
  type StandaloneOptions,
  startStandalone,
} from "@aios/server/standalone";
import type {} from "electron";

export type ToServer =
  | { type: "start"; options: Omit<StandaloneOptions, "log"> }
  | { type: "stop" }
  | { type: "dump" }
  | { type: "restore"; dir: string; archive: Uint8Array };
export type FromServer =
  | { type: "ready"; firstRun: boolean }
  | { type: "log"; line: string }
  | { type: "failed"; name: string }
  | { type: "dumped"; archive: Uint8Array }
  | { type: "restored" };

const send = (message: FromServer) => process.parentPort.postMessage(message);

let running: Promise<Standalone> | undefined;
// The name only: a message can carry a path, a value or database text.
const failed = (e: unknown) =>
  send({ type: "failed", name: e instanceof Error ? e.name : "Error" });

process.parentPort.on("message", async ({ data }: { data: ToServer }) => {
  if (data.type === "start" && running === undefined) {
    running = startStandalone({
      ...data.options,
      log: (line) => send({ type: "log", line }),
    });
    try {
      send({ type: "ready", firstRun: (await running).firstRun });
    } catch (e) {
      failed(e);
    }
  } else if (data.type === "dump" && running !== undefined) {
    try {
      send({ type: "dumped", archive: await (await running).dump() });
    } catch (e) {
      failed(e);
    }
  } else if (data.type === "restore") {
    // Only before a start: nothing may have the folder open.
    if (running !== undefined) return failed(new Error("started"));
    try {
      await restoreStandalone(data.dir, data.archive);
      send({ type: "restored" });
    } catch (e) {
      failed(e);
    }
  } else if (data.type === "stop") {
    await (await running?.catch(() => undefined))?.close();
    process.exit(0);
  }
});
