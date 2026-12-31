import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import {
  listProjectWorktrees,
  openExternalUrl,
  teardownWorktree,
} from "../../services/tauriBridge";
import { flowCompleteCleanup } from "../../services/tauriFlowBridge";
import { closeDocTerminalSplitMode } from "../../utils/docSplitWorkspace";
import {
  buildPrCompletionClipboardSummary,
  readFlowCleanupPrefs,
  suggestPrArchiveFolderName,
  writeFlowCleanupPrefs,
  type FlowCleanupActionMode,
} from "../../utils/flowCleanupSummary";
import { getFlowStageDocFile } from "../../utils/flowMachine";
import {
  getBundleDocCandidates,
  getFlowStageDescriptor,
  getStageNumberCode,
} from "../../utils/flowRegistry";
import { hasBlockingModalOpen } from "../../utils/modalGuard";
import { cleanupUiForRemovedWorktrees } from "../../utils/teardownUiCleanup";
import { acknowledgeWorktreeFlowSessions } from "../../utils/zenFlowRouting";
import { normalizePath } from "../../workers/dashboardLogic";
import type { FlowStageId, FlowState } from "../../types/flow";
import { FlowCleanupOptionsCard } from "./FlowCleanupOptionsCard";

interface FlowCleanupWorkspaceProps {
  flow: FlowState;
  worktreePath: string;
  projectId: string;
  projectName: string;
  branch: string;
  isViewingCurrentStage: boolean;
  isAiRunning: boolean;
  busy: boolean;
  completedDocStages: FlowStageId[];
  onGeneratePrSummary: () => void;
  onOpenSummaryDoc: () => void;
  onSelectStage: (stage: FlowStageId) => void;
  onSkipToPlan: () => void;
  onReturnToCurrentStage: () => void;
}

/**
 * Dedicated Cleanup customizable finishing hub.
 * Lets the user export Flow artifacts into a PR-scoped folder inside the main repo's
 * `docs/pr-archive/`, save to JJDR permanent archive, copy a completion summary, generate
 * an optional AI retrospective (`05-summary.md`), and choose between Worktree deletion,
 * closing Flow only, or keeping everything intact.
 * Zero-Blur, O(1) primitive Zustand selectors, `React.memo`.
 */
