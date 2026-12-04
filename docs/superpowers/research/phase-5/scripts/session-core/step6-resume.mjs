// Step 6: two turns with the same working folder and HOME, the second with resume: <first session_id>.
// A local child process (the SDK's bundled claude), not an OpenShell sandbox.
// usage: node step6-resume.mjs
import { startFake, isMain } from "./step1-fake.mjs";
import { runTurn, newHome, notesServer, notesScript, FINAL } from "./step1-two-calls.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const home = newHome();
const fake = await startFake(notesScript);
const mcpServers = () => ({ notes: notesServer(() => {}) });

const first = await runTurn({ fakeUrl: fake.url, home, prompt: "FIRST-PROMPT read note n1", mcpServers: mcpServers() });
const sessionId = first.find((m) => m.type === "system" && m.subtype === "init")?.session_id;
const firstCount = fake.bodies.length;
const second = await runTurn({ fakeUrl: fake.url, home, prompt: "SECOND-PROMPT read it again", mcpServers: mcpServers(), extra: { resume: sessionId } });
fake.stop();

const secondInit = second.find((m) => m.type === "system" && m.subtype === "init");
const secondMain = fake.bodies.slice(firstCount).filter((b) => isMain(b.body))[0].body;
const text = JSON.stringify(secondMain.messages);
const out = {
  sessionId,
  secondSessionId: secondInit?.session_id,
  firstResult: first.find((m) => m.type === "result")?.result,
  secondResult: second.find((m) => m.type === "result")?.result,
  secondMainRoles: secondMain.messages.map((m) => m.role),
  carriesFirstPrompt: text.includes("FIRST-PROMPT"),
  carriesFirstToolResult: text.includes("MARKER-7421"),
  carriesFirstAnswer: text.includes(FINAL),
  carriesSecondPrompt: text.includes("SECOND-PROMPT"),
};
console.log(JSON.stringify(out, null, 1));
const pass = UUID.test(sessionId ?? "") && out.carriesFirstPrompt && out.carriesFirstAnswer && out.carriesSecondPrompt;
console.log(pass ? "PASS" : "FAIL");
process.exit(pass ? 0 : 1);
