import React from "react";
import { GitPullRequest, LayoutGrid } from "lucide-react";
import type { AppMode } from "../../../types/domain";

interface AppModeSettingsSectionProps {
  appMode: AppMode;
  onSelectAppMode: (next: AppMode) => void;
}

/**
 * Top-level App Mode selector inside Settings -> General & HUD.
 * Persists user preference (`full` vs `review_only`) across app restarts.
 */
export const AppModeSettingsSection = React.memo(
  function AppModeSettingsSection({
    appMode,
    onSelectAppMode,
  }: AppModeSettingsSectionProps) {
    return (
      <section id="settings-app-mode" className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <GitPullRequest
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              앱 동작 모드 (App Mode)
            </span>
          </div>
          <span
            className="text-[10.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            설정 저장 시 즉시 전환 · 재실행 시 유지
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => onSelectAppMode("full")}
            className="text-left rounded-2xl p-3.5 cursor-pointer transition-colors space-y-1"
            style={{
              background:
                appMode === "full" ? "var(--accent-soft)" : "var(--input-bg)",
              border: `1.5px solid ${
                appMode === "full" ? "var(--accent)" : "var(--input-border)"
              }`,
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="inline-flex items-center gap-1.5 text-xs font-bold"
                style={{ color: "var(--text-primary)" }}
              >
                <LayoutGrid
                  className="w-3.5 h-3.5"
                  style={{ color: "var(--accent)" }}
                />
                일반 모드 (Full)
              </span>
              {appMode === "full" && (
                <span
                  className="text-[10px] font-bold px-2 py-0.2 rounded-full"
                  style={{ background: "var(--accent)", color: "#ffffff" }}
                >
                  사용 중
                </span>
              )}
            </div>
            <p
              className="text-[11px] leading-relaxed"
              style={{ color: "var(--text-muted)" }}
            >
              Radar · Queue · Zen · Worktree 작업 실행 · 코드/심볼 탐색과 자동 리뷰를
              모두 사용하는 기본 관제탑 모드입니다.
            </p>
          </button>

          <button
            type="button"
            onClick={() => onSelectAppMode("review_only")}
            className="text-left rounded-2xl p-3.5 cursor-pointer transition-colors space-y-1"
            style={{
              background:
                appMode === "review_only"
                  ? "var(--accent-soft)"
                  : "var(--input-bg)",
              border: `1.5px solid ${
                appMode === "review_only"
                  ? "var(--accent)"
                  : "var(--input-border)"
              }`,
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="inline-flex items-center gap-1.5 text-xs font-bold"
                style={{ color: "var(--text-primary)" }}
              >
                <GitPullRequest
                  className="w-3.5 h-3.5"
                  style={{ color: "var(--ready-fg)" }}
                />
                리뷰 전용 모드 (Review-Only)
              </span>
              {appMode === "review_only" && (
                <span
                  className="text-[10px] font-bold px-2 py-0.2 rounded-full"
                  style={{ background: "var(--accent)", color: "#ffffff" }}
                >
                  사용 중
                </span>
              )}
            </div>
            <p
              className="text-[11px] leading-relaxed"
              style={{ color: "var(--text-muted)" }}
            >
              일 시키기 기능을 모두 숨기고 작은 Partial 창에서 PR 리뷰 요청 · 수신 ·
              터미널 문제 확인에만 집중합니다. 로컬 프로젝트 없이도 동작합니다.
            </p>
          </button>
        </div>
      </section>
    );
  }
);