export const FlowCleanupWorkspace = React.memo(function FlowCleanupWorkspace({
  flow,
  worktreePath,
  projectId,
  projectName,
  branch,
  isViewingCurrentStage,
  isAiRunning,
  busy,
  completedDocStages,
  onGeneratePrSummary,
  onOpenSummaryDoc,
  onSelectStage,
  onSkipToPlan,
  onReturnToCurrentStage,
}: FlowCleanupWorkspaceProps) {
  const normWt = normalizePath(worktreePath);
  const wtInfo = useAppStore((s) => {
    const list = s.worktreesByProject[projectId];
    if (!list) return null;
    return list.find((w) => normalizePath(w.path) === normWt) ?? null;
  });
  const isMerged = Boolean(wtInfo?.is_merged);
  const dirtyCount = wtInfo?.dirty_count ?? 0;
  const showToast = useUiStore((s) => s.showToast);

  const initialPrefs = useMemo(() => readFlowCleanupPrefs(), []);
  const [exportBundle, setExportBundle] = useState(initialPrefs.exportBundle);
  const [bundleFolder, setBundleFolder] = useState(() =>
    suggestPrArchiveFolderName(flow)
  );
  const [includeReadme, setIncludeReadme] = useState(initialPrefs.includeReadme);
  const [saveArchive, setSaveArchive] = useState(initialPrefs.saveArchive);
  const [cleanupMode, setCleanupMode] = useState<FlowCleanupActionMode>(
    initialPrefs.cleanupMode
  );
  const [deleteBranch, setDeleteBranch] = useState(isMerged);
  const [forceDelete, setForceDelete] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [doneNotice, setDoneNotice] = useState<string | null>(null);

  const availableDocs = useMemo(
    () =>
      getBundleDocCandidates({
        pipeline: flow.pipeline,
        custom_stages: flow.custom_stages,
      }).filter((d) => {
        const rec = flow.stages?.[d.stage];
        return Boolean(rec && (rec.doc_updated_ms || rec.doc_revision > 0));
      }),
    [flow.pipeline, flow.custom_stages, flow.stages]
  );
  const [selectedDocs, setSelectedDocs] = useState<Record<string, boolean>>({});
  const mountedRef = useRef(true);
  const submitRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setBundleFolder(suggestPrArchiveFolderName(flow));
    setDeleteBranch(isMerged);
    setForceDelete(false);
    setDoneNotice(null);
  }, [worktreePath, flow.id, flow.pr_number, isMerged]);

  useEffect(() => {
    setSelectedDocs((prev) => {
      let changed = false;
      for (const d of availableDocs) {
        if (!(d.file in prev)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next: Record<string, boolean> = { ...prev };
      for (const d of availableDocs) {
        if (!(d.file in next)) {
          next[d.file] = true;
        }
      }
      return next;
    });
  }, [availableDocs]);

  const handleToggleDoc = useCallback((file: string, checked: boolean) => {
    setSelectedDocs((prev) => ({ ...prev, [file]: checked }));
  }, []);

  const actionsDisabled = busy || isAiRunning || submitting;
  const hasSummaryDoc = Boolean(flow.stages?.cleanup?.doc_updated_ms);
  const effectiveSaveArchive =
    cleanupMode === "delete_worktree" ? true : saveArchive;

  const handleCopySummary = async () => {
    const text = buildPrCompletionClipboardSummary(flow, { isMerged });
    try {
      await navigator.clipboard.writeText(text);
      showToast("PR 완료 요약을 클립보드에 복사했습니다.", "success", 2400);
    } catch {
      showToast("클립보드 복사에 실패했습니다.", "error", 2800);
    }
  };

  const handleExecuteCleanup = async () => {
    if (actionsDisabled || submitRef.current) return;
    if (cleanupMode === "delete_worktree" && dirtyCount > 0 && !forceDelete) {
      showToast(
        `커밋되지 않은 변경 ${dirtyCount}건이 있습니다. 강제 삭제 옵션을 체크하거나 Worktree 유지 모드를 선택하세요.`,
        "info",
        4200
      );
      return;
    }

    submitRef.current = true;
    if (mountedRef.current) setSubmitting(true);
    writeFlowCleanupPrefs({
      exportBundle,
      includeReadme,
      saveArchive,
      cleanupMode,
    });

    const chosenFiles = availableDocs
      .filter((d) => selectedDocs[d.file] !== false)
      .map((d) => d.file);

    try {
      const willDeleteWorktree = cleanupMode === "delete_worktree";
      const res = await flowCompleteCleanup({
        project_id: projectId,
        project_name: projectName,
        worktree_path: worktreePath,
        // When deleting the worktree, `teardownWorktree` archives `.jjdr-flow/` automatically (F-INV-12)
        // so we avoid creating duplicate archive snapshots.
        save_archive: willDeleteWorktree ? false : effectiveSaveArchive,
        export_bundle: exportBundle,
        bundle_folder_name: bundleFolder.trim() || suggestPrArchiveFolderName(flow),
        bundle_include_files: chosenFiles,
        bundle_include_readme: includeReadme,
        remove_flow_dir: cleanupMode === "close_flow_only",
      });

      const notes: string[] = [];
      if (res.bundle) {
        notes.push(
          `PR 폴더 저장 완료 (${res.bundle.exported_files.length}${
            res.bundle.readme_created ? "+README" : ""
          }건)`
        );
      }
      if (res.archive_dir) {
        notes.push("영구 아카이브 보관");
      }

      if (willDeleteWorktree) {
        const app = useAppStore.getState();
        const addrs = app.computed.allSessions
          .filter((s) => normalizePath(s.worktreePath) === normWt)
          .map((s) => s.address);
        const allTerminals = cleanupUiForRemovedWorktrees([
          {
            projectId,
            worktreePath,
            terminalAddresses: addrs,
          },
        ]);
        const lowPower = app.settings.low_power_animations ?? false;
        if (lowPower) {
          app.markWorktreeRemoving(projectId, normWt);
        } else {
          useUiStore.getState().markWorktreesExiting([normWt]);
          setTimeout(() => {
            if (!useUiStore.getState().exitingWorktreePaths[normWt]) return;
            useAppStore.getState().markWorktreeRemoving(projectId, normWt);
            useUiStore.getState().clearWorktreesExiting([normWt]);
          }, 260);
        }
        showToast(
          notes.length > 0
            ? `${notes.join(" · ")} · '${branch}' Worktree 삭제 중…`
            : `'${branch}' 아카이브 & Worktree 삭제 중…`,
          "success",
          3400
        );
        void teardownWorktree({
          project_id: projectId,
          worktree_path: worktreePath,
          branch_name: branch || undefined,
          force: forceDelete,
          delete_branch: Boolean(branch?.trim()) && deleteBranch,
          terminal_addresses: allTerminals,
        }).catch(async (err) => {
          const latest = await listProjectWorktrees(projectId).catch(() => null);
          useAppStore.getState().finishWorktreeRemoving(projectId, normWt, latest);
          useUiStore
            .getState()
            .showToast(`Worktree 삭제 실패 (${branch}): ${String(err)}`, "error", 6000);
        });
        return;
      }

      if (cleanupMode === "close_flow_only") {
        // Acknowledge ready AI sessions BEFORE removing Flow so the demoted
        // Quick worktree does not immediately pop a Zen Pebble Slip stamp.
        acknowledgeWorktreeFlowSessions(worktreePath, {
          includeNonPermNeedsYou: true,
        });
        closeDocTerminalSplitMode();
        useFlowStore.getState().removeFlow(worktreePath);
        showToast(
          notes.length > 0
            ? `${notes.join(" · ")} · Flow 완료 종료 (Worktree 유지)`
            : "Flow를 완료 종료했습니다 (Worktree 유지).",
          "success",
          3400
        );
        return;
      }

      acknowledgeWorktreeFlowSessions(worktreePath, {
        includeNonPermNeedsYou: true,
      });
      const summaryMsg =
        notes.length > 0
          ? `${notes.join(" · ")} 완료`
          : "정리 단계를 완료 상태로 표시했습니다.";
      if (mountedRef.current) setDoneNotice(res.bundle?.target_dir ?? summaryMsg);
      showToast(summaryMsg, "success", 3400);
    } catch (err) {
      showToast(`정리 실행 실패: ${String(err)}`, "error", 5000);
    } finally {
      submitRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const executeCleanupRef = useRef(handleExecuteCleanup);
  executeCleanupRef.current = handleExecuteCleanup;

  useEffect(() => {
    if (!isViewingCurrentStage || isAiRunning) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.repeat || e.defaultPrevented) {
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key !== "Enter") {
        return;
      }
      if (hasBlockingModalOpen(useUiStore.getState())) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === "TEXTAREA" ||
          active.tagName === "INPUT" ||
          active.tagName === "SELECT" ||
          active.isContentEditable ||
          active.closest(".xterm"))
      ) {
        return;
      }
      e.preventDefault();
      void executeCleanupRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isViewingCurrentStage, isAiRunning]);

  const primaryBtnLabel =
    cleanupMode === "delete_worktree"
      ? exportBundle
        ? "PR 폴더 저장 & Worktree 정리"
        : "아카이브 & Worktree 정리"
      : cleanupMode === "close_flow_only"
      ? exportBundle
        ? "PR 폴더 저장 & Flow 완료 종료"
        : "아카이브 & Flow 완료 종료"
      : exportBundle
      ? "PR 폴더 저장 실행"
      : "영구 아카이브 보관";

  const tracker = flow.review_tracker;
  const stageCode = getStageNumberCode(
    flow,
    "cleanup",
    flow.pr_number ? `CLEANUP · PR #${flow.pr_number}` : "CLEANUP"
  );
  const journeySummaryParts = [
    flow.pr_number != null
      ? `PR #${flow.pr_number} ${isMerged ? "머지됨" : "오픈"}`
      : isMerged
      ? "머지됨"
      : null,
    tracker && tracker.current_round > 0 ? `리뷰 R${tracker.current_round}` : null,
    availableDocs.length > 0 ? `산출물 ${availableDocs.length}건` : null,
  ].filter(Boolean);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-5 py-6 flex items-start justify-center">
      <div
        className="relative w-full max-w-[500px] rounded-[22px] overflow-visible flex flex-col my-auto"
        style={{
          background:
            "radial-gradient(65% 55% at 0% 0%, var(--ready-soft) 0%, transparent 72%), var(--card-bg)",
          border: "1px solid var(--card-border)",
          boxShadow: "var(--card-shadow)",
        }}
      >
        <div
          className="h-[2px] w-full shrink-0 rounded-t-[22px]"
          style={{
            background:
              "linear-gradient(90deg, transparent 0%, var(--ready-fg) 48%, transparent 100%)",
          }}
        />

        <div className="p-6 flex flex-col gap-4">
          {/* Top Telemetry Row */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex items-center gap-2 min-w-0">
              <span
                className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                style={{ background: "var(--ready-fg)" }}
              />
              <span
                className="font-mono-code text-[10.5px] font-bold tracking-[0.14em] uppercase"
                style={{ color: "var(--ready-fg)" }}
              >
                {stageCode}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-bold"
                style={
                  isMerged
                    ? {
                        background: "var(--ready-soft)",
                        border: "1px solid var(--ready-border)",
                        color: "var(--ready-fg)",
                      }
                    : {
                        background: "var(--warn-soft)",
                        border: "1px solid var(--warn-border)",
                        color: "var(--warn-fg)",
                      }
                }
              >
                {isMerged ? "✓ 머지 확인됨" : "GitHub 오픈 상태"}
              </span>
              {flow.pr_url && (
                <button
                  type="button"
                  onClick={() => void openExternalUrl(flow.pr_url!)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer hover:underline"
                  style={{ color: "var(--accent)" }}
                >
                  <span>{isMerged ? "PR 열기" : "머지하러 가기"}</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* Headline + Compact 1-Line Journey Summary */}
          <div className="flex flex-col gap-1.5 text-left">
            <h2
              className="text-[19px] font-extrabold tracking-tight leading-snug"
              style={{ color: "var(--text-primary)" }}
            >
              작업 마무리를 선택하세요
            </h2>
            {journeySummaryParts.length > 0 ? (
              <div
                className="px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-[11px] font-mono-code"
                style={{
                  background: "var(--stage-solid)",
                  border: "1px solid var(--divider)",
                  color: "var(--text-secondary)",
                }}
              >
                <span className="truncate">{journeySummaryParts.join(" · ")}</span>
                <span
                  className="font-sans font-bold shrink-0"
                  style={{ color: "var(--ready-fg)" }}
                >
                  {isMerged ? "완료 준비" : "정리 가능"}
                </span>
              </div>
            ) : (
              <p
                className="text-[12px] leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                산출물을 PR 단위 폴더나 영구 아카이브에 보관하고, Worktree 정리 방식을 선택할 수 있습니다.
              </p>
            )}
          </div>

          {flow.goal.trim() && (
            <div
              className="pl-3.5 py-0.5 flex flex-col gap-0.5 text-left"
              style={{ borderLeft: "2px solid var(--accent-border)" }}
            >
              <span
                className="font-mono-code text-[9.5px] font-bold tracking-[0.14em] uppercase"
                style={{ color: "var(--text-faint)" }}
              >
                GOAL
                {tracker && tracker.request_count > 0
                  ? ` · 코드리뷰 R${tracker.current_round} (요청 ${tracker.request_count} · 반영 ${tracker.fix_count})`
                  : ""}
              </span>
              <span
                className="text-xs leading-relaxed line-clamp-2 break-words"
                style={{ color: "var(--text-primary)" }}
              >
                {flow.goal}
              </span>
            </div>
          )}

          <FlowCleanupOptionsCard
            branch={branch}
            isMerged={isMerged}
            dirtyCount={dirtyCount}
            actionsDisabled={actionsDisabled}
            exportBundle={exportBundle}
            bundleFolder={bundleFolder}
            includeReadme={includeReadme}
            availableDocs={availableDocs}
            selectedDocs={selectedDocs}
            effectiveSaveArchive={effectiveSaveArchive}
            cleanupMode={cleanupMode}
            deleteBranch={deleteBranch}
            forceDelete={forceDelete}
            onExportBundleChange={setExportBundle}
            onBundleFolderChange={setBundleFolder}
            onIncludeReadmeChange={setIncludeReadme}
            onToggleDoc={handleToggleDoc}
            onSaveArchiveChange={setSaveArchive}
            onCleanupModeChange={setCleanupMode}
            onDeleteBranchChange={setDeleteBranch}
            onForceDeleteChange={setForceDelete}
          />

          {/* Quick Utilities Row */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => void handleCopySummary()}
              className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Copy className="w-3 h-3" />
              <span>PR 완료 요약 복사</span>
            </button>
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={onGeneratePrSummary}
              className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
              style={{ color: "var(--accent)" }}
              title="계획서·자체리뷰·리뷰 로그를 종합해 05-summary.md 회고 요약을 생성합니다"
            >
              <Sparkles className="w-3 h-3" />
              <span>{hasSummaryDoc ? "AI 회고 다시 생성" : "AI 회고 요약 생성"}</span>
            </button>
            {hasSummaryDoc && (
              <button
                type="button"
                onClick={onOpenSummaryDoc}
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-mono-code font-semibold cursor-pointer"
                style={{ color: "var(--ready-fg)" }}
              >
                <FileText className="w-3 h-3" />
                <span>05-summary.md 보기</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => useUiStore.getState().setCreateWorktreeProjectId(projectId)}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <Plus className="w-3 h-3" />
              <span>새 Flow Worktree</span>
            </button>
          </div>

          {doneNotice && (
            <div
              className="px-3 py-2 rounded-xl text-[11px] font-mono-code break-all"
              style={{
                background: "var(--ready-soft)",
                border: "1px solid var(--ready-border)",
                color: "var(--ready-fg)",
              }}
            >
              ✓ 저장 위치: {doneNotice}
            </div>
          )}

          {/* Primary CTA */}
          {!isViewingCurrentStage ? (
            <button
              type="button"
              onClick={onReturnToCurrentStage}
              className="jjdr-primary-btn w-full px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer"
            >
              <span className="text-[13px] font-extrabold">
                현재 단계({getFlowStageDescriptor(flow.current_stage, flow).label})로 돌아가기
              </span>
              <ArrowRight className="w-4 h-4 shrink-0" />
            </button>
          ) : (
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() => void handleExecuteCleanup()}
              className="jjdr-primary-btn w-full px-4 py-3.5 rounded-2xl flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-40"
            >
              <div className="flex flex-col gap-0.5 min-w-0">
                <span className="text-[13.5px] font-extrabold inline-flex items-center gap-1.5">
                  {cleanupMode === "delete_worktree" ? (
                    <Trash2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <Check className="w-4 h-4 shrink-0" />
                  )}
                  <span>{submitting ? "정리 실행 중…" : primaryBtnLabel}</span>
                </span>
                <span className="text-[11px] opacity-80">
                  선택한 산출물 보관과 작업공간 정리를 한 번에 실행합니다.
                </span>
              </div>
              <div className="inline-flex items-center gap-1.5 shrink-0">
                <span className="px-2 py-0.5 rounded-md text-[10px] font-mono-code font-semibold bg-black/20">
                  Ctrl+Enter
                </span>
                <ArrowRight className="w-4 h-4 opacity-90 shrink-0" />
              </div>
            </button>
          )}

          {/* Quiet Footer */}
          <div
            className="pt-3 flex items-center justify-between gap-2 flex-wrap"
            style={{ borderTop: "1px solid var(--divider)" }}
          >
            <div className="flex items-center gap-2.5 flex-wrap min-w-0">
              {completedDocStages.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onSelectStage(s)}
                  className="inline-flex items-center gap-1 text-[11px] font-mono-code font-medium cursor-pointer hover:underline"
                  style={{ color: "var(--text-muted)" }}
                >
                  <FileText
                    className="w-3 h-3 shrink-0"
                    style={{ color: "var(--accent)" }}
                  />
                  <span>{getFlowStageDocFile(s, flow)}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={onSkipToPlan}
              className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer hover:underline disabled:opacity-40 shrink-0"
              style={{ color: "var(--text-muted)" }}
            >
              <RotateCcw className="w-3 h-3" />
              <span>계획 단계로</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
