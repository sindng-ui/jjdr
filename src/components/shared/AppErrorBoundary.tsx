import React from "react";
import { AlertTriangle, Copy, RotateCcw, RefreshCw } from "lucide-react";

interface AppErrorBoundaryProps {
  scope?: "app" | "drawer";
  onReset?: () => void;
  children: React.ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorStack: string;
  copied: boolean;
}

/**
 * Zero-Blur React ErrorBoundary preventing uncaught render / unmount exceptions
 * (e.g. XTerm/WebGL teardown races) from blanking the entire application.
 */
export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: "",
      errorStack: "",
      copied: false,
    };
  }

  static getDerivedStateFromError(error: unknown): Partial<AppErrorBoundaryState> {
    const err = error instanceof Error ? error : new Error(String(error));
    return {
      hasError: true,
      errorMessage: err.message || String(error),
      errorStack: err.stack || "",
      copied: false,
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error(`[jjdr:${this.props.scope ?? "app"}] UI crash caught:`, error, info);
    if (info?.componentStack && !this.state.errorStack.includes("Component Stack")) {
      this.setState((prev) => ({
        errorStack: `${prev.errorStack}\n\nComponent Stack:${info.componentStack}`,
      }));
    }
  }

  private handleReset = () => {
    this.setState({
      hasError: false,
      errorMessage: "",
      errorStack: "",
      copied: false,
    });
    this.props.onReset?.();
  };

  private handleCopyDiagnostics = async () => {
    const diag = [
      `Scope: ${this.props.scope ?? "app"}`,
      `Time: ${new Date().toISOString()}`,
      `Error: ${this.state.errorMessage}`,
      this.state.errorStack ? `Stack:\n${this.state.errorStack}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await navigator.clipboard.writeText(diag);
      this.setState({ copied: true });
      setTimeout(() => {
        this.setState({ copied: false });
      }, 2000);
    } catch {
      // ignore clipboard failures
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isDrawer = this.props.scope === "drawer";

    return (
      <div
        className={
          isDrawer
            ? "flex-1 min-w-0 h-full flex items-center justify-center p-6"
            : "h-full w-full flex items-center justify-center p-6"
        }
        style={{ background: "var(--bg-canvas)", color: "var(--text-primary)" }}
      >
        <div
          className="w-full max-w-md rounded-[22px] p-5 flex flex-col gap-3.5"
          style={{
            background: "var(--modal-bg)",
            border: "1px solid var(--action-border)",
          }}
        >
          <div className="flex items-center gap-2.5" style={{ color: "var(--action-fg)" }}>
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <h2 className="text-sm font-bold">
              {isDrawer
                ? "터미널 드로어 렌더링 오류가 발생했습니다"
                : "화면 렌더링 오류가 발생했습니다"}
            </h2>
          </div>

          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {isDrawer
              ? "백그라운드 AI 세션은 안전하게 유지됩니다. 드로어를 복구하면 바로 다시 사용할 수 있습니다."
              : "일시적인 UI 예외가 감지되어 빈 화면 크래시를 차단했습니다. 백그라운드 AI 세션은 안전합니다."}
          </p>

          {this.state.errorMessage && (
            <pre
              className="text-[11px] font-mono-code p-2.5 rounded-xl overflow-auto max-h-28 whitespace-pre-wrap break-all"
              style={{
                background: "var(--surface-1)",
                border: "1px solid var(--divider)",
                color: "var(--text-muted)",
              }}
            >
              {this.state.errorMessage}
            </pre>
          )}

          <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
            <button
              type="button"
              onClick={() => void this.handleCopyDiagnostics()}
              className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{this.state.copied ? "진단 복사됨!" : "진단 복사"}</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={this.handleReset}
                className="jjdr-primary-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>화면 복구</span>
              </button>
              {!isDrawer && (
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ color: "var(--text-primary)" }}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>앱 새로고침</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }
}
