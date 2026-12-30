import { type AddressInfo, connect, createServer } from "node:net";

/** A port nothing listens on now, from the system. */
export async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

export const connects = (port: number, host = "127.0.0.1") =>
  new Promise<boolean>((resolve) => {
    const s = connect(port, host);
    s.on("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.on("error", () => resolve(false));
  });

/** Whether this machine has the address: a runner may have no IPv6. */
export const canBind = (host: string) =>
  new Promise<boolean>((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(0, host, () => s.close(() => resolve(true)));
  });
