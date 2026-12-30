import React, { useCallback, useState } from "react";
import { Check, ShieldAlert, ShieldCheck } from "lucide-react";
import { useUiStore } from "../../../store/useUiStore";
import { setCodexDaybreakAutoContinue } from "../../../services/tauriBridge";
import { setAutoApproveScope } from "../../../services/tauriAutoApproveBridge";
import { normalizeCodexYoloMode } from "../../../utils/agents";
import { PromptPresetsSettingsSection } from "./PromptPresetsSettingsSection";
import type {
  AppSettings,
  AutoApproveScope,
  CodexYoloMode,
} from "../../../types/domain";

interface AiAutomationSettingsTabProps {
  draft: AppSettings;
  onChangeDraft: (updater: (prev: AppSettings) => AppSettings) => void;
}

export const AiAutomationSettingsTab = React.memo(
  function AiAutomationSettingsTab({
    draft,
    onChangeDraft,
  }: AiAutomationSettingsTabProps) {
    const codexDaybreakAutoContinue = useUiStore(
      (s) => s.codexDaybreakAutoContinue
    );
    const autoApproveScope = useUiStore((s) => s.autoApproveScope);
    const setAutoApproveStatus = useUiStore((s) => s.setAutoApproveStatus);
    const showToast = useUiStore((s) => s.showToast);
    const [daybreakBusy, setDaybreakBusy] = useState(false);
    const [scopeBusy, setScopeBusy] = useState(false);

    const handleSelectAutoApproveScope = useCallback(
      async (nextScope: AutoApproveScope) => {
        if (scopeBusy || nextScope === autoApproveScope) return;
        setScopeBusy(true);
        try {
          const next = await setAutoApproveScope(nextScope);
          setAutoApproveStatus(next);
          showToast(
            nextScope === "all"
              ? "자동승인 범위: 모든 세션 (개발 워크트리 포함)"
              : "자동승인 범위: 자동 리뷰 전용 (기본값)",
            "info",
            2400
          );
        } catch (err) {
          showToast(`자동승인 범위 변경 실패: ${String(err)}`, "error");
        } finally {
          setScopeBusy(false);
        }
      },
      [autoApproveScope, scopeBusy, setAutoApproveStatus, showToast]
    );

    const handleToggleCodexDaybreak = useCallback(async () => {
      if (daybreakBusy) return;
      setDaybreakBusy(true);
      try {
        const next = await setCodexDaybreakAutoContinue(
          !codexDaybreakAutoContinue
        );
        setAutoApproveStatus(next);
      } finally {
        setDaybreakBusy(false);
      }
    }, [daybreakBusy, codexDaybreakAutoContinue, setAutoApproveStatus]);

    return (
      <div className="space-y-5">
        {/* User Pre-defined Prompt Presets */}
        <PromptPresetsSettingsSection
          draft={draft}
          onChangeDraft={onChangeDraft}
          showTopDivider={false}
        />

        {/* Global Auto-Approve Target Scope */}
        <div
          id="settings-auto-approve"
          className="space-y-2.5 pt-4"
          style={{ borderTop: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-1.5">
            <ShieldCheck
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              자동승인 대상 범위
            </span>
          </div>
          <p
            className="text-[11px] leading-relaxed"
            style={{ color: "var(--text-muted)" }}
          >
            상단 바의 자동승인 모드가 ON일 때 권한 프롬프트를 자동으로 승인할 세션
            범위를 선택합니다. (변경 즉시 저장·적용됩니다)
          </p>
          <div
            role="radiogroup"
            aria-label="자동승인 대상 범위"
            className="grid grid-cols-1 sm:grid-cols-2 gap-2"
          >
            {(
              [
                {
                  id: "auto_review_only" as const,
                  title: "자동 리뷰만 자동승인 (기본값)",
                  desc: "PR 자동 리뷰 세션의 권한 프롬프트만 자동 승인하고, 개발 중인 워크트리 세션은 직접 확인합니다.",
                },
                {
                  id: "all" as const,
                  title: "모든 세션 자동승인",
                  desc: "자동 리뷰뿐 아니라 개발 중인 워크트리·외부 AI 세션의 권한 프롬프트까지 모두 자동 승인합니다.",
                },
              ] as const
            ).map((opt) => {
              const active = autoApproveScope === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={scopeBusy}
                  onClick={() => void handleSelectAutoApproveScope(opt.id)}
                  className="text-left rounded-2xl p-3 transition-colors cursor-pointer disabled:opacity-60"
                  style={{
                    background: active ? "var(--accent-soft)" : "var(--input-bg)",
                    border: `1px solid ${
                      active ? "var(--accent)" : "var(--input-border)"
                    }`,
                  }}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span
                      className="text-xs font-bold"
                      style={{
                        color: active ? "var(--accent)" : "var(--text-primary)",
                      }}
                    >
                      {opt.title}
                    </span>
                    {active && (
                      <Check
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                    )}
                  </div>
                  <p
                    className="text-[11px] leading-snug"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Codex Autonomous (YOLO) Execution Mode */}
        <div
          id="settings-codex-yolo"
          className="space-y-2.5 pt-4"
          style={{ borderTop: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-1.5">
            <ShieldCheck
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              Codex 자율 실행 모드 (YOLO)
            </span>
          </div>
          <p
            className="text-[11px] leading-relaxed"
            style={{ color: "var(--text-muted)" }}
          >
            Codex CLI 실행 시 적용할 자율 승인 플래그를 선택합니다. 회사 조직 정책이
            기본 자동 승인(--approve-for-me)을 제한해 파일 수정마다 Yes/No를 묻는다면
            워크스페이스 쓰기 모드로 전환하세요. (변경 후 하단 Save Settings를 눌러 저장하세요)
          </p>
          <div
            role="radiogroup"
            aria-label="Codex 자율 실행 모드 (YOLO)"
            className="grid grid-cols-1 sm:grid-cols-2 gap-2"
          >
            {(
              [
                {
                  id: "bypass" as CodexYoloMode,
                  title: "자동 승인 (Approve-for-me · 기본값)",
                  desc: "--no-daemon --no-alt-screen --approve-for-me를 사용합니다. Inline 모드로 Codex CLI 세션을 실행하며 승인 프롬프트를 자동 승인합니다.",
                },
                {
                  id: "workspace_write" as CodexYoloMode,
                  title: "워크스페이스 쓰기 (회사 정책 호환)",
                  desc: "--no-daemon --no-alt-screen --sandbox workspace-write --ask-for-approval never를 사용합니다. 회사 Managed Policy가 bypass를 막을 때 권장합니다.",
                },
              ] as const
            ).map((opt) => {
              const active =
                normalizeCodexYoloMode(draft.codex_yolo_mode) === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() =>
                    onChangeDraft((prev) => ({
                      ...prev,
                      codex_yolo_mode: opt.id,
                    }))
                  }
                  className="text-left rounded-2xl p-3 transition-colors cursor-pointer"
                  style={{
                    background: active ? "var(--accent-soft)" : "var(--input-bg)",
                    border: `1px solid ${
                      active ? "var(--accent)" : "var(--input-border)"
                    }`,
                  }}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span
                      className="text-xs font-bold"
                      style={{
                        color: active ? "var(--accent)" : "var(--text-primary)",
                      }}
                    >
                      {opt.title}
                    </span>
                    {active && (
                      <Check
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                    )}
                  </div>
                  <p
                    className="text-[11px] leading-snug"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Codex Cybersecurity Filter (Daybreak) Auto-Continue */}
        <div
          id="settings-codex-daybreak"
          className="space-y-2 pt-4"
          style={{ borderTop: "1px solid var(--divider)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <ShieldAlert
                className="w-3.5 h-3.5"
                style={{ color: "var(--accent)" }}
              />
              <span
                className="font-bold text-xs"
                style={{ color: "var(--text-primary)" }}
              >
                Codex 보안 필터(Daybreak) 자동 계속 진행
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={codexDaybreakAutoContinue}
              disabled={daybreakBusy}
              onClick={() => void handleToggleCodexDaybreak()}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer transition-colors disabled:opacity-60"
              style={{
                background: codexDaybreakAutoContinue
                  ? "var(--accent)"
                  : "var(--pill-bg)",
                color: codexDaybreakAutoContinue
                  ? "#ffffff"
                  : "var(--text-muted)",
                border: "1px solid var(--pill-border)",
              }}
            >
              {codexDaybreakAutoContinue ? "ON" : "OFF"}
            </button>
          </div>
          <p
            className="text-[11px] leading-relaxed"
            style={{ color: "var(--text-muted)" }}
          >
            Codex CLI가 OpenAI 사이버보안 필터(&quot;apply for Daybreak&quot;)로
            중단되면 일반 개발·디버깅 맥락임을 알리는 후속 프롬프트를 자동 전송합니다.
            무한 루프 방지를 위해 세션당 최대 2회까지만 재시도합니다.
          </p>
        </div>
      </div>
    );
  }
);
