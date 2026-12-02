# What changed in AIOS for the desktop

Each `## <version>` section below is shown to people in the app's update window, and copied to the release page. Write it for the person using the app, in plain words, as lines that start with `- `. Use `**bold**` for a name on the screen, and `### ` for a subheading when a version needs one. The window draws nothing else: no links, no pull request numbers. The entry is part of the pull request that sets the version, and a test fails without it.

## 0.1.3

- If the notes AIOS kept on this computer are gone, it asks before it makes new ones. A page **No notes on this computer** offers **Start new** or **Restore from a backup**.
- When you restore a backup and what you typed is not a backup key, AIOS says so and says what a key looks like. It used to say the key was wrong.
- When your organization's server ends your session, the sign-in page says so.
- The app's log has a line for each request an AI app on this computer makes.

## 0.1.2

- AIOS tells you when a new version is there. A window shows what changed, and nothing is installed until you say so. If you close it, **Update Available…** stays in the menu and the app's icon is marked.
- If an update cannot be installed, AIOS says so the next time it starts.
- The app has its own icon.
- **Open the release page** now opens the page of the new version. It used to open a page that does not exist.
- A **Settings** window you closed no longer comes back by itself when an update arrives.
- **Back** in **Settings**, with your notes closed, opens your notes again. It used to show a page that said AIOS was starting.

## 0.1.1

- Nothing you will see. When signing in through the browser fails, the app's log now says whether the sign-in link reached the app.

## 0.1.0

- The first release, for macOS on Apple Silicon and for Windows.
- Keep your notes on this computer only, or connect to your organization's server and sign in with your browser.
- On this computer only: backups you can restore with a backup key, and a switch that lets an AI app on this computer read and change your notes.
