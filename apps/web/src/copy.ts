/** Shown verbatim wherever the UI introduces or unlocks the personal space. */
export const PRIVACY_SENTENCE =
  "Your personal notes are encrypted. Administrators cannot read them through this app, and neither can anyone holding the database or a backup. Someone who controls the server itself could.";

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
