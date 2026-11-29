/**
 * The Argon2id settings a client derived its wrapping key with. This file
 * imports nothing, so the browser can use it as `@aios/core/kdf-params`.
 */
export type KdfParams = {
  memoryKiB: number;
  iterations: number;
  parallelism: number;
};
