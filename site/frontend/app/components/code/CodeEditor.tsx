import { useEffect, useRef } from "react";

import { EchoGuard } from "./code-echo";
import styles from "./CodeEditor.module.scss";

// CodeEditor — the reusable Monaco editor piece (ported from the Svelte S2-CMS-04b
// three-pane editor). Monaco brings line numbers, syntax highlighting, and word-wrap
// natively, so this replaces the placeholder `<Textarea mono>` buffers. It is a leaf:
// one editor + one model per instance (the Code tab mounts three, one per language).
//
// Monaco is dynamic-imported on mount — its ~700KB core code-splits into an
// editor-only chunk and never reaches the public site bundle (admin tool only).
//
// v0 worker story (parity with Svelte): an EMPTY blob worker. Monaco expects worker
// script URLs we don't host; the blob satisfies the contract so it doesn't 404.
// Syntax highlighting + bracket matching come from Monaco's built-in tokenizers with
// no language worker. A real worker (IntelliSense/diagnostics) is a later sprint.

export type CodeLanguage = "html" | "scss" | "javascript";

interface CodeEditorProps {
  value: string;
  language: CodeLanguage;
  onChange: (next: string) => void;
  /** Cmd/Ctrl+S inside the editor — wired to the page save (default browser "save as" is suppressed). */
  onSave?: () => void;
  ariaLabel?: string;
  /** BACKLOG-0437: Monaco's content height, on mount and whenever it changes (per line, not per
   *  character). An inline editor grows its box from it; a full-height one ignores it. */
  onContentHeight?: (px: number) => void;
  /** BACKLOG-0437: put the caret here and focus the editor (a new Code block's starter puts it
   *  on the blank line inside the HTML container), when the editor is built or when the prop
   *  arrives on a live one. Applied once; `onCaretApplied` tells the owner to stop passing it. */
  caretAt?: { lineNumber: number; column: number };
  onCaretApplied?: () => void;
}

// Set once per page load, before the first editor is created.
let monacoEnvSet = false;

