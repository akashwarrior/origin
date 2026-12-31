'use client';

import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import {
  Annotation,
  Compartment,
  EditorState,
  Transaction,
} from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import {
  HighlightStyle,
  LanguageDescription,
  syntaxHighlighting,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { tags } from '@lezer/highlight';

/** Colors come from the theme's chart and base tokens, so the editor follows light and dark themes. */
const highlight = HighlightStyle.define([
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.operatorKeyword,
      tags.modifier,
    ],
    color: 'var(--chart-4)',
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp],
    color: 'var(--chart-2)',
  },
  {
    tag: [tags.number, tags.bool, tags.null, tags.atom],
    color: 'var(--chart-3)',
  },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: 'var(--muted-foreground)',
    fontStyle: 'italic',
  },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: 'var(--chart-1)',
  },
  {
    tag: [tags.typeName, tags.className, tags.namespace, tags.tagName],
    color: 'var(--primary)',
  },
  { tag: [tags.propertyName, tags.attributeName], color: 'var(--chart-5)' },
  { tag: [tags.heading], fontWeight: '600', color: 'var(--chart-4)' },
  {
    tag: [tags.link, tags.url],
    color: 'var(--chart-1)',
    textDecoration: 'underline',
  },
  { tag: tags.invalid, color: 'var(--destructive)' },
]);

const theme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '13px',
    backgroundColor: 'var(--background)',
    color: 'var(--foreground)',
  },
  '.cm-scroller': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    lineHeight: '1.6',
  },
  '.cm-content': { caretColor: 'var(--foreground)', padding: '8px 0' },
  '.cm-gutters': {
    backgroundColor: 'var(--background)',
    color: 'var(--muted-foreground)',
    border: 'none',
    paddingLeft: '8px',
  },
  '.cm-activeLine': {
    backgroundColor: 'color-mix(in oklab, var(--muted) 55%, transparent)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--foreground)',
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection':
    {
      backgroundColor: 'var(--selection) !important',
    },
  '.cm-cursor': { borderLeftColor: 'var(--foreground)' },
  '.cm-matchingBracket': {
    backgroundColor: 'var(--accent)',
    outline: '1px solid var(--border)',
  },
  '.cm-foldGutter span': { color: 'var(--muted-foreground)' },
  '.cm-panels': {
    backgroundColor: 'var(--popover)',
    color: 'var(--popover-foreground)',
    borderColor: 'var(--border)',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--popover)',
    color: 'var(--popover-foreground)',
    border: '1px solid var(--border)',
  },
  '&.cm-focused': { outline: 'none' },
});

const externalChange = Annotation.define<boolean>();

export function CodeEditor({
  path,
  value,
  lineBreak,
  reveal,
  onChange,
  onSave,
}: {
  path: string;
  value: string;
  lineBreak: string;
  /** Scroll to and select this line once loaded. */
  reveal?: { line: number };
  onChange: (value: string) => void;
  onSave: (value: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorView | null>(null);
  // CodeMirror stores lines without their separators. Serialize edits using the file's convention.
  const callbacks = useRef({ onChange, onSave, lineBreak });
  useEffect(() => {
    callbacks.current = { onChange, onSave, lineBreak };
  });

  useEffect(() => {
    let disposed = false;
    const language = new Compartment();
    const serialize = (state: EditorState) =>
      state.doc.sliceString(0, undefined, callbacks.current.lineBreak);
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          keymap.of([
            indentWithTab,
            {
              key: 'Mod-s',
              preventDefault: true,
              run: target => (
                callbacks.current.onSave(serialize(target.state)),
                true
              ),
            },
          ]),
          language.of([]),
          syntaxHighlighting(highlight),
          theme,
          EditorView.updateListener.of(update => {
            if (
              update.docChanged &&
              !update.transactions.some(tr => tr.annotation(externalChange))
            ) {
              callbacks.current.onChange(serialize(update.state));
            }
          }),
        ],
      }),
    });
    editorRef.current = editor;
    const description = LanguageDescription.matchFilename(
      languages,
      path.split('/').pop() ?? path,
    );
    void description?.load().then(support => {
      if (!disposed) {
        editor.dispatch({ effects: language.reconfigure(support) });
      }
    });
    return () => {
      disposed = true;
      editorRef.current = null;
      editor.destroy();
    };
    // The editor is created once per file. Refreshes are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    const editor = editorRef.current;
    if (
      !editor ||
      editor.state.doc.toString() === value.replace(/\r\n?/g, '\n')
    ) {
      return;
    }
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: value },
      annotations: [
        externalChange.of(true),
        Transaction.addToHistory.of(false),
      ],
    });
  }, [value]);

  useEffect(() => {
    const editor = editorRef.current;
    const line = reveal?.line;
    if (!editor || !line || line < 1 || line > editor.state.doc.lines) {
      return;
    }
    const target = editor.state.doc.line(line);
    editor.dispatch({
      selection: { anchor: target.from, head: target.to },
      effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
    });
  }, [path, reveal]);

  return <div ref={host} className="h-full min-h-0 overflow-hidden" />;
}
