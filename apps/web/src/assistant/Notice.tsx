import { useId } from "react";
import {
  NOTICE_AGREE,
  NOTICE_CHANGED,
  NOTICE_HEADING,
  NOTICE_KEEP,
  NOTICE_LAST,
  NOTICE_NOT_NOW,
  noticeHost,
  noticeOperator,
} from "../copy";
import type { AssistantInfo } from "./api";

/** Where the assistant sends what it reads from personal notes. Without `onAgree` it is shown to read again, with no buttons. */
export function Notice(props: {
  notice: NonNullable<AssistantInfo["notice"]>;
  changed?: boolean;
  onAgree?: (version: string) => void;
  onNotNow?: () => void;
}) {
  const heading = useId();
  const { notice, onAgree, onNotNow } = props;
  return (
    <section className="notice" aria-labelledby={heading}>
      <h2 id={heading}>{NOTICE_HEADING}</h2>
      {props.changed && <p role="alert">{NOTICE_CHANGED}</p>}
      <p>{noticeHost(notice.host)}</p>
      <p className="operator">{noticeOperator(notice.operator)}</p>
      <p>{NOTICE_KEEP}</p>
      <p>{NOTICE_LAST}</p>
      {onAgree && (
        <div className="actions">
          <button type="button" onClick={() => onAgree(notice.version)}>
            {NOTICE_AGREE}
          </button>
          <button type="button" className="secondary" onClick={onNotNow}>
            {NOTICE_NOT_NOW}
          </button>
        </div>
      )}
    </section>
  );
}
