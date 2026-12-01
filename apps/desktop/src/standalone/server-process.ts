import {
  type Standalone,
  type StandaloneOptions,
  startStandalone,
} from "@aios/server/standalone";
import type {} from "electron";

export type ToServer =
  | { type: "start"; options: Omit<StandaloneOptions, "log"> }
  | { type: "stop" };
export type FromServer =
  | { type: "ready"; firstRun: boolean }
  | { type: "log"; line: string }
  | { type: "failed"; name: string };

const send = (message: FromServer) => process.parentPort.postMessage(message);

let running: Promise<Standalone> | undefined;

process.parentPort.on("message", async ({ data }: { data: ToServer }) => {
  if (data.type === "start" && running === undefined) {
    running = startStandalone({
      ...data.options,
      log: (line) => send({ type: "log", line }),
    });
    try {
      send({ type: "ready", firstRun: (await running).firstRun });
    } catch (e) {
      // The name only: a message can carry a path, a value or database text.
      send({ type: "failed", name: e instanceof Error ? e.name : "Error" });
    }
  } else if (data.type === "stop") {
    await (await running?.catch(() => undefined))?.close();
    process.exit(0);
  }
});
