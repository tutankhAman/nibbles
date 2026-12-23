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
      <svg
        width="40"
        height="40"
        viewBox="0 0 40 40"
        fill="none"
        aria-hidden="true"
      >
        <g
          stroke="#291f1c"
          strokeWidth="1.15"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="9.5" cy="9.5" r="6.3" fill="#eea454" />
          <circle cx="30.5" cy="9.5" r="6.3" fill="#eea454" />
          <g fill="#f7a6a1" strokeWidth=".8">
            <circle cx="9.5" cy="9.5" r="3.45" />
            <circle cx="30.5" cy="9.5" r="3.45" />
          </g>
          <path
            fill="#f5b967"
            d="M20 5.8C11 5.8 5.2 11.3 4.4 19.2 2.6 21 2 23.5 2.5 26.2 3.6 33 10.5 36.5 20 36.5S36.4 33 37.5 26.2c.5-2.7-.1-5.2-1.9-7C34.8 11.3 29 5.8 20 5.8Z"
          />
          <path
            fill="#ffdea0"
            stroke="none"
            d="M17.1 6.6Q20 9 18.6 13.6L20 12l1.4 1.6Q20 9 22.9 6.6a19 19 0 0 0-5.8 0Z"
          />
          <path
            fill="#fff0cf"
            stroke="none"
            d="M20 23C15.8 18.6 8 18 4.9 22.7 1.4 28.2 7.3 35.9 20 35.9s18.6-7.7 15.1-13.2C32 18 24.2 18.6 20 23Z"
          />
          <path
            d="M5.4 29.5c2.4 3.4 8.2 4.8 12.1 2.6M34.6 29.5c-2.4 3.4-8.2 4.8-12.1 2.6"
            stroke="#e0ac70"
            strokeWidth=".8"
          />
          <g fill="#271f1c" stroke="none">
            <ellipse cx="12.7" cy="18.6" rx="1.85" ry="2.3" />
            <ellipse cx="27.3" cy="18.6" rx="1.85" ry="2.3" />
          </g>
          <g fill="white" stroke="none">
            <circle cx="12.15" cy="17.85" r=".72" />
            <circle cx="26.75" cy="17.85" r=".72" />
          </g>
          <g fill="#f5a29c" stroke="none">
            <ellipse cx="9.8" cy="23" rx="2.7" ry="1.45" />
            <ellipse cx="30.2" cy="23" rx="2.7" ry="1.45" />
          </g>
          <path
            fill="#f39294"
            strokeWidth=".9"
            d="M17.8 22.5c0-1.6 4.4-1.6 4.4 0 0 .8-1.5 1.9-2.2 1.9s-2.2-1.1-2.2-1.9Z"
          />
          <path d="M20 24.4v1.3m-3.4.1c.5 1.9 2.7 1.9 3.4-.1.7 2 2.9 2 3.4.1" />
          <path
            strokeWidth=".85"
            d="m8.8 25.8-7.5-1.2m7.8 3.3-7 1.2m29.1-3.3 7.5-1.2m-7.8 3.3 7 1.2"
          />
        </g>
      </svg>
      <span>Nibbles</span>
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
