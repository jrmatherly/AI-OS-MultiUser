import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { ChangePassword } from "./pages/ChangePassword";
import { Invite } from "./pages/Invite";
import { NotFound } from "./pages/NotFound";
import { Setup } from "./pages/Setup";
import { Home, Shell } from "./pages/Shell";
import { SignIn } from "./pages/SignIn";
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
    children: [{ index: true, element: <Home /> }],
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
