import { type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";

/** A link to a note in this app, named by the note's own title. Until the note is read, or when it cannot be, `plain`. */
export function NoteLink(props: { id: string; plain: ReactNode }) {
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    let mounted = true;
    api<{ title?: unknown }>(`/api/notes/${props.id}`).then(
      (n) => {
        if (mounted && typeof n.title === "string") setTitle(n.title);
      },
      () => {},
    );
    return () => {
      mounted = false;
    };
  }, [props.id]);
  return title === null ? (
    props.plain
  ) : (
    <Link to={`/notes/${props.id}`}>{title}</Link>
  );
}

/** For `renderAnswer`. */
export const noteLink = (id: string, plain: ReactNode) => (
  <NoteLink id={id} plain={plain} />
);
