/** What the desktop's main process needs from core, with no database code behind it. */
export {
  DecryptError,
  type NoteAad,
  open,
  openNote,
  type PersonalPayload,
  type Sealed,
  seal,
  sealNote,
} from "./crypto/aead.js";
export { matcherOf, plain, snippetOf } from "./notes/match.js";
export { InvalidPathError, normalizePath } from "./notes/path.js";
export {
  MAX_VAULT_BYTES,
  MAX_VAULT_CIPHERTEXT,
  MAX_VAULT_NOTES,
  VAULT_DELETED_DAYS,
  VAULT_DELETED_SHOWN,
  VAULT_PAGE_BYTES,
} from "./notes/vault-limits.js";
export { fileOf } from "./transfer/file.js";
