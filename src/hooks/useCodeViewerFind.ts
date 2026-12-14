import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { buildCodeFindRegex } from "../utils/codeLineHighlights";

const EMPTY_MATCH_INDICES: number[] = [];
const EMPTY_MATCH_SET = new Set<number>();

export function useCodeViewerFind(
  lines: string[],
  onScrollToIndex: (index: number) => void
) {
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCase, setFindCase] = useState(false);
  const [findWord, setFindWord] = useState(false);
  const [findRegexMode, setFindRegexMode] = useState(false);
  const [findCursor, setFindCursor] = useState(0);

  const deferredFindQuery = useDeferredValue(findQuery);
  const { regex: findRegex, error: findRegexError } = useMemo(
    () =>
      findOpen
        ? buildCodeFindRegex(deferredFindQuery, {
            useRegex: findRegexMode,
            caseSensitive: findCase,
            wholeWord: findWord,
          })
        : { regex: null, error: null },
    [findOpen, deferredFindQuery, findRegexMode, findCase, findWord]
  );

  const matchLineIndices = useMemo(() => {
    if (!findOpen || !findRegex || lines.length === 0) return EMPTY_MATCH_INDICES;
    const out: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      findRegex.lastIndex = 0;
      if (findRegex.test(lines[i])) out.push(i);
    }
    return out;
  }, [findOpen, lines, findRegex]);

  const matchLineSet = useMemo(
    () => (matchLineIndices.length === 0 ? EMPTY_MATCH_SET : new Set(matchLineIndices)),
    [matchLineIndices]
  );
  const activeMatchLine =
    matchLineIndices.length > 0
      ? matchLineIndices[findCursor % matchLineIndices.length]
      : -1;

  useEffect(() => {
    if (!findOpen) return;
    setFindCursor(0);
    if (matchLineIndices.length > 0) {
      onScrollToIndex(matchLineIndices[0]);
    }
  }, [findOpen, deferredFindQuery, matchLineIndices, onScrollToIndex]);

  const handleCloseFind = useCallback(() => setFindOpen(false), []);
  const handleToggleFindCase = useCallback(() => setFindCase((v) => !v), []);
  const handleToggleFindWord = useCallback(() => setFindWord((v) => !v), []);
  const handleToggleFindRegex = useCallback(() => setFindRegexMode((v) => !v), []);
  const handleFindJump = useCallback(
    (delta: number) => {
      if (matchLineIndices.length === 0) return;
      setFindCursor((prev) => {
        const next = (prev + delta + matchLineIndices.length) % matchLineIndices.length;
        onScrollToIndex(matchLineIndices[next]);
        return next;
      });
    },
    [matchLineIndices, onScrollToIndex]
  );

  const resetFind = useCallback(() => {
    setFindOpen(false);
    setFindQuery("");
    setFindCursor(0);
  }, []);

  return {
    findOpen,
    setFindOpen,
    findQuery,
    setFindQuery,
    findCase,
    findWord,
    findRegexMode,
    findCursor,
    findRegex,
    findRegexError,
    matchLineIndices,
    matchLineSet,
    activeMatchLine,
    handleCloseFind,
    handleToggleFindCase,
    handleToggleFindWord,
    handleToggleFindRegex,
    handleFindJump,
    resetFind,
  };
}
