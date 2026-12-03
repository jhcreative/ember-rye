import "./text-block-editors.scss";
import { useId } from "react";
import { TextInput, Textarea } from "../primitives";
import { codeSampleName } from "../../lib/code-sample-render";
import {
  MAX_CODE_CAPTION_LEN,
  MAX_CODE_LANGUAGE_LEN,
  MAX_CODE_SAMPLE_LEN,
  type CodeSampleBlock,
} from "../../lib/section/code-sample";

// CodeSampleBlockEditor (BACKLOG-0417) — code shown as text. A live PREVIEW in the published
// classes (PQ-23): the sample in its monospace face, scrolling sideways inside its own box
// exactly as it will on the page, the language label and the caption present only when set.
// Below it, the three fields: the code (a monospace textarea, spellcheck off, cut at the
// backend's bound), the language label and the caption. Tab moves focus out of the code field
// as in every other field (keyboard parity, PQ-10): a sample is pasted, not typed in place.
export function CodeSampleBlockEditor({
  block,
  onChange,
}: {
  block: CodeSampleBlock;
  onChange: (block: CodeSampleBlock) => void;
}) {
  const uid = useId();
  const code = block.code ?? "";
  const language = block.language ?? "";
  const caption = block.caption ?? "";
  return (
    <div className="tlr-code-sample-editor">
      <figure className="tlr-code-sample tlr-code-sample-preview">
        {language.trim() ? <span className="tlr-code-sample-lang">{language.trim()}</span> : null}
        {code.trim() ? (
          <pre
            className="tlr-code-sample-pre"
            tabIndex={0}
            role="region"
            aria-label={`${codeSampleName(block)} (preview)`}
          >
            <code>{code}</code>
          </pre>
        ) : (
          <p className="tlr-code-sample-placeholder">Your code will appear here, exactly as typed.</p>
        )}
        {caption.trim() ? (
          <figcaption className="tlr-code-sample-caption">{caption.trim()}</figcaption>
        ) : null}
      </figure>
      <Textarea
        id={`${uid}-code`}
        label="Code"
        value={code}
        onChange={(next) => onChange({ ...block, code: next })}
        placeholder="Paste the code to show…"
        rows={8}
        mono
        maxLength={MAX_CODE_SAMPLE_LEN}
      />
      <div className="tlr-code-sample-editor-labels">
        <TextInput
          id={`${uid}-language`}
          label="Language"
          value={language}
          onChange={(next) => onChange({ ...block, language: next || null })}
          placeholder="TypeScript"
          maxLength={MAX_CODE_LANGUAGE_LEN}
        />
        <TextInput
          id={`${uid}-caption`}
          label="Caption"
          value={caption}
          onChange={(next) => onChange({ ...block, caption: next || null })}
          placeholder="What the sample shows"
          maxLength={MAX_CODE_CAPTION_LEN}
        />
      </div>
    </div>
  );
}
