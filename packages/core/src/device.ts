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
