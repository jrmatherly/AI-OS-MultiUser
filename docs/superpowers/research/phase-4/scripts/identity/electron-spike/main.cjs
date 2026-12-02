// Does WebAuthn exist and accept a relying-party id on the desktop window's origin, app://aios?
const { app, BrowserWindow, protocol, session } = require("electron");
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.dock?.hide();
const probe = `(async () => {
  const out = { origin: location.origin, secure: isSecureContext, hasPKC: typeof PublicKeyCredential };
  if (typeof PublicKeyCredential !== "function") return out;
  out.uvpa = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch((e) => "ERR " + e.name);
  const attempt = (rpId) => Promise.race([
    navigator.credentials.create({ publicKey: {
      rp: { name: "x", ...(rpId ? { id: rpId } : {}) }, user: { id: new Uint8Array(8), name: "u", displayName: "u" },
      challenge: new Uint8Array(32), pubKeyCredParams: [{ type: "public-key", alg: -7 }], timeout: 4000,
    } }).then(() => "created", (e) => e.name + ": " + e.message),
    new Promise((r) => setTimeout(() => r("no answer in 3 s (a prompt or a wait for a key)"), 3000)),
  ]);
  out.createNoRpId = await attempt();
  out.createRpIdHost = await attempt("aios");
  out.createRpIdPublic = await attempt("aios.example.test");
  out.getPublic = await Promise.race([
    navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: "aios.example.test", timeout: 4000 } }).then(() => "got", (e) => e.name + ": " + e.message),
    new Promise((r) => setTimeout(() => r("no answer in 3 s"), 3000)),
  ]);
  return out;
})()`;
app.whenReady().then(async () => {
  const ses = session.fromPartition("spike");
  ses.protocol.handle("app", () => new Response("<!doctype html><title>spike</title>", { headers: { "content-type": "text/html" } }));
  const win = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true, contextIsolation: true } });
  const run = async (label) => { await win.loadURL("app://aios/"); console.log(label, JSON.stringify(await win.webContents.executeJavaScript(probe, true), null, 1)); };
  await run("BEFORE configureWebAuthn");
  console.log("configureWebAuthn is", typeof app.configureWebAuthn);
  app.exit(0);
});
setTimeout(() => { console.log("timeout"); app.exit(1); }, 60000);
