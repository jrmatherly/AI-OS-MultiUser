import { Link } from "react-router";

export function NotFound() {
  return (
    <main className="narrow">
      <h1>Not found</h1>
      <p>There is nothing at this address.</p>
      <Link to="/">Go to the start page</Link>
    </main>
  );
}

export function Crashed() {
  return (
    <main className="narrow">
      <h1>Something went wrong</h1>
      <p role="alert">This page could not be shown.</p>
      <a href="/">Go to the start page</a>
    </main>
  );
}
