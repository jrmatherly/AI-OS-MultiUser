import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** A self-signed certificate for localhost and its key, under `dir`. */
export function certificate(dir: string, name: string) {
  const files = {
    cert: join(dir, `${name}.crt`),
    key: join(dir, `${name}.key`),
  };
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${name}`,
      "-addext",
      "subjectAltName=DNS:localhost",
      "-keyout",
      files.key,
      "-out",
      files.cert,
    ],
    { stdio: "ignore" },
  );
  return files;
}
