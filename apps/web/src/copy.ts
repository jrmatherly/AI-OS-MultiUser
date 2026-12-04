import { covered, type EscrowView, holdsShares, shareHolders } from "./escrow";

/** Today's privacy sentence: for a person who holds no custodians' shares. */
export const PRIVACY_SENTENCE =
  "Your personal notes are encrypted. Administrators cannot read them through this app, and neither can anyone holding the database or a backup. Someone who controls the server itself could.";

/** Beside every Join and Refuse: the audit log names who joined and who refused. */
export const CHOICE_SEEN =
  "Owners and administrators can see whether you joined or refused.";

/** When this browser has no X25519, which every escrow step needs. */
export const UNSUPPORTED =
  "This browser cannot do this. Use a current version of Chrome, Edge, Firefox or Safari.";

/** On the consent page when approval sends the person back to an app on their own computer, and on the desktop approval page. */
export const LOCAL_APP_WARNING =
  "This app runs on your computer. Any program on this computer could show you this page. Approve only if you started this connection yourself, just now.";

/** When the signed request an app started is too old or was altered: on sign-in and on consent. */
export const EXPIRED_CONNECTION =
  "This connection request has expired. Start it again from the app.";

/** On the connected apps page when no app holds a connection. */
export const NO_CONNECTIONS = "No app is connected to your notes.";

/** When a person disconnects an app: its last access token outlives the disconnect. */
export const STILL_WORKS = "It can keep working for up to 5 minutes.";

const WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];

/** `n` as a word up to ten, with a capital where it opens a sentence. */
export function count(n: number, capital = false): string {
  const w = WORDS[n] ?? String(n);
  return capital ? w.charAt(0).toUpperCase() + w.slice(1) : w;
}

/** Under the personal list: how many vault notes exist and where they open. */
export function vaultLine(notes: number, enabled: boolean, desktop: boolean) {
  const one = notes === 1;
  const has = `You have ${count(notes)} vault ${one ? "note" : "notes"}.`;
  const where = desktop
    ? `Open ${one ? "it" : "them"} from the menu: Vault.`
    : `${one ? "It opens" : "They open"} only in the desktop app.`;
  const off = enabled ? "" : " The vault is turned off on this server.";
  return `${has} ${where}${off}`;
}

/**
 * What to keep while a request waits. `code`: the request code is on screen.
 * `typed`: one was typed here, and is stored nowhere. `desktop`: the desktop
 * window, whose storage ends when the app quits.
 */
export function keepAdvice(s: {
  code: boolean;
  typed: boolean;
  desktop: boolean;
}): string {
  if (s.typed) {
    return "Keep the request code you typed. This page needs it again if you leave or reload it.";
  }
  if (s.desktop) {
    return s.code
      ? "Keep the request code below. This app needs it again after it quits."
      : "Keep the request code you were shown when you started. This app needs it again after it quits.";
  }
  return s.code
    ? "Keep using this browser, and keep the request code below. Either one is enough to finish the request. With neither, you have to start a new request."
    : "Keep using this browser, or keep the request code you were shown when you started. Either one is enough to finish the request. With neither, you have to start a new request.";
}

/** How many custodians it takes: the threshold the person's shares were made with, or the organization's. */
export const custodiansNeeded = (view: EscrowView) =>
  (holdsShares(view) ? view.me.threshold : null) ?? view.threshold;

/** The custodians the person's shares go to, "Name (address)", joined with commas and "and". */
export function custodianNames(view: EscrowView): string {
  const names = shareHolders(view).map((c) => `${c.name} (${c.email})`);
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export const TOO_FEW =
  "Too few of your custodians remain. Until you open your notes and make new shares, only your passphrase and your recovery codes open them.";

/** Today's text for a person who holds no shares, the custodians' for one who is covered, TOO_FEW otherwise. */
function byShares<T>(view: EscrowView, today: string, custodial: T) {
  if (!holdsShares(view)) return today;
  return covered(view) ? custodial : TOO_FEW;
}

export const privacySentence = (view: EscrowView) =>
  byShares(
    view,
    PRIVACY_SENTENCE,
    `Your personal notes are encrypted. Administrators cannot read them through this app, and neither can anyone holding the database or a backup. ${count(custodiansNeeded(view), true)} custodians acting together can recover them, and each recovery made through this app is recorded and shown to you. Someone who controls the server itself could read them.`,
  );

export const loseBothSentence = (view: EscrowView) =>
  byShares(
    view,
    "Choose a passphrase to protect it. If you lose both the passphrase and your recovery codes, nobody can open these notes, not even an administrator.",
    "Choose a passphrase to protect it. If you lose both the passphrase and your recovery codes, ask the custodians.",
  );

/** Null for a covered person: the unlock page offers the custodians instead. */
export const noWayBack = (view: EscrowView): string | null =>
  byShares(
    view,
    "Without your passphrase or a recovery code, these notes cannot be recovered. Nothing has been deleted.",
    null,
  );

/** Above the passphrase on set-up, and in the join prompt, while escrow is active. */
export const escrowParagraph = (view: EscrowView) =>
  `This organization has turned on recovery through custodians. If you lose your passphrase and your recovery codes, any ${count(custodiansNeeded(view))} of these people, acting together, can let you back in: ${custodianNames(view)}. They can do this without your passphrase. Every recovery made through this app is recorded and shown to you. ${count(custodiansNeeded(view), true)} custodians who also obtained this server's data and its secrets could recover your notes without the app, and that would leave no record. Custodians cannot use this app to recover the notes of someone who has left the organization.`;

/** On set-up under escrow while too few custodians are in place. */
export const ESCROW_INACTIVE =
  "This organization has turned on recovery through custodians, but too few custodians are in place so far. Until they are, only your passphrase and your recovery codes open these notes. You will be asked before any custodian can help recover them.";

/** The set-up page's paragraph for an escrow that is on and not yet active for this person, or null. */
export const inactiveNotice = (view: EscrowView) =>
  view.mode === "escrow" && !view.active ? ESCROW_INACTIVE : null;
