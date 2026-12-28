import { useCallback, useRef } from "react";
import type { Terminal as XTerm } from "@xterm/xterm";
import { ackTerminalBytes } from "../services/tauriBridge";
import { concatBytes } from "../utils/xtermHelpers";
import { recordXtermImmediateEcho } from "../utils/perfMetrics";
import {
  LEADING_EDGE_IDLE_MS,
  LEADING_EDGE_MAX_BYTES,
  shouldFlushLeadingEdgeWrite,
} from "../utils/xtermRecovery";
import type { XtermRevealGate } from "../utils/xtermRevealGate";
import { MAX_XTERM_WRITE_QUEUE_BYTES } from "../utils/xtermStageSwitch";

export {
  LEADING_EDGE_IDLE_MS,
  LEADING_EDGE_MAX_BYTES,
  shouldFlushLeadingEdgeWrite,
};

export interface UseXtermWriteQueueParams {
  termRef: React.RefObject<XTerm | null>;
  activeChannelRef: React.RefObject<number | null>;
  attachGenRef: React.RefObject<number>;
  bgPausedRef: React.RefObject<boolean>;
  justAttachedUntilRef: React.RefObject<number>;
  revealGateRef: React.RefObject<XtermRevealGate | null>;
}

/**
 * Manages chunked XTerm write batching, backpressure (<= 2 in-flight writes),
 * bounded 4MB memory ceiling, and coalesced PTY byte acknowledgements.
 */
