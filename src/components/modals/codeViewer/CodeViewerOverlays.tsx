import React from "react";
import type { OutlineSymbol, SymbolMatch } from "../../../types/domain";
import type { HoverState } from "../../../hooks/useCodeViewerAnalysis";
import { SymbolPickerPopover } from "./SymbolPickerPopover";
import { CodeOutlinePopover } from "./CodeOutlinePopover";
import { SymbolHoverCard } from "./SymbolHoverCard";

interface CodeViewerOverlaysProps {
  fileName: string;
  pickerState: { token: string; matches: SymbolMatch[] } | null;
  outlineOpen: boolean;
  outlineSymbols: OutlineSymbol[];
  outlineLoading: boolean;
  hoverState: HoverState | null;
  onSelectPickerMatch: (m: SymbolMatch) => void;
  onClosePicker: () => void;
  onJumpOutlineLine: (line: number) => void;
  onCloseOutline: () => void;
  onJumpHoverDefinition: () => void;
  onFindHoverReferences: () => void;
}

export const CodeViewerOverlays = React.memo(function CodeViewerOverlays({
  fileName,
  pickerState,
  outlineOpen,
  outlineSymbols,
  outlineLoading,
  hoverState,
  onSelectPickerMatch,
  onClosePicker,
  onJumpOutlineLine,
  onCloseOutline,
  onJumpHoverDefinition,
  onFindHoverReferences,
}: CodeViewerOverlaysProps) {
  return (
    <>
      {pickerState && (
        <SymbolPickerPopover
          queryToken={pickerState.token}
          matches={pickerState.matches}
          onSelect={onSelectPickerMatch}
          onClose={onClosePicker}
        />
      )}

      {outlineOpen && (
        <CodeOutlinePopover
          fileName={fileName}
          symbols={outlineSymbols}
          loading={outlineLoading}
          onJumpLine={onJumpOutlineLine}
          onClose={onCloseOutline}
        />
      )}

      {hoverState && (
        <SymbolHoverCard
          info={hoverState.info}
          x={hoverState.x}
          y={hoverState.y}
          onJumpDefinition={onJumpHoverDefinition}
          onFindReferences={onFindHoverReferences}
        />
      )}
    </>
  );
});
