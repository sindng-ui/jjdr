import React, { useCallback } from "react";
import { Plus, Sparkles, Trash2 } from "lucide-react";
import type { AppSettings, PromptPreset } from "../../../types/domain";

interface PromptPresetsSettingsSectionProps {
  draft: AppSettings;
  onChangeDraft: (updater: (prev: AppSettings) => AppSettings) => void;
  showTopDivider?: boolean;
}

export const PromptPresetsSettingsSection = React.memo(
  function PromptPresetsSettingsSection({
    draft,
    onChangeDraft,
    showTopDivider = false,
  }: PromptPresetsSettingsSectionProps) {
    const presets: PromptPreset[] = draft.prompt_presets ?? [];

    const handleAddPreset = useCallback(() => {
      const next: PromptPreset = {
        id: `preset-${Date.now().toString(36)}-${Math.random()
          .toString(36)
          .slice(2, 6)}`,
        label: "",
        prompt: "",
      };
      onChangeDraft((prev) => ({
        ...prev,
        prompt_presets: [...(prev.prompt_presets ?? []), next],
      }));
    }, [onChangeDraft]);

    const handleUpdatePreset = useCallback(
      (id: string, field: "label" | "prompt", value: string) => {
        onChangeDraft((prev) => ({
          ...prev,
          prompt_presets: (prev.prompt_presets ?? []).map((p) =>
            p.id === id ? { ...p, [field]: value } : p
          ),
        }));
      },
      [onChangeDraft]
    );

    const handleRemovePreset = useCallback(
      (id: string) => {
        onChangeDraft((prev) => ({
          ...prev,
          prompt_presets: (prev.prompt_presets ?? []).filter(
            (p) => p.id !== id
          ),
        }));
      },
      [onChangeDraft]
    );

    return (
      <div
        id="settings-prompt-presets"
        className={showTopDivider ? "pt-4 space-y-2.5" : "space-y-2.5"}
        style={
          showTopDivider ? { borderTop: "1px solid var(--divider)" } : undefined
        }
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Sparkles
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              터미널 상단 원클릭 프롬프트 프리셋
            </span>
          </div>
          <button
            type="button"
            onClick={handleAddPreset}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
            style={{ color: "var(--accent)" }}
          >
            <Plus className="w-3 h-3" />
            추가
          </button>
        </div>

        <p
          className="text-[11px] leading-snug"
          style={{ color: "var(--text-muted)" }}
        >
          우측 터미널 드로어 상단에 버튼으로 표시되며, 클릭하면 활성 AI CLI에 즉시
          입력 및 전송됩니다. (변경 후 하단 Save Settings를 눌러 저장하세요)
        </p>

        {presets.length === 0 ? (
          <div
            className="rounded-2xl p-3 text-center text-[11px]"
            style={{
              background: "var(--input-bg)",
              border: "1px dashed var(--input-border)",
              color: "var(--text-muted)",
            }}
          >
            등록된 프롬프트 프리셋이 없습니다. [+ 추가]로 자주 쓰는 지시를 만들어보세요.
          </div>
        ) : (
          <div className="space-y-2">
            {presets.map((preset) => (
              <div key={preset.id} className="flex items-center gap-2">
                <input
                  type="text"
                  value={preset.label}
                  onChange={(e) =>
                    handleUpdatePreset(preset.id, "label", e.target.value)
                  }
                  placeholder="버튼 이름 (예: Run Tests)"
                  className="jjdr-input w-36 shrink-0 px-3 py-1.5 rounded-xl text-xs font-semibold"
                />
                <input
                  type="text"
                  value={preset.prompt}
                  onChange={(e) =>
                    handleUpdatePreset(preset.id, "prompt", e.target.value)
                  }
                  placeholder="전송할 프롬프트 내용..."
                  className="jjdr-input flex-1 min-w-0 px-3 py-1.5 rounded-xl text-xs"
                />
                <button
                  type="button"
                  onClick={() => handleRemovePreset(preset.id)}
                  title="프리셋 삭제"
                  className="p-1.5 rounded-xl hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 transition-colors cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }
);
