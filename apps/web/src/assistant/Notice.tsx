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
import { focusOnMount } from "../pages/PersonalUnlock";
import type { AssistantInfo } from "./api";

/** Where the assistant sends what it reads from personal notes. Without `onAgree` it is shown to read again, with no buttons. */
export function Notice(props: {
  notice: NonNullable<AssistantInfo["notice"]>;
  changed?: boolean;
  /** Its heading takes the focus, where it stands in place of what was pressed. */
  focus?: boolean;
  onAgree?: (version: string) => void;
  /** The button's words, when agreeing does more. */
  agree?: string;
  onNotNow?: () => void;
}) {
  const heading = useId();
  const { notice, onAgree, onNotNow } = props;
  return (
    <section className="notice" aria-labelledby={heading}>
      <h2
        id={heading}
        tabIndex={props.focus ? -1 : undefined}
        ref={props.focus ? focusOnMount : undefined}
      >
        {NOTICE_HEADING}
      </h2>
      {props.changed && <p role="alert">{NOTICE_CHANGED}</p>}
      <p>{noticeHost(notice.host)}</p>
      <p className="operator">{noticeOperator(notice.operator)}</p>
      <p>{NOTICE_KEEP}</p>
      <p>{NOTICE_LAST}</p>
      {onAgree && (
        <div className="actions">
          <button type="button" onClick={() => onAgree(notice.version)}>
            {props.agree ?? NOTICE_AGREE}
          </button>
          {onNotNow && (
            <button type="button" className="secondary" onClick={onNotNow}>
              {NOTICE_NOT_NOW}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
