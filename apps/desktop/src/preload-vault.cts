// The vault window's bridge. A sandboxed preload can require only electron.
import electron = require("electron");

const { contextBridge, ipcRenderer } = electron;

type Answer = { ok: unknown } | { error: { code: string; message: string } };

/** The main process answers `{ ok }` or `{ error }`, so no handler throws and Electron prints nothing typed. */
async function call(channel: string, ...args: unknown[]): Promise<unknown> {
  const answer = (await ipcRenderer.invoke(channel, ...args)) as Answer;
  if ("error" in answer) throw answer.error;
  return answer.ok;
}

const text = (v: unknown) => String(v);

contextBridge.exposeInMainWorld("aiosVault", {
  state: () => call("vault:state"),
  begin: (passphrase: string) => call("vault:begin", text(passphrase)),
  confirm: (recoveryKey: string) => call("vault:confirm", text(recoveryKey)),
  unlock: (passphrase: string) => call("vault:unlock", text(passphrase)),
  recover: (recoveryKey: string, passphrase: string) =>
    call("vault:recover", text(recoveryKey), text(passphrase)),
  recoveryKey: (passphrase: string) =>
    call("vault:recovery-key", text(passphrase)),
  changePassphrase: (current: string, next: string) =>
    call("vault:change-passphrase", text(current), text(next)),
  lock: () => call("vault:lock"),
  list: () => call("vault:list"),
  read: (id: string) => call("vault:read", text(id)),
  search: (query: string) => call("vault:search", text(query)),
  save: (note: {
    id?: string;
    baseRevision?: number;
    path: string;
    title: string;
    tags: string[];
    body: string;
  }) =>
    call("vault:save", {
      ...(note.id !== undefined && { id: text(note.id) }),
      ...(note.baseRevision !== undefined && {
        baseRevision: Number(note.baseRevision),
      }),
      path: text(note.path),
      title: text(note.title),
      tags: Array.from(note.tags, text),
      body: text(note.body),
    }),
  remove: (id: string) => call("vault:remove", text(id)),
  refresh: () => call("vault:refresh"),
  deleted: () => call("vault:deleted"),
  restore: (id: string) => call("vault:restore", text(id)),
  export: (passphrase: string) => call("vault:export", text(passphrase)),
  retireKey: () => call("vault:retire-key"),
  deleteVault: () => call("vault:delete-vault"),
  dirty: (path: string | null) =>
    call("vault:dirty", path === null ? null : text(path)),
  onLocked: (listener: () => void) => {
    ipcRenderer.on("vault:locked", () => listener());
  },
});
