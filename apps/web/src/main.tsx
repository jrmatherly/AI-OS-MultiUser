import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { ChangePassword } from "./pages/ChangePassword";
import { Invite } from "./pages/Invite";
import { NoteEdit, NoteNew } from "./pages/NoteEdit";
import { NoteList } from "./pages/NoteList";
import { NoteView } from "./pages/NoteView";
import { Crashed, NotFound } from "./pages/NotFound";
import { Search } from "./pages/Search";
import { Setup } from "./pages/Setup";
import { Home, Shell } from "./pages/Shell";
import { SignIn } from "./pages/SignIn";
import { Transfer } from "./pages/Transfer";
import "./styles.css";

// The server's gates do not refresh a session; Better Auth's own handler does, here.
void fetch("/api/auth/get-session", { credentials: "same-origin" }).catch(
  () => {},
);

const router = createBrowserRouter([
  { path: "/sign-in", element: <SignIn /> },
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
