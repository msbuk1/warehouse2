import { useEffect, useRef } from "react";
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
  keymap.of([indentWithTab, ...historyKeymap]),
  sql({ dialect: PostgreSQL }),
  syntaxHighlighting(sqlHighlightStyle),
  editorTheme,
];

export interface SqlEditorProps {
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
}

export function SqlEditor({
  value,
  onChange,
  ariaLabel = "SQL query editor",
}: SqlEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const initialValueRef = useRef(value);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const state = EditorState.create({
      doc: initialValueRef.current,
      extensions: [
        ...baseExtensions,
        EditorView.contentAttributes.of({
          "aria-label": ariaLabel,
          spellcheck: "false",
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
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
  }, [ariaLabel]);

  // Keep the editor in step with external value changes (loading a saved
  // query or switching back to raw mode).
  useEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== value) {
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
}
