import { describe, expect, it } from "vitest";
import { classifyXtermOnData } from "./xtermAutoReplyFilter";

describe("classifyXtermOnData", () => {
  it("drops duplicate ?1004h focus reports handled by Frame::focus", () => {
    expect(classifyXtermOnData("\x1b[I")).toBe("drop_duplicate_focus");
    expect(classifyXtermOnData("\x1b[O")).toBe("drop_duplicate_focus");
    expect(classifyXtermOnData("\x1b[I\x1b[O")).toBe("drop_duplicate_focus");
  });

  it("identifies xterm.js automatic query replies for Frame::AutomaticInput routing", () => {
    const replies = [
      "\x1b[0n",
      "\x1b[1;1R",
      "\x1b[?24;80R",
      "\x1b[?1;2c",
      "\x1b[?6c",
      "\x1b[>0;276;0c",
      "\x1b[>85;95;0c",
      "\x1b[?2026;2$y",
      "\x1b[4;720;1280t",
      "\x1b[6;16;8t",
      "\x1b[8;40;120t",
      "\x1b]10;rgb:eeee/f2f2/ffff\x07",
      "\x1b]11;rgb:0e0e/1313/2222\x1b\\",
      "\x1b]12;rgb:8181/8c8c/f8f8\x07",
      "\x1bP1$r0m\x1b\\",
    ];
    for (const seq of replies) {
      expect(classifyXtermOnData(seq), `reply ${JSON.stringify(seq)}`).toBe(
        "automatic_reply"
      );
    }
  });

  it("preserves all user keystrokes, IME syllables, navigation, mouse, and pastes", () => {
    const userInputs = [
      "",
      "a",
      "한글 입력 테스트",
      "\r",
      "\x03",
      "\x1b",
      "\x1b[A",
      "\x1b[B",
      "\x1b[C",
      "\x1b[D",
      "\x1b[13;2u",
      "\x1b[200~Use skill /pr-fix\x1b[201~",
      "\x1b[<0;12;34M",
      "\x1b[<64;10;20M",
      "\x1bOP",
      "\x1b[15~",
    ];
    for (const seq of userInputs) {
      expect(classifyXtermOnData(seq), `user ${JSON.stringify(seq)}`).toBe(
        "user"
      );
    }
  });
});
