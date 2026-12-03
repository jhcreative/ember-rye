import { describe, it, expect } from "vitest";

import {
  emptyFaqBlock,
  emptyQuestion,
  addQuestion,
  removeQuestion,
  moveQuestion,
  updateQuestion,
  questionPromptText,
  setQuestionPrompt,
  answerText,
  setAnswerText,
} from "./faq-block";

describe("faq-block model (BLOCKS-09)", () => {
  it("prompt round-trips text ↔ PlainInline[]", () => {
    const q = setQuestionPrompt(emptyQuestion(), "How long?");
    expect(q.prompt).toEqual([{ text: "How long?" }]);
    expect(questionPromptText(q)).toBe("How long?");
    expect(setQuestionPrompt(q, "").prompt).toEqual([]); // empty prompt clears
  });

  it("answer maps blank-line-separated text to Paragraph[] and back", () => {
    const q = setAnswerText(emptyQuestion(), "First para.\n\nSecond para.");
    expect(q.answer).toEqual([
      { type: "p", inlines: [{ type: "text", text: "First para." }] },
      { type: "p", inlines: [{ type: "text", text: "Second para." }] },
    ]);
    expect(answerText(q)).toBe("First para.\n\nSecond para.");
  });

  it("answer round-trips a trailing blank line (no eaten keystroke)", () => {
    // Typing a blank line after a paragraph must survive the parse→serialize cycle.
    expect(answerText(setAnswerText(emptyQuestion(), "a\n\n"))).toBe("a\n\n");
  });

  it("empty answer is [] (not a stray empty paragraph)", () => {
    expect(setAnswerText(emptyQuestion(), "").answer).toEqual([]);
  });

  it("add / remove / move / update questions", () => {
    let b = emptyFaqBlock();
    b = addQuestion(addQuestion(b));
    b = updateQuestion(b, 0, setQuestionPrompt(b.questions![0], "Q1"));
    b = updateQuestion(b, 1, setQuestionPrompt(b.questions![1], "Q2"));
    expect(b.questions!.map((q) => questionPromptText(q))).toEqual(["Q1", "Q2"]);

    b = moveQuestion(b, 0, "down");
    expect(b.questions!.map((q) => questionPromptText(q))).toEqual(["Q2", "Q1"]);

    b = removeQuestion(b, 0);
    expect(b.questions!.map((q) => questionPromptText(q))).toEqual(["Q1"]);
  });
});