export function useXtermWriteQueue({
  termRef,
  activeChannelRef,
  attachGenRef,
  bgPausedRef,
  justAttachedUntilRef,
  revealGateRef,
}: UseXtermWriteQueueParams) {
  const inFlightWritesRef = useRef(0);
  const writeQueueRef = useRef<Uint8Array[]>([]);
  const writeQueueHeadRef = useRef(0);
  const writeQueueBytesRef = useRef(0);
  const hadOutputWhileHiddenRef = useRef(false);
  const lastImmediateWriteMsRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingAckRef = useRef<{ gen: number; bytes: number }>({
    gen: 0,
    bytes: 0,
  });
  const ackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushPendingAck = useCallback(() => {
    if (ackTimerRef.current !== null) {
      clearTimeout(ackTimerRef.current);
      ackTimerRef.current = null;
    }
    const ch = activeChannelRef.current;
    const pending = pendingAckRef.current;
    if (
      ch === null ||
      pending.gen !== attachGenRef.current ||
      pending.bytes <= 0
    ) {
      return;
    }
    const bytes = pending.bytes;
    pending.bytes = 0;
    void ackTerminalBytes(ch, bytes).catch(() => {});
  }, [activeChannelRef, attachGenRef]);

  const reportConsumedBytes = useCallback(
    (gen: number, byteLen: number) => {
      if (gen !== attachGenRef.current || byteLen <= 0) return;
      const pending = pendingAckRef.current;
      if (pending.gen !== gen) {
        pending.gen = gen;
        pending.bytes = byteLen;
      } else {
        pending.bytes += byteLen;
      }
      if (activeChannelRef.current === null) {
        return;
      }
      if (pending.bytes >= 16384) {
        flushPendingAck();
      } else if (ackTimerRef.current === null) {
        ackTimerRef.current = setTimeout(flushPendingAck, 24);
      }
    },
    [activeChannelRef, attachGenRef, flushPendingAck]
  );

  const flushWriteQueue = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const term = termRef.current;
    const queue = writeQueueRef.current;
    if (!term || writeQueueHeadRef.current >= queue.length) return;
    if (inFlightWritesRef.current >= 2) return;

    const MAX_FRAME_BYTES = 131_072;
    const batch: Uint8Array[] = [];
    let batchBytes = 0;
    while (writeQueueHeadRef.current < queue.length) {
      const next = queue[writeQueueHeadRef.current];
      if (batch.length > 0 && batchBytes + next.byteLength > MAX_FRAME_BYTES) {
        break;
      }
      writeQueueHeadRef.current += 1;
      batch.push(next);
      batchBytes += next.byteLength;
      writeQueueBytesRef.current = Math.max(
        0,
        writeQueueBytesRef.current - next.byteLength
      );
    }
    if (writeQueueHeadRef.current >= queue.length) {
      queue.length = 0;
      writeQueueHeadRef.current = 0;
      writeQueueBytesRef.current = 0;
    } else if (
      writeQueueHeadRef.current > 64 &&
      writeQueueHeadRef.current * 2 >= queue.length
    ) {
      queue.splice(0, writeQueueHeadRef.current);
      writeQueueHeadRef.current = 0;
    }

    const merged = concatBytes(batch);
    const consumedLen = merged.byteLength;
    const writeGen = attachGenRef.current;
    const forceBottom = Date.now() < justAttachedUntilRef.current;

    inFlightWritesRef.current += 1;
    try {
      term.write(merged, () => {
        if (writeGen === attachGenRef.current) {
          inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1);
        }
        if (forceBottom && writeGen === attachGenRef.current) {
          term.scrollToBottom();
        }
        reportConsumedBytes(writeGen, consumedLen);
        const hasRemaining = writeQueueHeadRef.current < writeQueueRef.current.length;
        const hasPending = hasRemaining || inFlightWritesRef.current > 0;
        revealGateRef.current?.onWriteParsed(writeGen, hasPending);
        if (
          hasRemaining &&
          inFlightWritesRef.current < 2 &&
          rafIdRef.current === null &&
          flushTimerRef.current === null
        ) {
          if (document.hidden || bgPausedRef.current) {
            flushTimerRef.current = setTimeout(flushWriteQueue, 300);
          } else {
            rafIdRef.current = requestAnimationFrame(flushWriteQueue);
            flushTimerRef.current = setTimeout(flushWriteQueue, 200);
          }
        }
      });
    } catch {
      if (writeGen === attachGenRef.current) {
        inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1);
      }
    }

    if (
      writeQueueHeadRef.current < writeQueueRef.current.length &&
      inFlightWritesRef.current < 2
    ) {
      if (document.hidden || bgPausedRef.current) {
        flushTimerRef.current = setTimeout(flushWriteQueue, 300);
      } else {
        rafIdRef.current = requestAnimationFrame(flushWriteQueue);
        flushTimerRef.current = setTimeout(flushWriteQueue, 200);
      }
    }
  }, [
    attachGenRef,
    bgPausedRef,
    justAttachedUntilRef,
    reportConsumedBytes,
    revealGateRef,
    termRef,
  ]);

  const enqueueBytes = useCallback(
    (bytes: Uint8Array) => {
      if (document.hidden) {
        hadOutputWhileHiddenRef.current = true;
      }
      revealGateRef.current?.onBytesQueued(attachGenRef.current);
      const queue = writeQueueRef.current;
      const wasEmpty = writeQueueHeadRef.current >= queue.length;
      queue.push(bytes);
      writeQueueBytesRef.current += bytes.byteLength;
      while (
        writeQueueBytesRef.current > MAX_XTERM_WRITE_QUEUE_BYTES &&
        writeQueueHeadRef.current < queue.length - 1
      ) {
        const dropped = queue[writeQueueHeadRef.current];
        writeQueueHeadRef.current += 1;
        writeQueueBytesRef.current = Math.max(
          0,
          writeQueueBytesRef.current - dropped.byteLength
        );
      }
      if (
        inFlightWritesRef.current < 2 &&
        rafIdRef.current === null &&
        flushTimerRef.current === null
      ) {
        const nowMs = performance.now();
        if (
          shouldFlushLeadingEdgeWrite({
            hidden: document.hidden,
            bgPaused: bgPausedRef.current,
            inFlightWrites: inFlightWritesRef.current,
            wasEmpty,
            byteLength: bytes.byteLength,
            nowMs,
            lastImmediateWriteMs: lastImmediateWriteMsRef.current,
          })
        ) {
          lastImmediateWriteMsRef.current = nowMs;
          recordXtermImmediateEcho();
          flushWriteQueue();
        } else if (document.hidden || bgPausedRef.current) {
          flushTimerRef.current = setTimeout(flushWriteQueue, 300);
        } else {
          rafIdRef.current = requestAnimationFrame(flushWriteQueue);
          flushTimerRef.current = setTimeout(flushWriteQueue, 200);
        }
      }
    },
    [attachGenRef, bgPausedRef, flushWriteQueue, revealGateRef]
  );

  const resetQueue = useCallback((gen: number) => {
    writeQueueRef.current = [];
    writeQueueHeadRef.current = 0;
    writeQueueBytesRef.current = 0;
    inFlightWritesRef.current = 0;
    lastImmediateWriteMsRef.current = 0;
    pendingAckRef.current = { gen, bytes: 0 };
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (ackTimerRef.current !== null) {
      clearTimeout(ackTimerRef.current);
      ackTimerRef.current = null;
    }
  }, []);

  const hasQueuedBytes = useCallback(
    () => writeQueueHeadRef.current < writeQueueRef.current.length,
    []
  );

  const pauseRafForHidden = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
      if (
        flushTimerRef.current === null &&
        writeQueueHeadRef.current < writeQueueRef.current.length
      ) {
        flushTimerRef.current = setTimeout(flushWriteQueue, 300);
      }
    }
  }, [flushWriteQueue]);

  const consumeHadOutputWhileHidden = useCallback(() => {
    const had = hadOutputWhileHiddenRef.current;
    hadOutputWhileHiddenRef.current = false;
    return had;
  }, []);

  return {
    enqueueBytes,
    flushWriteQueue,
    flushPendingAck,
    resetQueue,
    hasQueuedBytes,
    pauseRafForHidden,
    consumeHadOutputWhileHidden,
  };
}
