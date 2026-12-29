import { describe, expect, it } from "vitest";
import {
  classifyXtermOnData,
  isUnpressedMouseHoverSequence,
} from "./xtermAutoReplyFilter";

describe("classifyXtermOnData", () => {
  it("drops duplicate ?1004h focus reports handled by Frame::focus", () => {
    expect(classifyXtermOnData("\x1b[I")).toBe("drop_duplicate_focus");
    expect(classifyXtermOnData("\x1b[O")).toBe("drop_duplicate_focus");
    expect(classifyXtermOnData("\x1b[I\x1b[O")).toBe("drop_duplicate_focus");
  });

  it("drops unpressed ?1003h mouse hover motion sequences in SGR and X10 formats", () => {
    const hoverSequences = [
      "\x1b[<35;10;20M",
      "\x1b[<39;10;20M", // Shift + hover
      "\x1b[<43;10;20M", // Alt + hover
      "\x1b[<51;10;20M", // Ctrl + hover
      "\x1b[<63;10;20M", // Shift+Alt+Ctrl + hover
      "\x1b[<35;10;20M\x1b[<35;11;20M", // concatenated SGR hover moves
      "\x1b[MC!!", // X10 cb=35 (35+32=67='C')
      "\x1b[MG!!", // X10 cb=39 (39+32=71='G')
    ];
    for (const seq of hoverSequences) {
      expect(isUnpressedMouseHoverSequence(seq), JSON.stringify(seq)).toBe(true);
      expect(classifyXtermOnData(seq), JSON.stringify(seq)).toBe("drop_mouse_hover");
    }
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

  it("preserves all user keystrokes, IME syllables, navigation, clicks, drags, wheel, and pastes", () => {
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
      "\x1b[<0;12;34M", // left click press
      "\x1b[<0;12;34m", // left click release
      "\x1b[<35;10;20m", // release suffix must not be dropped
      "\x1b[<32;12;34M", // left-button drag
      "\x1b[<33;12;34M", // middle-button drag
      "\x1b[<34;12;34M", // right-button drag
      "\x1b[<64;10;20M", // wheel up
      "\x1b[<65;10;20M", // wheel down
      "\x1b[M@!!", // X10 left-button drag (cb=32)
      "\x1b[<35;10;20Ma", // mixed hover + keystroke
      "\x1bOP",
      "\x1b[15~",
    ];
    for (const seq of userInputs) {
      expect(isUnpressedMouseHoverSequence(seq), `not hover ${JSON.stringify(seq)}`).toBe(false);
      expect(classifyXtermOnData(seq), `user ${JSON.stringify(seq)}`).toBe(
        "user"
      );
    }
  });
});
