import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { autocompletion, type CompletionSource } from "@codemirror/autocomplete";
import { history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { PostgreSQL, sql } from "@codemirror/lang-sql";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";

import { t } from "@/lib/labels";

/**
 * Lightweight CodeMirror 6 editor for raw SQL mode (feature 22). Loaded
 * only inside the query-writer route chunk (auto code-splitting keeps it
 * out of the main bundle). The server-side checker remains the authority
 * on what is valid SQL; this only adds line numbers and highlighting.
 */

const editorTheme = EditorView.theme({
  "&": {
    backgroundColor: "var(--screen-deep)",
    color: "var(--ink)",
    border: "1px solid var(--line)",
    fontSize: "12.5px",
  },
  "&.cm-focused": {
    outline: "1px solid var(--ink-dim)",
  },
  ".cm-scroller": {
    fontFamily:
      "'Geist Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    lineHeight: "1.5",
    minHeight: "180px",
    maxHeight: "320px",
  },
  ".cm-content": {
    caretColor: "var(--ink-bright)",
  },
  ".cm-gutters": {
    backgroundColor: "var(--screen-soft)",
    color: "var(--ink-faint)",
    borderRight: "1px solid var(--line)",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--screen-soft)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--screen-soft)",
    color: "var(--ink)",
    border: "1px solid var(--line)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--reverse-bg)",
    color: "var(--reverse-ink)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--screen-soft)",
    color: "var(--ink)",
  },
});

const sqlHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--ink-bright)", fontWeight: "700" },
  { tag: tags.string, color: "var(--chart-2)" },
  { tag: tags.number, color: "var(--chart-1)" },
  { tag: tags.comment, color: "var(--ink-faint)" },
  { tag: tags.operator, color: "var(--ink-dim)" },
  { tag: tags.typeName, color: "var(--chart-3)" },
  { tag: tags.variableName, color: "var(--ink-bright)" },
]);

const baseExtensions = [
  lineNumbers(),
  highlightActiveLine(),
  history(),
  keymap.of(historyKeymap),
  syntaxHighlighting(sqlHighlightStyle),
  editorTheme,
];

/** Suggest the columns of the views that the query names, above the keywords. */
function columnCompletions(columnsByView: Record<string, string[]>): CompletionSource {
  return (context) => {
    const word = context.matchBefore(/\w+/);
    if (!word || context.state.sliceDoc(word.from - 1, word.from) === ":") {
      return null;
    }
    const names = new Set(context.state.doc.toString().toLowerCase().match(/\w+/g));
    const columns = Object.keys(columnsByView)
      .filter((view) => names.has(view))
      .flatMap((view) => columnsByView[view]);
    return {
      from: word.from,
      options: [...new Set(columns)].map((label) => ({ label, type: "property", boost: 1 })),
      validFor: /^\w*$/,
    };
  };
}

/** Imperative cursor helpers, used by the Query Writer cube rail. */
export interface SqlEditorHandle {
  /** Insert text at the cursor (replacing any selection) and focus the editor. */
  insertText: (text: string) => void;
  focus: () => void;
}

export interface SqlEditorProps {
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  /**
   * Column names by view. Suggests them while typing, and leaves Tab to move
   * out of the editor. Keep the object the same between renders.
   */
  completions?: Record<string, string[]>;
}

export const SqlEditor = forwardRef<SqlEditorHandle, SqlEditorProps>(
  function SqlEditor(
    {
      value,
      onChange,
      ariaLabel = t("query-writer.sql-query-editor", "SQL query editor"),
      completions,
    },
    ref,
  ) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const initialValueRef = useRef(value);
  // Text sent to the parent that has not come back as the value yet.
  const sentRef = useRef<string[]>([]);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useImperativeHandle(ref, () => ({
    insertText: (text: string) => {
      const view = viewRef.current;
      if (!view) {
        return;
      }
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        scrollIntoView: true,
      });
      view.focus();
    },
    focus: () => {
      viewRef.current?.focus();
    },
  }), []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const state = EditorState.create({
      doc: initialValueRef.current,
      extensions: [
        ...baseExtensions,
        completions
          ? [
              sql({ dialect: PostgreSQL, schema: completions, upperCaseKeywords: true }),
              PostgreSQL.language.data.of({ autocomplete: columnCompletions(completions) }),
              autocompletion({ icons: false }),
            ]
          : [sql({ dialect: PostgreSQL }), keymap.of([indentWithTab])],
        EditorView.contentAttributes.of({
          "aria-label": ariaLabel,
          spellcheck: "false",
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const text = update.state.doc.toString();
            sentRef.current.push(text);
            onChangeRef.current(text);
          }
        }),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [ariaLabel, completions]);

  // Keep the editor in step with external value changes (loading a saved
  // query or switching back to raw mode).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    // While someone types quickly, the value can be a few characters behind.
    // Putting it back would drop what they have just typed.
    const sent = sentRef.current.lastIndexOf(value);
    sentRef.current = sentRef.current.slice(sent + 1);
    if (sent === -1 && view.state.doc.toString() !== value) {
      sentRef.current = [];
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
      });
    }
  }, [value]);

    return (
      <div
        className="sql-editor"
        ref={hostRef}
        data-testid="qw-sql-editor"
      />
    );
  },
);
