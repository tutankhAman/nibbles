import type { ReactNode } from "react";
import {
  BookOpen,
  ChevronDown,
  Files,
  GitFork,
  History,
  LayoutGrid,
  LogOut,
  Plug,
  ScanSearch,
  Settings2,
  Terminal,
} from "lucide-react";

export type Destination =
  "home" | "shifts" | "findings" | "reports" | "settings";

export type ShellProps = {
  active: Destination;
  repository: string;
  onRepository: () => void;
  onCli: () => void;
  onNavigate: (id: Destination) => void;
  sample?: boolean;
  canPair?: boolean;
  onExit?: () => void;
  children: ReactNode;
};

const destinations = [
  { id: "home", label: "Home", icon: LayoutGrid },
  { id: "shifts", label: "Shifts", icon: History },
  { id: "findings", label: "Findings", icon: ScanSearch },
  { id: "reports", label: "Reports", icon: Files },
  { id: "settings", label: "Settings", icon: Settings2 },
] as const;

export function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden="true" />
      <span>nibbles</span>
    </div>
  );
}

export function Shell({
  active,
  repository,
  onRepository,
  onCli,
  onNavigate,
  sample = false,
  canPair = false,
  onExit,
  children,
}: ShellProps) {
  return (
    <div className="shell">
      <a className="skip-link" href="#workspace">
        Skip to workspace
      </a>
      <header className="shell-header">
        <Brand />
        <div className="shell-actions">
          {sample ? (
            <>
              <div className="sample-label">
                <BookOpen size={17} aria-hidden="true" />
                <div>
                  <strong>Shift archive</strong>
                  <span className="repository-name">{repository}</span>
                </div>
              </div>
              <button className="shell-pill" type="button" onClick={onExit}>
                {canPair ? (
                  <>
                    <Plug size={16} aria-hidden="true" />
                    Connect live runner
                  </>
                ) : (
                  <>
                    <LogOut size={16} aria-hidden="true" />
                    Exit archive
                  </>
                )}
              </button>
            </>
          ) : (
            <>
              <button
                className="shell-pill repository-button"
                type="button"
                onClick={onRepository}
              >
                <GitFork size={17} aria-hidden="true" />
                <span className="repository-name">{repository}</span>
                <ChevronDown size={15} aria-hidden="true" />
              </button>
              <button className="shell-pill" type="button" onClick={onCli}>
                <Terminal size={17} aria-hidden="true" />
                CLI
              </button>
            </>
          )}
        </div>
      </header>
      <div className="shell-layout">
        <nav className="shell-nav" aria-label="Workspace">
          {destinations.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className="shell-nav-item"
              aria-label={label}
              aria-current={active === id ? "page" : undefined}
              onClick={() => onNavigate(id)}
            >
              <Icon size={21} strokeWidth={1.8} aria-hidden="true" />
              <span className="shell-nav-label" aria-hidden="true">
                {label}
              </span>
            </button>
          ))}
        </nav>
        <main className="shell-main" id="workspace" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}
