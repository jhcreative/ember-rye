import { useState } from "react";
import { Button, TextInput, Textarea, Pointer } from "../primitives";
import { CloseIcon } from "../icons/CloseIcon";
import type { FaqBlock } from "../../lib/section/faq-block";
import {
  addQuestion,
  removeQuestion,
  moveQuestion,
  updateQuestion,
  questionPromptText,
  setQuestionPrompt,
  answerText,
  setAnswerText,
} from "../../lib/section/faq-block";

// FaqBlockEditor (BLOCKS-09) — an ACCORDION of question/answer entries (John, 2026-07-03).
// Each row collapses to its question line + the arrange controls, so the block reads as a
// scannable, reorderable LIST rather than a wall of forms; expanding one reveals its Q/A
// form (accordion — opening one collapses the rest). Adding a question opens it. Same
// collapse vocabulary (the rotating Pointer) as the published disclosure — the editor reads
// as the thing it ships. Answers are real Paragraph[] (bold/link + inline citations via the
// SectionEditor surface).
export function FaqBlockEditor({
  block,
  onChange,
}: {
  block: FaqBlock;
  onChange: (block: FaqBlock) => void;
}) {
  const questions = block.questions ?? [];
  // Which row is expanded (-1 = all collapsed).
  const [openIndex, setOpenIndex] = useState(-1);

  function toggle(i: number) {
    setOpenIndex((cur) => (cur === i ? -1 : i));
  }
  function addAndOpen() {
    onChange(addQuestion(block));
    setOpenIndex(questions.length); // the new row's index
  }

  return (
    <div className="tlr-faq-editor">
      <TextInput
        label="FAQ Label"
        required
        value={block.title ?? ""}
        onChange={(next) => onChange({ ...block, title: next })}
        placeholder="Frequently Asked Questions"
      />
      {questions.map((q, i) => {
        const open = openIndex === i;
        return (
          <div key={i} className="tlr-faq-editor-item" data-open={open || undefined}>
            <div className="tlr-faq-editor-item-head">
              <button
                type="button"
                className="tlr-faq-editor-toggle"
                aria-expanded={open}
                onClick={() => toggle(i)}
              >
                <span className="tlr-faq-editor-num" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="tlr-faq-editor-summary">
                  {questionPromptText(q).trim() || "New question"}
                </span>
                <Pointer
                  direction={open ? "up" : "down"}
                  className="tlr-faq-editor-caret"
                />
              </button>
              <div className="tlr-faq-editor-arrange" role="group" aria-label="Arrange question">
                <Button
                  variant="icon"
                  label="Move question up"
                  disabled={i === 0}
                  icon={<Pointer direction="up" />}
                  onClick={() => onChange(moveQuestion(block, i, "up"))}
                />
                <Button
                  variant="icon"
                  label="Move question down"
                  disabled={i === questions.length - 1}
                  icon={<Pointer direction="down" />}
                  onClick={() => onChange(moveQuestion(block, i, "down"))}
                />
                <Button
                  variant="icon"
                  label="Remove question"
                  icon={<CloseIcon />}
                  onClick={() => {
                    onChange(removeQuestion(block, i));
                    setOpenIndex(-1);
                  }}
                  className="tlr-faq-editor-remove"
                />
              </div>
            </div>
            {/* Grid-rows collapse (0fr↔1fr) so the row UNFURLS with the same motion as the
                published disclosure. Always in the DOM; `inert` when collapsed so a hidden
                field is never a tab stop (John, 2026-07-03). */}
            <div className="tlr-faq-editor-collapse" data-open={open || undefined}>
              <div className="tlr-faq-editor-item-body" inert={!open || undefined}>
                <TextInput
                  label="Question"
                  value={questionPromptText(q)}
                  onChange={(next) => onChange(updateQuestion(block, i, setQuestionPrompt(q, next)))}
                  placeholder="What’s your return policy?"
                />
                <Textarea
                  id={`tlr-faq-answer-${i}`}
                  label="Answer"
                  value={answerText(q)}
                  onChange={(next) => onChange(updateQuestion(block, i, setAnswerText(q, next)))}
                  placeholder="Write the answer. Leave a blank line between paragraphs."
                  rows={4}
                />
              </div>
            </div>
          </div>
        );
      })}
      <Button variant="text" className="tlr-add-item" onClick={addAndOpen}>
        Add question
      </Button>
    </div>
  );
}
