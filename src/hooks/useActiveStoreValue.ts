import { useCallback, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";

type AppState = ReturnType<typeof useAppStore.getState>;
type UiState = ReturnType<typeof useUiStore.getState>;

/**
 * Subscribes to `useAppStore` while `isActive` is true, and freezes the last
 * snapshot reference while `isActive` is false so Keep-Alive background views
 * incur zero React re-renders during background store updates.
 */
export function useActiveAppStore<T>(
  isActive: boolean,
  selector: (state: AppState) => T
): T {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const frozenRef = useRef<{ initialized: boolean; value: T }>({
    initialized: false,
    value: undefined as T,
  });

  const wrapped = useCallback(
    (state: AppState): T => {
      if (!isActive && frozenRef.current.initialized) {
        return frozenRef.current.value;
      }
      const next = selectorRef.current(state);
      frozenRef.current.initialized = true;
      frozenRef.current.value = next;
      return next;
    },
    [isActive]
  );

  return useAppStore(wrapped);
}

/**
 * Shallow-equality variant of `useActiveAppStore` for object/array projections.
 */
export function useActiveAppStoreShallow<T>(
  isActive: boolean,
  selector: (state: AppState) => T
): T {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const frozenRef = useRef<{ initialized: boolean; value: T }>({
    initialized: false,
    value: undefined as T,
  });

  const wrapped = useShallow(
    useCallback(
      (state: AppState): T => {
        if (!isActive && frozenRef.current.initialized) {
          return frozenRef.current.value;
        }
        const next = selectorRef.current(state);
        frozenRef.current.initialized = true;
        frozenRef.current.value = next;
        return next;
      },
      [isActive]
    )
  );

  return useAppStore(wrapped);
}

/**
 * Subscribes to `useUiStore` while `isActive` is true, and freezes the last
 * snapshot reference while `isActive` is false.
 */
export function useActiveUiStore<T>(
  isActive: boolean,
  selector: (state: UiState) => T
): T {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const frozenRef = useRef<{ initialized: boolean; value: T }>({
    initialized: false,
    value: undefined as T,
  });

  const wrapped = useCallback(
    (state: UiState): T => {
      if (!isActive && frozenRef.current.initialized) {
        return frozenRef.current.value;
      }
      const next = selectorRef.current(state);
      frozenRef.current.initialized = true;
      frozenRef.current.value = next;
      return next;
    },
    [isActive]
  );

  return useUiStore(wrapped);
}

/**
 * Shallow-equality variant of `useActiveUiStore` for object/array projections.
 */
export function useActiveUiStoreShallow<T>(
  isActive: boolean,
  selector: (state: UiState) => T
): T {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const frozenRef = useRef<{ initialized: boolean; value: T }>({
    initialized: false,
    value: undefined as T,
  });

  const wrapped = useShallow(
    useCallback(
      (state: UiState): T => {
        if (!isActive && frozenRef.current.initialized) {
          return frozenRef.current.value;
        }
        const next = selectorRef.current(state);
        frozenRef.current.initialized = true;
        frozenRef.current.value = next;
        return next;
      },
      [isActive]
    )
  );

  return useUiStore(wrapped);
}
