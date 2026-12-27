import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { Chat } from "./assistant/Chat";
import { Audit } from "./pages/Audit";
import { AutomationFolder } from "./pages/AutomationFolder";
import { ChangePassword } from "./pages/ChangePassword";
import { Connections } from "./pages/Connections";
import { Consent } from "./pages/Consent";
import { Custodian } from "./pages/Custodian";
import { DesktopApprove } from "./pages/DesktopApprove";
import { Identity } from "./pages/Identity";
import { Invite } from "./pages/Invite";
import { Members } from "./pages/Members";
import { FolderNoteNew, NoteEdit, NoteNew } from "./pages/NoteEdit";
import { NoteList } from "./pages/NoteList";
import { NoteView } from "./pages/NoteView";
import { Crashed, NotFound } from "./pages/NotFound";
import { Passkeys } from "./pages/Passkeys";
import { PersonalNotes } from "./pages/PersonalNotes";
import { PersonalSettings } from "./pages/PersonalSettings";
import { ScheduleAdmin } from "./pages/ScheduleAdmin";
import { ScheduleAnswer } from "./pages/ScheduleAnswer";
import { ScheduleEdit } from "./pages/ScheduleEdit";
import { Schedules } from "./pages/Schedules";
import { Search } from "./pages/Search";
import { Setup } from "./pages/Setup";
import { Home, Shell } from "./pages/Shell";
import { SignIn } from "./pages/SignIn";
import { Skills } from "./pages/Skills";
import { SkillVersion } from "./pages/SkillVersion";
import { Teams } from "./pages/Teams";
import { Transfer } from "./pages/Transfer";
import { Usage } from "./pages/Usage";
import "./styles.css";

// The server's gates do not refresh a session; Better Auth's own handler does, here.
void fetch("/api/auth/get-session", { credentials: "same-origin" }).catch(
  () => {},
);

const router = createBrowserRouter([
  { path: "/sign-in", element: <SignIn /> },
  { path: "/consent", element: <Consent /> },
  { path: "/desktop-approve", element: <DesktopApprove /> },
  { path: "/setup", element: <Setup /> },
  { path: "/invite/:id", element: <Invite /> },
  { path: "/change-password", element: <ChangePassword /> },
  {
    path: "/",
    element: <Shell />,
    // A space's pages sit under its path, so the scope is a route parameter.
    // Without this a page that throws shows React Router's own page, stack and all, and loses the navigation.
    errorElement: <Crashed />,
    children: [
      { index: true, element: <Home /> },
      ...["/org", "/teams/:teamId"].flatMap((space) => [
        { path: space, element: <NoteList /> },
        { path: `${space}/new`, element: <NoteNew /> },
        { path: `${space}/transfer`, element: <Transfer /> },
      ]),
      { path: "/notes/:id", element: <NoteView /> },
      { path: "/notes/:id/edit", element: <NoteEdit /> },
      { path: "/search", element: <Search /> },
      // One route for both, so opening a chat or starting a new one keeps the page and what is typed.
      { path: "/assistant/:chat?", element: <Chat /> },
      { path: "/scheduled", element: <Schedules /> },
      { path: "/scheduled/new", element: <ScheduleEdit /> },
      { path: "/scheduled/:id", element: <ScheduleEdit /> },
      { path: "/scheduled/answers/:run", element: <ScheduleAnswer /> },
      { path: "/scheduled/all", element: <ScheduleAdmin /> },
      { path: "/skills", element: <Skills /> },
      { path: "/skills/:name/:version", element: <SkillVersion /> },
      { path: "/members", element: <Members /> },
      { path: "/teams", element: <Teams /> },
      { path: "/audit", element: <Audit /> },
      { path: "/usage", element: <Usage /> },
      { path: "/identity", element: <Identity /> },
      { path: "/connections", element: <Connections /> },
      { path: "/passkeys", element: <Passkeys /> },
      { path: "/custodian", element: <Custodian /> },
      {
        // Setup and unlock come before any page here, so its notes are under it too.
        path: "/personal",
        element: <PersonalNotes />,
        children: [
          { index: true, element: <NoteList /> },
          { path: "new", element: <NoteNew /> },
          { path: "automation", element: <AutomationFolder /> },
          { path: "automation/new", element: <FolderNoteNew /> },
          { path: "transfer", element: <Transfer /> },
          { path: "settings", element: <PersonalSettings /> },
          { path: "notes/:id", element: <NoteView /> },
          { path: "notes/:id/edit", element: <NoteEdit /> },
        ],
      },
    ],
  },
  { path: "*", element: <NotFound /> },
]);

const root = document.getElementById("root");
if (root === null) throw new Error("no #root element");
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
