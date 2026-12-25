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

/** "1 minute", "2 minutes". */
const units = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

// The assistant page. These sentences change only with the owner's word.
export const ASSISTANT = "Assistant";
export const ASK_LABEL = "Ask the assistant";
export const SEND = "Send";
export const STOP = "Stop";
export const NEW_CONVERSATION = "New conversation";
export const END_CONVERSATION = "End this conversation";
export const TRY_AGAIN = "Try again";
export const CONVERSATIONS = "Conversations";
export const CONVERSATION = "Conversation";
export const SPEAKER_YOU = "You";
export const SPEAKER_ASSISTANT = "Assistant";
export const ANSWER_NOT_SHOWN = "The page could not show this answer.";
/** Before an image's address in an answer, which shows the alt text and the address, never the image. */
export const IMAGE_LABEL = "image: ";
/** For the model, added to the read tools' descriptions. */
export const NOTE_LINK_HINT =
  "To point to a note, write a link to /notes/ followed by the note's id.";

/** Under the box: how long an idle conversation is kept, rounded up to whole minutes. */
export const forgetting = (idleSeconds: number) =>
  `The assistant forgets a conversation ${units(Math.ceil(idleSeconds / 60), "minute")} after your last message, or sooner if the server is busy or restarts. To keep an answer, save it.`;

export const WAITING = "The assistant is getting ready.";
/** Shown after 5 s of waiting. */
export const WAITING_LONG = "The first answer can take up to half a minute.";

/** Each tool's line: [the call went through, it did not]. */
export const TOOL_LINES: Readonly<Record<string, readonly [string, string]>> = {
  list_notes: [
    "It looked at the list of notes.",
    "It could not look at the list of notes.",
  ],
  read_note: ["It read a note.", "It could not read a note."],
  search_notes: ["It searched the notes.", "It could not search the notes."],
  list_personal_notes: [
    "It looked at the list of your personal notes.",
    "It could not look at the list of your personal notes.",
  ],
  read_personal_note: [
    "It read one of your personal notes.",
    "It could not read one of your personal notes.",
  ],
  search_personal_notes: [
    "It searched your personal notes.",
    "It could not search your personal notes.",
  ],
  create_note: ["It wrote a note.", "It did not write a note."],
  update_note: ["It changed a note.", "It did not change a note."],
  create_personal_note: [
    "It wrote a personal note.",
    "It did not write a personal note.",
  ],
  update_personal_note: [
    "It changed a personal note.",
    "It did not change a personal note.",
  ],
};
export const UNKNOWN_TOOL_LINES = [
  "It used a tool.",
  "It could not use a tool.",
] as const;

/** A failed answer, by the code the server ended it with. */
export const ANSWER_ENDED = {
  MODEL: "The assistant could not finish this answer. Try again.",
  SANDBOX: "The assistant could not start. Try again in a minute.",
  STOPPED: "This answer was stopped.",
  TIMEOUT: "This answer took too long, so the assistant stopped it.",
  LIMIT:
    "You have reached your spending limit for this month, so the assistant stopped this answer.",
} as const;

