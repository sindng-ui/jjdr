import { useEffect } from "react";
import {
  inspectWorktreePushStatus,
  isTauriRuntime,
  listAuthoredTeamReviews,
} from "../services/tauriBridge";
import { rerequestAuthoredTeamReviews } from "../services/tauriTeamBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import type {
  ReviewModelTier,
  ReviewRequestWithAssignments,
  TerminalInfo,
} from "../types/domain";
import {
  AUTO_REREQUEST_TTL_MS,
  formatNotPushedDetail,
  groupPendingAutoRerequestsByPr,
  hasNewPushedCommit,
  makeAutoRerequestPrKey,
  type PendingAutoRerequest,
} from "../utils/autoRerequest";
import { normalizeRepoKey } from "../utils/teamReviews";
import { normalizePath } from "../workers/dashboardLogic";

function isPlainShellTerm(t: TerminalInfo): boolean {
  const agent = (t.labels?.["jjdr.agent"] || t.argv?.[0] || "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.toLowerCase()
    .replace(/\.(exe|cmd|bat)$/i, "");
  return (
    !agent ||
    agent === "shell" ||
    agent === "pwsh" ||
    agent === "powershell" ||
    agent === "cmd" ||
    agent === "bash" ||
    agent === "zsh" ||
    agent === "sh" ||
    agent === "fish"
  );
}

function findMatchingAuthoredPr(
  item: PendingAutoRerequest,
  byPr: Record<number, ReviewRequestWithAssignments[]>
): ReviewRequestWithAssignments | null {
  const list = byPr[item.prNumber];
  if (!list || list.length === 0) return null;
  const targetRepo = normalizeRepoKey(item.repoUrl);
  return (
    list.find(
      (entry) =>
        normalizeRepoKey(entry.request.repo_url) === targetRepo ||
        (item.prUrl && entry.request.pr_url === item.prUrl)
    ) ?? null
  );
}

function doesTerminalMatchPending(
  addr: string,
  t: TerminalInfo,
  item: PendingAutoRerequest
): boolean {
  if (item.terminalAddress && addr === item.terminalAddress) {
    return true;
  }
  if (!item.worktreePath || isPlainShellTerm(t)) {
    return false;
  }
  const termWt = normalizePath(t.labels?.["jjdr.worktree"] || t.cwd || "");
  return Boolean(termWt && termWt === normalizePath(item.worktreePath));
}

/**
 * Zero-rerender background watcher that completes queued "auto re-request review after push"
 * reservations via two tracks:
 * 1) Fast Path: inspects git/PR push status when the target AI session finishes (`working -> done`/`finished`)
 * 2) Poller Path: reacts immediately whenever GitHub ETag polling detects a new `head_sha`
 *    (so manual `git push` by the user also triggers auto re-request seamlessly).
 */
export function useAutoRerequestWatcher() {
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const inFlightPrKeys = new Set<string>();
    const inspectingPrKeys = new Set<string>();
    const prevTermStates = new Map<string, string>();
    const scheduledTimerByPrKey = new Map<string, ReturnType<typeof setTimeout>>();

    const executeAutoRerequestBatch = async (
      prKey: string,
      prItems: PendingAutoRerequest[]
    ) => {
      if (!active || prItems.length === 0 || inFlightPrKeys.has(prKey)) return;
      inFlightPrKeys.add(prKey);
      const first = prItems[0];
      const ui = useUiStore.getState();
      ui.updatePendingAutoRerequests(
        prItems.map((item) => item.id),
        {
          state: "requesting",
          statusDetail: null,
        }
      );

      const reviewerIds = prItems.map((it) => it.reviewerId);
      const reviewerTiers: Record<string, ReviewModelTier> = {};
      for (const it of prItems) {
        if (it.modelTier) {
          reviewerTiers[it.reviewerId] = it.modelTier;
        }
      }
      const handlesText = reviewerIds.map((id) => `@${id}`).join(", ");

      try {
        const res = await rerequestAuthoredTeamReviews(
          first.repoUrl,
          first.prNumber,
          reviewerIds,
          Object.keys(reviewerTiers).length > 0 ? reviewerTiers : null
        );
        if (!active) return;
        const latestUi = useUiStore.getState();
        if (res.reviewers_sent.length > 0) {
          latestUi.undismissAuthoredReviewByPr(first.repoUrl, first.prNumber);
        }
        latestUi.removePendingAutoRerequests(prItems.map((item) => item.id));
        const sentText =
          res.reviewers_sent.length > 0
            ? res.reviewers_sent.map((id) => `@${id}`).join(", ")
            : handlesText;
        const warningText = res.warning?.trim();
        const failedText =
          res.failed_reviewers && res.failed_reviewers.length > 0
            ? res.failed_reviewers.map((id) => `@${id}`).join(", ")
            : "";
        if (warningText) {
          latestUi.showToast(
            `PR #${first.prNumber} Push 확인 완료 · ${sentText} 자동 재리뷰 처리됨 — 주의: ${warningText}`,
            "info",
            5200
          );
        } else if (res.reviewers_sent.length > 0) {
          const failedPart = failedText ? ` (${failedText} 지정 실패)` : "";
          latestUi.showToast(
            `PR #${first.prNumber} Push 확인 완료 · ${sentText}에게 자동 재리뷰 요청을 보냈습니다${failedPart}`,
            "success",
            3600
          );
        } else {
          latestUi.showToast(
            `PR #${first.prNumber} · ${handlesText} 이미 현재 커밋 리뷰 완료되어 자동 재요청이 스킵되었습니다`,
            "info",
            3400
          );
        }
        if (res.reviewers_sent.length > 0) {
          const refreshed = await listAuthoredTeamReviews().catch(() => null);
          if (active && refreshed) {
            useAppStore.getState().setAuthoredReviews(refreshed);
          }
        }
      } catch (err) {
        if (!active) return;
        const latestUi = useUiStore.getState();
        latestUi.updatePendingAutoRerequests(
          prItems.map((item) => item.id),
          {
            state: "not_pushed",
            statusDetail: `재요청 실패: ${String(err)}`,
          }
        );
        latestUi.showToast(
          `PR #${first.prNumber} 자동 재리뷰 요청 실패: ${String(err)}`,
          "error",
          3600
        );
      } finally {
        inFlightPrKeys.delete(prKey);
      }
    };

    const inspectPrAfterAiDone = async (prKey: string) => {
      if (!active || inFlightPrKeys.has(prKey) || inspectingPrKeys.has(prKey)) return;
      const allPending = Object.values(
        useUiStore.getState().pendingAutoRerequests
      );
      const waitingItems = allPending.filter(
        (it) =>
          it.state === "waiting" &&
          makeAutoRerequestPrKey(it.repoUrl, it.prNumber) === prKey
      );
      if (waitingItems.length === 0) return;
      const first = waitingItems[0];
      inspectingPrKeys.add(prKey);
      try {
        const res = await inspectWorktreePushStatus({
          worktreePath: first.worktreePath,
          repoUrl: first.repoUrl,
          prNumber: first.prNumber,
          baseHeadSha: first.baseHeadSha,
        });
        if (!active) return;
        const latestWaiting = Object.values(
          useUiStore.getState().pendingAutoRerequests
        ).filter(
          (it) =>
            it.state === "waiting" &&
            makeAutoRerequestPrKey(it.repoUrl, it.prNumber) === prKey
        );
        if (latestWaiting.length === 0) return;

        if (res.pushed) {
          void executeAutoRerequestBatch(prKey, latestWaiting);
          return;
        }

        const detail = formatNotPushedDetail(res);
        const latestUi = useUiStore.getState();
        latestUi.updatePendingAutoRerequests(
          latestWaiting.map((item) => item.id),
          {
            state: "not_pushed",
            dirtyCount: res.dirty_count,
            aheadCount: res.ahead_count,
            statusDetail: detail,
          }
        );
        latestUi.showToast(
          `PR #${first.prNumber} 작업이 종료됐지만 아직 push되지 않았습니다 (${detail}). 직접 push하거나 Reviews 카드에서 [Push 재요청]을 눌러주세요.`,
          "info",
          4800
        );
      } catch {
        // Keep waiting silently; Poller Path or retry will catch push if network recovers
      } finally {
        inspectingPrKeys.delete(prKey);
      }
    };

    const pruneExpired = () => {
      const ui = useUiStore.getState();
      const now = Date.now();
      const expiredIds: string[] = [];
      for (const item of Object.values(ui.pendingAutoRerequests)) {
        if (now - item.createdAtMs > AUTO_REREQUEST_TTL_MS) {
          expiredIds.push(item.id);
        }
      }
      if (expiredIds.length > 0) {
        ui.removePendingAutoRerequests(expiredIds);
      }
    };

    const checkAuthoredReviews = () => {
      const pendingMap = useUiStore.getState().pendingAutoRerequests;
      const items = Object.values(pendingMap);
      if (items.length === 0) return;
      pruneExpired();

      const { authoredReviewsByPr } = useAppStore.getState();
      const groups = groupPendingAutoRerequestsByPr(
        Object.values(useUiStore.getState().pendingAutoRerequests)
      );
      for (const group of groups) {
        const first = group[0];
        const prKey = makeAutoRerequestPrKey(first.repoUrl, first.prNumber);
        if (inFlightPrKeys.has(prKey)) continue;
        const match = findMatchingAuthoredPr(first, authoredReviewsByPr);
        if (!match) continue;
        const readyItems = group.filter(
          (item) =>
            item.state !== "requesting" &&
            hasNewPushedCommit(item.baseHeadSha, match.request.head_sha)
        );
        if (readyItems.length > 0) {
          void executeAutoRerequestBatch(prKey, readyItems);
        }
      }
    };

    const syncTerminalTransitions = (
      changedTerminals: Record<string, TerminalInfo>,
      allTerminals: Record<string, TerminalInfo>
    ) => {
      const pendingMap = useUiStore.getState().pendingAutoRerequests;
      const items = Object.values(pendingMap);
      if (items.length === 0) {
        if (prevTermStates.size > 0) prevTermStates.clear();
        return;
      }

      const waitingItems = items.filter((it) => it.state === "waiting");
      const matchedPrKeys = new Set<string>();
      for (const [addr, term] of Object.entries(changedTerminals)) {
        const curState =
          term.state === "finished" ? "finished" : term.status?.state ?? "idle";
        const prevState = prevTermStates.get(addr);
        prevTermStates.set(addr, curState);

        const finishedTurn =
          prevState === "working" &&
          (curState === "done" || curState === "finished");
        if (!finishedTurn || waitingItems.length === 0) continue;

        for (const item of waitingItems) {
          if (doesTerminalMatchPending(addr, term, item)) {
            matchedPrKeys.add(
              makeAutoRerequestPrKey(item.repoUrl, item.prNumber)
            );
          }
        }
      }

      for (const prKey of matchedPrKeys) {
        const existingTimer = scheduledTimerByPrKey.get(prKey);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          scheduledTimerByPrKey.delete(prKey);
          void inspectPrAfterAiDone(prKey);
        }, 700);
        scheduledTimerByPrKey.set(prKey, timer);
      }

      // Keep prevTermStates bounded to live/recent terminals (check against full map, not delta)
      if (prevTermStates.size > 300) {
        for (const key of prevTermStates.keys()) {
          if (!(key in allTerminals)) {
            prevTermStates.delete(key);
          }
        }
      }
    };

    let hasPending =
      Object.keys(useUiStore.getState().pendingAutoRerequests).length > 0;
    const prevTermObjects = new Map<string, TerminalInfo>();

    // Seed terminal baseline if reservations already exist at mount
    if (hasPending) {
      const initialTerms = useAppStore.getState().terminals;
      for (const [addr, term] of Object.entries(initialTerms)) {
        prevTermObjects.set(addr, term);
      }
      syncTerminalTransitions(initialTerms, initialTerms);
      checkAuthoredReviews();
    }

    const unsubApp = useAppStore.subscribe((state, prevState) => {
      if (!hasPending) {
        return;
      }
      if (state.authoredReviews !== prevState.authoredReviews) {
        checkAuthoredReviews();
      }
      if (state.terminals !== prevState.terminals) {
        const pendingItems = Object.values(
          useUiStore.getState().pendingAutoRerequests
        );
        const allHaveExplicitAddr =
          pendingItems.length > 0 &&
          pendingItems.every((it) => Boolean(it.terminalAddress));

        const changedOnly: Record<string, TerminalInfo> = {};
        let anyChanged = false;
        if (allHaveExplicitAddr) {
          for (const it of pendingItems) {
            const addr = it.terminalAddress;
            if (!addr) continue;
            const term = state.terminals[addr];
            if (term && prevTermObjects.get(addr) !== term) {
              prevTermObjects.set(addr, term);
              changedOnly[addr] = term;
              anyChanged = true;
            }
          }
        } else {
          for (const [addr, term] of Object.entries(state.terminals)) {
            if (prevTermObjects.get(addr) !== term) {
              prevTermObjects.set(addr, term);
              changedOnly[addr] = term;
              anyChanged = true;
            }
          }
        }
        if (prevTermObjects.size > 300) {
          for (const key of prevTermObjects.keys()) {
            if (!(key in state.terminals)) prevTermObjects.delete(key);
          }
        }
        if (anyChanged) {
          syncTerminalTransitions(changedOnly, state.terminals);
        }
      }
    });

    const unsubUi = useUiStore.subscribe((state, prevState) => {
      if (state.pendingAutoRerequests === prevState.pendingAutoRerequests) {
        return;
      }
      const items = Object.values(state.pendingAutoRerequests);
      hasPending = items.length > 0;
      if (!hasPending) {
        prevTermStates.clear();
        prevTermObjects.clear();
        return;
      }
      // Snapshot current terminal states immediately so future working->done transitions are detected
      const terms = useAppStore.getState().terminals;
      for (const [addr, term] of Object.entries(terms)) {
        prevTermObjects.set(addr, term);
        if (!prevTermStates.has(addr)) {
          prevTermStates.set(
            addr,
            term.state === "finished" ? "finished" : term.status?.state ?? "idle"
          );
        }
      }
      checkAuthoredReviews();
    });

    return () => {
      active = false;
      unsubApp();
      unsubUi();
      for (const timer of scheduledTimerByPrKey.values()) {
        clearTimeout(timer);
      }
      scheduledTimerByPrKey.clear();
    };
  }, []);
}
