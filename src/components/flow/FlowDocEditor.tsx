import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Save, X } from "lucide-react";
import { useUiStore } from "../../store/useUiStore";
import { hasBlockingModalOpen } from "../../utils/modalGuard";

interface FlowDocEditorProps {
  filename: string;
  initialContent: string;
  canApproveAfterSave: boolean;
  approveLabel?: string;
  onSave: (content: string, approveAfter: boolean) => Promise<void>;
  onCancel: () => void;
}

export const FlowDocEditor = React.memo(function FlowDocEditor({
  filename,
  initialContent,
  canApproveAfterSave,
  approveLabel,
  onSave,
  onCancel,
}: FlowDocEditorProps) {
  const [draft, setDraft] = useState(initialContent);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const draftRef = useRef(draft);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const isDirty = draft !== initialContent;
  const isDirtyRef = useRef(isDirty);

  draftRef.current = draft;
  isDirtyRef.current = isDirty;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setDraft(initialContent);
    draftRef.current = initialContent;
    setConfirmDiscard(false);
  }, [initialContent]);

  const requestCancel = useCallback(() => {
    if (savingRef.current) return;
    if (isDirtyRef.current) {
      setConfirmDiscard(true);
      return;
    }
    onCancel();
  }, [onCancel]);

  const handleSave = useCallback(
    async (approveAfter: boolean) => {
      if (savingRef.current) return;
      savingRef.current = true;
      if (mountedRef.current) {
        setSaving(true);
        setConfirmDiscard(false);
      }
      try {
        await onSave(draftRef.current, approveAfter);
      } finally {
        savingRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
    },
    [onSave]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.repeat || e.defaultPrevented) {
        return;
      }
      if (hasBlockingModalOpen(useUiStore.getState())) return;
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest(".xterm")) return;

      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key.toLowerCase() === "s" || e.code === "KeyS")
      ) {
        e.preventDefault();
        void handleSave(false);
        return;
      }

      if (e.key === "Escape") {
        if (savingRef.current) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (isDirtyRef.current) {
          e.preventDefault();
          e.stopPropagation();
          setConfirmDiscard((prev) => !prev);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleSave]);

  return (
    <div
      data-flow-inline-editor="true"
      data-flow-doc-saving={saving ? "true" : undefined}
      data-flow-doc-dirty={isDirty ? "true" : undefined}
      className="flex-1 min-h-0 flex flex-col overflow-hidden"
      style={{ background: "var(--stage-solid)" }}
    >
      <div
        className="px-3.5 py-2 flex items-center justify-between gap-2 flex-wrap shrink-0"
        style={{
          background: "var(--card-bg)",
          borderBottom: "1px solid var(--divider)",
        }}
      >
        <div className="flex items-center gap-2 text-xs min-w-0">
          <span
            className="font-mono-code font-bold shrink-0"
            style={{ color: "var(--accent)" }}
          >
            ✏️ {filename}
          </span>
          {isDirty && (
            <span
              className="px-1.5 py-0.5 rounded-full text-[10px] font-bold shrink-0"
              style={{
                background: "var(--warn-soft)",
                color: "var(--warn-fg)",
              }}
            >
              ● 수정됨
            </span>
          )}
          <span
            className="text-[11px] truncate"
            style={{ color: "var(--text-faint)" }}
          >
            직접 편집 중 (Ctrl+S 저장 · Esc 취소)
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave(false)}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
            style={{ color: "var(--text-primary)" }}
          >
            <Save className="w-3 h-3 shrink-0" />
            <span>저장</span>
          </button>
          {canApproveAfterSave && (
            <button
              type="button"
              disabled={saving || !draft.trim()}
              onClick={() => void handleSave(true)}
              className="jjdr-primary-btn inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40 max-w-[180px]"
            >
              <Check className="w-3 h-3 shrink-0" />
              <span className="truncate">저장 & {approveLabel || "승인"}</span>
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={requestCancel}
            className="p-1 rounded-full hover:bg-black/10 cursor-pointer disabled:opacity-40"
            style={{ color: "var(--text-muted)" }}
            title="편집 취소 (Esc)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {confirmDiscard && isDirty && (
        <div
          data-flow-feedback-open="true"
          className="px-3.5 py-2 flex items-center justify-between gap-2 text-[11px] shrink-0"
          style={{
            background: "var(--warn-soft)",
            borderBottom: "1px solid var(--warn-border)",
            color: "var(--warn-fg)",
          }}
        >
          <span className="font-semibold truncate">
            저장하지 않은 변경사항이 있습니다. 편집을 취소할까요?
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setConfirmDiscard(false);
                onCancel();
              }}
              className="px-2.5 py-0.5 rounded-full font-bold cursor-pointer"
              style={{
                background: "var(--action-soft)",
                border: "1px solid var(--action-border)",
                color: "var(--action-fg)",
              }}
            >
              변경 폐기
            </button>
            <button
              type="button"
              onClick={() => setConfirmDiscard(false)}
              className="jjdr-pill px-2.5 py-0.5 rounded-full font-semibold cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              계속 편집
            </button>
          </div>
        </div>
      )}

      <textarea
        autoFocus
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          if (confirmDiscard) setConfirmDiscard(false);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            if (!savingRef.current) {
              if (isDirtyRef.current) {
                setConfirmDiscard((prev) => !prev);
              } else {
                onCancel();
              }
            }
          }
        }}
        spellCheck={false}
        className="flex-1 w-full p-4 font-mono-code text-xs leading-relaxed resize-none outline-none"
        style={{
          background: "var(--stage-solid)",
          color: "var(--text-primary)",
        }}
      />
    </div>
  );
});
