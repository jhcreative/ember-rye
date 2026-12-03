import { describe, it, expect } from "vitest";

import { parseYoutubeId } from "./youtube";

// The mirror of the backend parse corpus (tests/test_blocks.py). Both sides must accept
// and refuse the SAME set — this test is the client half of that lockstep (BLOCKS-12 AC-1).
const ID = "dQw4w9WgXcQ";

describe("parseYoutubeId (BLOCKS-12) — accepts every YouTube form → 11-char id", () => {
  const accepted: [string, string][] = [
    ["bare id", ID],
    ["watch www", `https://www.youtube.com/watch?v=${ID}`],
    ["watch http", `http://youtube.com/watch?v=${ID}`],
    ["watch m.", `https://m.youtube.com/watch?v=${ID}`],
    ["watch + t param", `https://www.youtube.com/watch?v=${ID}&t=42s`],
    ["watch v not first", `https://www.youtube.com/watch?list=PL1&v=${ID}`],
    ["youtu.be", `https://youtu.be/${ID}`],
    ["youtu.be no scheme", `youtu.be/${ID}`],
    ["youtu.be + query", `https://youtu.be/${ID}?t=42`],
    ["embed", `https://www.youtube.com/embed/${ID}`],
    ["nocookie embed", `https://www.youtube-nocookie.com/embed/${ID}?autoplay=1`],
    ["shorts", `https://www.youtube.com/shorts/${ID}`],
    ["/v/", `https://www.youtube.com/v/${ID}`],
    ["/live/", `https://www.youtube.com/live/${ID}`],
    ["surrounding whitespace", `  https://youtu.be/${ID}  `],
  ];
  for (const [name, url] of accepted) {
    it(name, () => expect(parseYoutubeId(url)).toBe(ID));
  }
});

describe("parseYoutubeId (BLOCKS-12) — refuses non-YouTube + malformed → null", () => {
  const refused: [string, string | null | undefined][] = [
    ["null", null],
    ["undefined", undefined],
    ["empty", ""],
    ["whitespace", "   "],
    ["vimeo host", "https://vimeo.com/123456789"],
    ["right shape wrong host", `https://example.com/watch?v=${ID}`],
    ["short id", "https://youtube.com/watch?v=short"],
    ["watch no v", "https://youtube.com/watch"],
    ["no id anywhere", "https://youtube.com/"],
    ["javascript url", "javascript:alert(1)"],
    ["not a url", "not a url at all"],
  ];
  for (const [name, url] of refused) {
    it(name, () => expect(parseYoutubeId(url)).toBeNull());
  }
});