export function CodeEditor({
  value,
  language,
  onChange,
  onSave,
  ariaLabel,
  onContentHeight,
  caretAt,
  onCaretApplied,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  // Loosely typed so a static type import never force-bundles the Monaco module.
  const editorRef = useRef<{ getValue(): string; setValue(v: string): void } | null>(null);

  // The create effect binds listeners ONCE; they must read the latest value/callbacks,
  // so route them through refs (the buffer value is also seeded from a ref to avoid a
  // re-create when the parent re-renders with the same content).
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onContentHeightRef = useRef(onContentHeight);
  onContentHeightRef.current = onContentHeight;
  const caretAtRef = useRef(caretAt);
  caretAtRef.current = caretAt;
  // Set when a caret request is taken; cleared once the owner stops passing it, so the next
  // request (another block inserted into this slot) is taken too.
  const caretTaken = useRef(false);
  if (!caretAt) caretTaken.current = false;
  const placeCaret = useRef<(() => void) | null>(null);
  const onCaretAppliedRef = useRef(onCaretApplied);
  onCaretAppliedRef.current = onCaretApplied;
  const echoes = useRef(new EchoGuard());

  useEffect(() => {
    let cancelled = false;
    const disposers: Array<() => void> = [];
    // The narrow layout reuses this instance for another language (0437 review L-3): what the
    // last buffer emitted says nothing about this one.
    echoes.current = new EchoGuard();

    void (async () => {
      if (typeof window === "undefined") return; // never instantiate on the server
      if (!monacoEnvSet) {
        (window as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
          getWorker() {
            return new Worker(
              URL.createObjectURL(new Blob([""], { type: "application/javascript" })),
            );
          },
        };
        monacoEnvSet = true;
      }

      const monaco = await import("monaco-editor/editor/editor.api");
      if (cancelled || !hostRef.current) return;

      const model = monaco.editor.createModel(valueRef.current, language);
      const editor = monaco.editor.create(hostRef.current, {
        model,
        theme: "vs",
        minimap: { enabled: false },
        fontSize: 13,
        lineHeight: 22,
        wordWrap: "on",
        scrollBeyondLastLine: false,
        // BACKLOG-0437 AC-3: the wheel over an editor with nothing (left) to scroll scrolls the
        // PAGE. Monaco's default swallows every wheel event over its box, so an empty Code block
        // under the pointer stopped the page dead. With this off, Monaco takes the wheel only
        // while it can still scroll in that direction, then hands the rest to the page.
        scrollbar: { alwaysConsumeMouseWheel: false },
        automaticLayout: true, // relayouts when the DragHandle resizes the column
        // Tighten the line-number gutter (John, 2026-07-03): no glyph margin, room for only
        // 3 digits, and minimal padding on each side of the numbers.
        glyphMargin: false,
        lineNumbersMinChars: 3,
        lineDecorationsWidth: 4,
        folding: false,
        ariaLabel,
      });
      editorRef.current = editor;

      const sub = editor.onDidChangeModelContent(() => {
        const next = editor.getValue();
        echoes.current.emitted(next);
        onChangeRef.current(next);
      });
      // Fires when the content HEIGHT changes (a line added, removed or re-wrapped), not on every
      // character, so a growing box resizes once per line (AC-2: no jump per keystroke).
      const sized = editor.onDidContentSizeChange((e) => {
        if (e.contentHeightChanged) onContentHeightRef.current?.(e.contentHeight);
      });
      onContentHeightRef.current?.(editor.getContentHeight());
      // Once (0437 review M-1): the narrow layout rebuilds this same instance for each language
      // tab, and a caret re-applied there put HTML's 2:3 into SCSS and stole focus (on a phone,
      // the keyboard opened on every tab switch).
      //
      // Deferred a task (found on the Tier 3 instance): the block is inserted from the add panel,
      // a modal <dialog>. In the commit that inserts it the page behind the dialog is still inert,
      // so a focus() then is refused, and the dialog's close hands focus back to its "+ Panel"
      // opener. After this commit's effects the dialog is closed and the focus sticks.
      placeCaret.current = () => {
        const caret = caretAtRef.current;
        if (!caret || caretTaken.current) return;
        caretTaken.current = true;
        window.setTimeout(() => {
          // Torn down in the gap (Cesar L-3): give the request back, so the next instance takes it.
          if (cancelled) return void (caretTaken.current = false);
          editor.setPosition(caret);
          editor.revealPositionInCenterIfOutsideViewport(caret);
          editor.focus();
          onCaretAppliedRef.current?.();
        }, 0);
      };
      placeCaret.current();
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        onSaveRef.current?.();
      });

      disposers.push(
        () => sub.dispose(),
        () => sized.dispose(),
        () => (placeCaret.current = null),
        () => model.dispose(),
        () => editor.dispose(),
      );
    })();

    return () => {
      cancelled = true;
      disposers.forEach((d) => d());
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Monaco is built once per language; ariaLabel is read at creation, and value/onChange/onSave flow through refs
  }, [language]);

  // A caret asked of a LIVE editor (0437, Tier 3): the stack keys blocks by index, so a block
  // inserted above an existing Code block arrives in that block's editor, already built.
  const caretLine = caretAt?.lineNumber;
  const caretColumn = caretAt?.column;
  useEffect(() => {
    placeCaret.current?.();
  }, [caretLine, caretColumn]);

  // Reconcile an EXTERNAL value change (session-draft restore, form.reset) without
  // clobbering the caret on the keystroke round-trip. Differing from Monaco's text is not
  // enough (0412): a LATE echo of an earlier keystroke differs too, and writing it back reset
  // the caret mid-word. The guard tells an echo from a real change (code-echo.ts).
  useEffect(() => {
    const editor = editorRef.current;
    if (editor && echoes.current.shouldApply(value, editor.getValue())) {
      editor.setValue(value);
    }
  }, [value]);

  return <div ref={hostRef} className={styles.host} />;
}