/** Micro-dollars as `$4.20`, to the cent in the direction given. */
export function dollars(micros: number, round: "up" | "down"): string {
  const cents = (round === "up" ? Math.ceil : Math.floor)(micros / 10_000);
  return `$${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

const resetDay = (resetsAt: string) =>
  new Date(resetsAt).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
  });

export const LIMIT_REACHED =
  "You have reached your spending limit for this month.";
export const limitReached = (resetsAt: string) =>
  `${LIMIT_REACHED} You can ask again on ${resetDay(resetsAt)}, or ask an administrator to raise your limit.`;

export const usageLine = (b: {
  spent: number;
  limit: number | null;
  resetsAt: string;
}) =>
  b.limit === null
    ? `You have used ${dollars(b.spent, "up")} this month.`
    : `You have used ${dollars(b.spent, "up")} of your ${dollars(b.limit, "down")} for this month. ${dollars(Math.max(0, b.limit - b.spent), "down")} is left. It starts again on ${resetDay(b.resetsAt)}.`;
export const CONNECTION_LOST =
  "The connection to the assistant was lost. Try again.";
export const OTHER_FAILURE = "That did not work. Try again.";
/** In another conversation than the one the message was for. */
export const MAYBE_NOT_SENT = "Your last message may not have been sent.";
export const BUSY_ELSEWHERE =
  "The assistant is still answering in another window. Wait for it, or stop it.";
export const FORGOTTEN =
  "The assistant has forgotten this conversation. Start a new one.";
export const POOL_FULL =
  "The assistant is busy with other people. Try again in a few minutes.";
export const TOO_LONG =
  "This conversation is too long to continue. Start a new one.";

export const APPROVAL_CREATE = "The assistant wants to create a note";
export const APPROVAL_UPDATE = "The assistant wants to change a note";
export const APPROVAL_ORG = "This note belongs to the organization.";
export const approvalTeam = (name: string) =>
  `This note belongs to the team ${name}.`;
export const APPROVAL_OTHER_TEAM =
  "This note belongs to a team you are not in.";
export const APPROVAL_PERSONAL = "This note is one of your personal notes.";
export const approvalNumber = (i: number) =>
  `This is change ${i} in this answer.`;
/** Whole minutes left, rounded up; under a minute has its own sentence. */
export function approvalTime(secondsLeft: number): string {
  return secondsLeft < 60
    ? "If you do not answer in less than a minute, the answer is no."
    : `If you do not answer in ${units(Math.ceil(secondsLeft / 60), "minute")}, the answer is no.`;
}
export const ALLOW = "Allow";
export const DONT_ALLOW = "Don't allow";
export const MORE_TIME = "More time";
export const moreTimeGiven = (minutes: number) =>
  `You now have ${units(minutes, "minute")} to answer.`;
export const APPROVAL_REGION = "The assistant is waiting for your answer";
export const APPROVAL_READ_PERSONAL =
  "The assistant has read your personal notes in this conversation. Check that this change holds nothing you want kept private.";
/** Only the kinds the change holds are named. */
export function approvalWhitespace(tabs: number, gaps: number): string {
  const parts = [
    tabs > 0 ? units(tabs, "tab") : "",
    gaps > 0
      ? units(gaps, "gap of two or more spaces", "gaps of two or more spaces")
      : "",
  ].filter(Boolean);
  return `This change adds ${parts.join(" and ")}. Each one is marked below.`;
}
export const approvalLineBreaks = (n: number) =>
  `The title or path holds ${units(n, "line break")}. Each one is marked.`;
export const APPROVAL_NOT_COMPARED =
  "This note is too long to compare with the old one. All of the new text is shown.";
export const APPROVAL_ADDRESSES = "Addresses in this note";
export const APPROVAL_MARKUP = "Other markup in this note";
export const APPROVAL_NOT_CLICKABLE = "You cannot click any of these here.";
export const APPROVAL_SETTLED = {
  allowed: "You allowed this.",
  refused: "This was not allowed.",
  expired: "Nobody answered in time, so this was not allowed.",
} as const;

export const USE_PERSONAL = "Use my personal notes";
export const UNLOCK_TO_USE = "Unlock your personal space to use it here.";
export const NOTICE_HEADING = "Before the assistant reads your personal notes";
export const noticeHost = (host: string) =>
  `The assistant sends what it reads to ${host}.`;
export const noticeOperator = (operator: string) =>
  `Your organization says: ${operator}`;
export const NOTICE_KEEP = "Whoever receives it may keep it.";
export const NOTICE_LAST =
  "It asks you before it changes any note other people can read.";
export const NOTICE_AGREE = "Let the assistant read my personal notes";
export const NOTICE_NOT_NOW = "Not now";
export const NOTICE_CHANGED =
  "Your organization changed these settings while this was open. Read it again.";
export const NOTICE_READ_AGAIN = "Where my personal notes go";

export const SAVE_ANSWER = "Save as a personal note";
export const savedAs = (path: string) =>
  `This answer is saved in your personal notes as ${path}.`;
export const UNLOCK_TO_SAVE = "Unlock your personal space to save this.";

// Skills. These sentences change only with the owner's word.
export const SKILLS = "Skills";
export const SKILLS_INTRO =
  "A skill is a set of instructions the assistant follows for everyone it is offered to. A change takes effect when an owner approves it.";
/** `inUse` is the version in use, 0 for the shipped text, null for none. */
export const skillState = (inUse: number | null) =>
  inUse === null
    ? "This skill is not in use."
    : inUse === 0
      ? "The version that came with the server is in use."
      : `Version ${inUse} is in use.`;
export const skillsWaiting = (n: number) =>
  n === 1
    ? "1 version is waiting for an owner."
    : `${n} versions are waiting for an owner.`;
export const SKILL_PERSONAL = "It uses personal notes.";
export const SKILL_NOT_PERSONAL = "It does not use personal notes.";
export const SKILL_EVERYONE = "It is offered to everyone.";
export const SKILL_ORG_WRITERS =
  "It is offered only to people who can write organization notes.";
export const SKILL_PERSONAL_OFF =
  "This skill uses personal notes. Personal notes are turned off for the assistant on this server, so it offers this skill to nobody.";
export const SKILL_FORM = "Suggest a skill or a new version";
export const SKILL_NAME = "Name";
export const SKILL_WHEN = "When to use it";
export const SKILL_BODY = "Instructions";
export const SKILL_PERSONAL_BOX = "It reads or writes personal notes";
export const SKILL_ORG_BOX = "Only for people who can write organization notes";
export const SKILL_SEND = "Send to an owner";
export const skillSent = (version: number, name: string) =>
  `Version ${version} of ${name} is waiting for an owner.`;
/** By the `field` of a 400 SKILL_INVALID. */
export const SKILL_REFUSED = {
  name: "A name is lower-case letters, digits and hyphens, at most 64 characters.",
  description: "Say when to use it in one line of at most 1,024 characters.",
  body: "The instructions are too long. The limit is 64 KB.",
  waiting:
    "You have 5 versions waiting for an owner. One stops counting when an owner approves or turns down that version or a later one of the same skill.",
  names: "This server already has 50 skills.",
} as const;
export const skillVersionHeading = (version: number, name: string) =>
  `Version ${version} of ${name}`;
export const skillSentBy = (person: string | null, date: string) =>
  person === null
    ? `Someone who has left sent this on ${date}.`
    : `${person} sent this on ${date}.`;
export const SKILL_CAME_WITH_SERVER = "This version came with the server.";
export const SKILL_APPROVE_MEANS =
  "If you approve it, the assistant follows this for everyone who is offered the skill.";
export const SKILL_IN_USE_NOW = "In use now";
export const SKILL_THIS_VERSION = "This version";
export const APPROVE_SKILL = "Approve for everyone";
export const TURN_DOWN = "Turn down";
export const STOP_SKILL = "Stop using this skill";
export const USE_SHIPPED = "Use the version that came with the server";
export const turnDownMeans = (name: string) =>
  `Turning this version down also turns down every earlier version of ${name} that is waiting. It does not change what is in use.`;
export const SKILL_CHANGE_ENDS =
  "This ends every conversation that used the version in use now, and any answer being written that could use it.";
export const SKILL_STOP_ENDS =
  "This ends every conversation that used this skill, and any answer being written that could use it.";
export const ONLY_OWNER = "Only an owner can approve this.";
export const skillDecided = {
  approve: (version: number, name: string) =>
    `Version ${version} of ${name} is now in use.`,
  refuse: (version: number, name: string) =>
    `Version ${version} of ${name} was turned down.`,
  withdraw: (_version: number, name: string) =>
    `Nobody is offered ${name} now.`,
  shipped: (_version: number, name: string) =>
    `The version of ${name} that came with the server is now in use.`,
} as const;
export const skillStarted = (name: string) => `It started the skill ${name}.`;
export const skillNotStarted = (name: string) =>
  `It could not start the skill ${name}.`;
export const SKILL_NOT_STARTED = "It could not start a skill.";
const list = (names: string[]) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(names);
export const skillsOffered = (names: string[]) =>
  `Skills you can ask for: ${list(names)}.`;
export const skillsHeld = (names: string[]) =>
  `To use ${list(names)}, tick Use my personal notes.`;

export const USAGE = "Usage";
export const USAGE_INTRO =
  "What the assistant has cost for each person this month, at the prices below. A person whose use reaches their limit gets no more answers until the next month. A month starts on the 1st, by UTC.";
export const USAGE_MONTH = "Month";
export const USAGE_COLUMNS = ["Person", "Used", "Limit", "Answers"] as const;
export const NO_LIMIT = "No limit";
export const defaultLimitCell = (amount: string) => `${amount}, the default`;
export const ownLimitCell = (amount: string) => `${amount}, their own`;
export const noLongerMember = (name: string) => `${name}, no longer a member`;
export const UNKNOWN_USER = "unknown user";
export const usageTotal = (month: string, amount: string) =>
  `Total for ${month}: ${amount}`;
export const estimatedAnswers = (n: number) =>
  n === 1
    ? "1 answer was cut off before the model reported its use, so its cost is an estimate."
    : `${n} answers were cut off before the model reported their use, so their cost is an estimate.`;
export const DEFAULT_LIMIT_FIELD =
  "Default limit for everyone, in dollars a month";
export const SAVE = "Save";
export const REMOVE_DEFAULT = "Remove the default";
export const personLimitField = (name: string) =>
  `Limit for ${name}, in dollars a month`;
export const USE_DEFAULT = "Use the default";
export const defaultLimitNow = (amount: string) =>
  `Everyone's default limit is now ${amount}.`;
export const NO_DEFAULT_NOW = "There is no default limit now.";
export const personLimitNow = (name: string, amount: string) =>
  `${name}'s limit is now ${amount}.`;
export const personUsesDefault = (name: string) =>
  `${name} now has the default limit.`;
export const BAD_LIMIT = "A limit is a number of dollars from 0 to 1,000,000.";
export const PRICES = "Prices";
export const PRICES_INTRO =
  "In dollars for each million tokens. A change applies to answers from now on, not to what is already recorded.";
export const PRICE_COLUMNS = [
  "Model",
  "Input",
  "Output",
  "Cache read",
  "Cache write, 5 minutes",
  "Cache write, 1 hour",
] as const;
export const priceShipped = (date: string) =>
  `It came with the server, checked on ${date}.`;
export const PRICE_SET_HERE = "Set here.";
export const ANY_OTHER_MODEL = "Any other model";
export const unpricedModel = (model: string) =>
  `${model} has no price of its own, so its use is charged at the price for any other model.`;
export const USE_SHIPPED_PRICE = "Use the price that came with the server";
export const BAD_PRICE = "A price is a number of dollars from 0 to 1,000,000.";
export const priceField = (column: string, model: string) =>
  `${column}, ${model}`;

/**
 * The frame's word on a save that failed after the person left the note. It keeps a personal note's title off the
 * screen, since the notice can show on any page.
 */
export const noteNotSaved = (title: string, personal: boolean) => {
  const note = personal ? "personal note" : `note ${title.trim()}`.trim();
  return `Your ${note} may not be saved. Your text is still here.`;
};
