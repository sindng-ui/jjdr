import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FolderGit2,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  inspectPrForReviewRequest,
  listMyOpenPrs,
  pollGithubReviewsNow,
} from "../../services/tauriBridge";
import type { MyOpenPrItem } from "../../types/domain";
import { parsePrNumberOrUrl } from "../../utils/zenReviews";
import {
  extractPrUrlHintFromInput,
  extractRepoUrlFromPrUrl,
  normalizeRepoKey,
} from "../../utils/teamReviews";
import { buildJjdrRequestedByPrMap } from "../../utils/reviewerPicker";

const REMOTE_ALL_PROJECTS_ID = "__remote__";

type ManualOpenPrRow = MyOpenPrItem & { repo_url?: string };

interface ManualPrReviewModalProps {
  onClose: () => void;
}

export const ManualPrReviewModal = React.memo(function ManualPrReviewModal({
  onClose,
}: ManualPrReviewModalProps) {
  const projects = useAppStore((s) => s.projects);
  const myAuthoredOpenPrs = useAppStore((s) => s.myOpenPrs);
  const authoredReviews = useAppStore((s) => s.authoredReviews);
  const selectedProjectId = useUiStore((s) => s.selectedProjectId);
  const setReviewPickerTarget = useUiStore((s) => s.setReviewPickerTarget);
  const showToast = useUiStore((s) => s.showToast);

  const [projectId, setProjectId] = useState<string>(
    () =>
      (selectedProjectId &&
        projects.some((p) => p.id === selectedProjectId) &&
        selectedProjectId) ||
      projects[0]?.id ||
      REMOTE_ALL_PROJECTS_ID
  );
  const [manualInput, setManualInput] = useState("");
  const [openPrs, setOpenPrs] = useState<MyOpenPrItem[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [submittingPr, setSubmittingPr] = useState<number | null>(null);

  const reqGenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqGenRef.current += 1;
    };
  }, []);

  const loadOpenPrs = useCallback(
    async (pid: string, forceRefresh = false) => {
      const gen = ++reqGenRef.current;
      if (!pid || pid === REMOTE_ALL_PROJECTS_ID) {
        if (!forceRefresh) {
          setLoadingList(false);
          setListError(null);
          return;
        }
        setLoadingList(true);
        setListError(null);
        try {
          const snap = await pollGithubReviewsNow(false);
          if (gen !== reqGenRef.current) return;
          useAppStore.getState().setTeamSnapshot(snap);
        } catch (err) {
          if (gen !== reqGenRef.current) return;
          setListError(String(err));
        } finally {
          if (gen === reqGenRef.current) setLoadingList(false);
        }
        return;
      }
      setLoadingList(true);
      setListError(null);
      try {
        const items = await listMyOpenPrs(pid, forceRefresh);
        if (gen !== reqGenRef.current) return;
        setOpenPrs(items);
      } catch (err) {
        if (gen !== reqGenRef.current) return;
        setOpenPrs([]);
        setListError(String(err));
      } finally {
        if (gen === reqGenRef.current) setLoadingList(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadOpenPrs(projectId, false);
  }, [projectId, loadOpenPrs]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const jjdrRequestedByPr = useMemo(
    () => buildJjdrRequestedByPrMap(authoredReviews),
    [authoredReviews]
  );

  const effectiveOpenPrs: ManualOpenPrRow[] = useMemo(
    () =>
      projectId === REMOTE_ALL_PROJECTS_ID
        ? myAuthoredOpenPrs.map((p) => ({
            pr_number: p.pr_number,
            pr_url: p.pr_url,
            repo_url: p.repo_url,
            pr_title: p.pr_title,
            base_branch: p.repo_url.split("/").slice(-2).join("/"),
            head_branch: p.head_branch,
            head_sha: "",
            is_draft: false,
            updated_at: new Date(p.updated_ms).toISOString(),
            already_requested_reviewers: [],
          }))
        : openPrs,
    [projectId, myAuthoredOpenPrs, openPrs]
  );

  const openPickerForPr = useCallback(
    async (prNumber: number, prUrlHint?: string | null) => {
      const proj =
        projectId === REMOTE_ALL_PROJECTS_ID
          ? null
          : projects.find((p) => p.id === projectId) ?? null;
      if (!proj && !prUrlHint) {
        showToast(
          "로컬 프로젝트가 없을 때는 GitHub PR 전체 URL(예: https://github.com/org/repo/pull/123)을 입력해 주세요.",
          "error",
          3200
        );
        return;
      }
      setSubmittingPr(prNumber);
      try {
        const candidate = await inspectPrForReviewRequest({
          projectId: proj?.id ?? "",
          worktreePath: proj?.repo_path ?? "",
          prNumber,
          prUrlHint: prUrlHint ?? null,
          manual: true,
        });
        if (!mountedRef.current) return;
        onClose();
        setReviewPickerTarget({ candidate, maxReviewers: 4 });
      } catch (err) {
        if (mountedRef.current) {
          showToast(`PR #${prNumber} 조회 실패: ${String(err)}`, "error");
        }
      } finally {
        if (mountedRef.current) {
          setSubmittingPr(null);
        }
      }
    },
    [projects, projectId, onClose, setReviewPickerTarget, showToast]
  );

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const prNumber = parsePrNumberOrUrl(manualInput);
    if (!prNumber) {
      showToast("PR 번호(예: 3) 또는 GitHub PR URL을 입력해주세요.", "error");
      return;
    }
    const urlHint = extractPrUrlHintFromInput(manualInput);
    void openPickerForPr(prNumber, urlHint);
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      <div
        className="jjdr-modal w-full max-w-[600px] rounded-[22px] overflow-hidden flex flex-col"
        style={{ maxHeight: "76vh" }}
      >
        {/* Header */}
        <div
          className="px-5 py-3.5 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2">
            <GitPullRequest className="w-4 h-4" style={{ color: "var(--accent)" }} />
            <h3 className="text-sm font-bold" style={{ color: "var(--text-primary)" }}>
              수동 팀 리뷰 요청 (PR 선택)
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-black/15 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Project Picker + Direct PR# / URL Input */}
        <div
          className="px-5 py-3 space-y-2.5 shrink-0"
          style={{
            background: "var(--modal-footer)",
            borderBottom: "1px solid var(--divider)",
          }}
        >
          <div className="flex items-center gap-2">
            <FolderGit2
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="jjdr-input flex-1 px-3 py-1.5 rounded-full text-xs font-mono-code cursor-pointer"
            >
              <option value={REMOTE_ALL_PROJECTS_ID}>
                전체 내 오픈 PR (로컬 프로젝트 불필요 · URL 직접 입력 가능)
              </option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.repo_path})
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={loadingList || !projectId}
              onClick={() => void loadOpenPrs(projectId, true)}
              title="내 오픈 PR 목록 새로고침 (20초 캐시 무시)"
              className="jjdr-pill p-1.5 rounded-full cursor-pointer disabled:opacity-40"
              style={{ color: "var(--text-secondary)" }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? "animate-spin" : ""}`} />
            </button>
          </div>

          <form onSubmit={handleManualSubmit} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search
                className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: "var(--text-muted)" }}
              />
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="PR 번호(예: 3) 또는 PR URL 직접 입력 후 Enter..."
                className="jjdr-input w-full pl-8 pr-3 py-1.5 rounded-full text-xs font-mono-code"
              />
            </div>
            <button
              type="submit"
              disabled={submittingPr !== null || !manualInput.trim()}
              className="jjdr-primary-btn px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer disabled:opacity-40 shrink-0"
            >
              조회
            </button>
          </form>
        </div>

        {/* Auto-loaded My Open PRs (20s cached) */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2">
          <div className="flex items-center justify-between text-[11px] px-1">
            <span className="font-semibold" style={{ color: "var(--text-secondary)" }}>
              내가 열어둔 오픈 PR (`gh pr list --author @me`)
            </span>
            <span className="font-mono-code" style={{ color: "var(--text-faint)" }}>
              20초 캐시
            </span>
          </div>

          {loadingList ? (
            <div
              className="py-10 flex items-center justify-center gap-2 text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>오픈 PR 목록을 불러오는 중...</span>
            </div>
          ) : listError ? (
            <div
              className="p-3 rounded-xl text-xs font-mono-code"
              style={{
                background: "var(--action-soft)",
                border: "1px solid var(--action-border)",
                color: "var(--action-fg)",
              }}
            >
              {listError}
            </div>
          ) : effectiveOpenPrs.length === 0 ? (
            <div
              className="py-10 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              열려 있는 내 PR이 아직 감지되지 않았습니다. 위 입력칸에 GitHub PR URL을 직접
              붙여넣어 바로 리뷰를 요청할 수 있습니다.
            </div>
          ) : (
            effectiveOpenPrs.map((pr) => {
              const busy = submittingPr === pr.pr_number;
              const repoKey = normalizeRepoKey(
                extractRepoUrlFromPrUrl(pr.pr_url) || pr.repo_url
              );
              const jjdrRequested = repoKey
                ? jjdrRequestedByPr.get(`${repoKey}#${pr.pr_number}`)
                : undefined;
              return (
                <button
                  key={pr.pr_url || `${projectId}#${pr.pr_number}`}
                  type="button"
                  disabled={submittingPr !== null}
                  onClick={() => void openPickerForPr(pr.pr_number, pr.pr_url)}
                  className="w-full text-left rounded-2xl p-3 flex items-center justify-between gap-3 cursor-pointer jjdr-card-lift disabled:opacity-50"
                  style={{
                    background: "var(--card-bg)",
                    border: "1px solid var(--card-border)",
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className="text-[11px] font-mono-code font-bold px-2 py-0.5 rounded-full"
                        style={{
                          background: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                      >
                        #{pr.pr_number}
                      </span>
                      {pr.is_draft && (
                        <span
                          className="text-[10px] font-mono-code px-1.5 py-0.5 rounded-full"
                          style={{
                            background: "var(--warn-soft)",
                            color: "var(--warn-fg)",
                          }}
                        >
                          Draft
                        </span>
                      )}
                      <span
                        className="text-xs font-bold truncate"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {pr.pr_title}
                      </span>
                    </div>
                    <div
                      className="text-[10.5px] font-mono-code truncate mt-0.5"
                      style={{ color: "var(--text-faint)" }}
                    >
                      {pr.head_branch} → {pr.base_branch}
                      {jjdrRequested &&
                        jjdrRequested.length > 0 &&
                        ` · Requested: ${jjdrRequested
                          .map((r) => `@${r}`)
                          .join(", ")}`}
                    </div>
                  </div>
                  <span
                    className="text-[11px] font-bold shrink-0"
                    style={{ color: "var(--accent)" }}
                  >
                    {busy ? "조회 중..." : "선택 →"}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
});
