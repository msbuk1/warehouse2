import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/labels";

import type { LiveTurn } from "./use-chat-turn";

/**
 * The ask box under the thread: Send while idle, Stop while a turn
 * streams, and a Retry that reuses the failed message's own
 * Idempotency-Key. Enter sends; Shift+Enter makes a new line.
 */
export function Composer({
  live,
  disabled,
  onSend,
  onStop,
  onRetry,
}: {
  live: LiveTurn;
  disabled: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  onRetry: () => void;
}) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const streaming = live.status === "streaming";
  const failed = live.status === "error";

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const message = text.trim();
    if (!message || streaming || disabled) return;
    setText("");
    onSend(message);
    inputRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form className="assistant-composer" onSubmit={submit}>
      <label className="sr-only" htmlFor="assistant-input">
        {t("assistant.ask-the-assistant", "Ask the assistant")}
      </label>
      <textarea
        id="assistant-input"
        ref={inputRef}
        className="assistant-composer-input"
        rows={2}
        value={text}
        placeholder={t(
          "assistant.ask-about-your-data",
          "Ask about your data…",
        )}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        disabled={disabled || streaming}
      />
      <div className="assistant-composer-actions">
        {streaming ? (
          <Button type="button" variant="danger" onClick={onStop}>
            {t("assistant.action-stop", "Stop")}
          </Button>
        ) : (
          <Button
            type="submit"
            variant="primary"
            disabled={disabled || text.trim().length === 0}
          >
            {t("assistant.action-send", "Send")}
          </Button>
        )}
        {failed && live.status === "error" && live.retryable ? (
          <Button type="button" variant="secondary" onClick={onRetry}>
            {t("common.retry", "Retry")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
