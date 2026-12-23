import {
  ArrowUpRight,
  CircleCheck,
  CircleDashed,
  GitBranch,
  GitPullRequest,
  Moon,
  Play,
  Radio,
  RefreshCw,
  FileText,
  Sunrise,
  TestTubeDiagonal,
} from "lucide-react";

type MetricKey = "tested" | "gaps" | "verified" | "review";

export type HeroProps = {
  state:
    | "sample"
    | "setup"
    | "ready"
    | "running"
    | "stale"
    | "paused"
    | "completed"
    | "warning"
    | "partial";
  repo: string;
  date: string;
  metrics: Record<MetricKey, number | null>;
  duration?: string;
  activity?: string;
  onAction: () => void;
  onSample?: () => void;
  onMetric: (key: MetricKey) => void;
};

const tiles = [
  { key: "tested", label: "Mutations tested", icon: TestTubeDiagonal },
  { key: "gaps", label: "Gaps found", icon: CircleDashed },
  { key: "verified", label: "Tests verified", icon: CircleCheck },
  { key: "review", label: "Needs review", icon: GitPullRequest },
] as const;

const actions = {
  sample: { label: "Connect repository", icon: GitBranch },
  setup: { label: "Resume setup", icon: Play },
  ready: { label: "Configure night shift", icon: Moon },
  running: { label: "View live shift", icon: Radio },
  stale: { label: "Reconnect", icon: RefreshCw },
  paused: { label: "Resume shift", icon: Play },
  completed: { label: "View report", icon: FileText },
  warning: { label: "View report", icon: FileText },
  partial: { label: "View report", icon: FileText },
} as const;

function heroCopy({ state, metrics, activity }: HeroProps) {
  const { gaps, verified, review } = metrics;
  const summary = [
    verified === null
      ? "Verification unknown"
      : `${verified} ${verified === 1 ? "test" : "tests"} verified`,
    review === null
      ? "Review count unknown"
      : `${review} ${review === 1 ? "item" : "items"} to review`,
  ].join(" · ");

  switch (state) {
    case "sample":
      return {
        title: "Connect a repository to start testing.",
        detail: "View archived report",
      };
    case "setup":
      return {
        title: "Finish setting up your repository.",
        detail: activity || "Check your tools and confirm the test scope.",
      };
    case "ready":
      return {
        title: "What should we test tonight?",
        detail: "Choose the functions, time limit and model budget.",
      };
    case "running":
      return {
        title: "Testing date boundaries in date-fns.",
        detail:
          activity || "Follow the live shift to see results as they arrive.",
      };
    case "stale":
      return {
        title: "Waiting for the runner.",
        detail: activity || "Reconnect to check the latest progress.",
      };
    case "paused":
      return {
        title: "Shift paused.",
        detail: activity || "Your last checkpoint is saved.",
      };
    case "warning":
      return { title: "Completed with warnings", detail: summary + "." };
    case "partial":
      return {
        title: "Partial results are available.",
        detail: `${summary}.`,
      };
    case "completed":
      return {
        title:
          gaps === null || gaps === 0
            ? "Shift complete."
            : `${gaps} ${gaps === 1 ? "test gap" : "test gaps"} found.`,
        detail: `${gaps === null ? "Gap count unknown · " : ""}${summary}.`,
      };
  }
}

export function Hero(props: HeroProps) {
  const { state, repo, date, metrics, duration, onAction, onSample, onMetric } =
    props;
  const { title, detail } = heroCopy(props);
  const { label, icon: ActionIcon } = actions[state];
  const metadata = [
    date,
    state === "sample" && "Live workspace",
    repo,
    duration,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <HeroFrame
      metadata={metadata}
      title={title}
      detail={detail}
      live={state === "running"}
      sample={state === "sample"}
      onSample={onSample}
      action={{ label, icon: ActionIcon }}
      onAction={onAction}
      tiles={tiles}
      metrics={metrics}
      onMetric={onMetric}
    />
  );
}

export function HeroFrame<Key extends string>({
  metadata,
  title,
  detail,
  live,
  sample,
  onSample,
  action: { label, icon: ActionIcon },
  onAction,
  tiles,
  metrics,
  onMetric,
}: {
  metadata: string;
  title: string;
  detail: string;
  live?: boolean;
  sample?: boolean;
  onSample?: () => void;
  action: { label: string; icon: typeof Sunrise };
  onAction: () => void;
  tiles: readonly {
    key: Key;
    label: string;
    icon: typeof Sunrise;
    tone?: MetricKey;
  }[];
  metrics: Record<Key, number | null>;
  onMetric: (key: Key) => void;
}) {
  return (
    <section className="hero" aria-label="Night shift overview">
      <div className="hero-intro">
        <div className="hero-copy">
          <div className="hero-meta">
            <Sunrise size={17} aria-hidden="true" />
            <span>{metadata}</span>
          </div>
          <h1>{title}</h1>
          {sample && onSample ? (
            <button
              type="button"
              className="hero-sample"
              aria-label={detail}
              onClick={onSample}
            >
              {detail}
              <ArrowUpRight size={16} aria-hidden="true" />
            </button>
          ) : !sample ? (
            <p className="hero-detail" role={live ? "status" : undefined}>
              {detail}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          className="primary-action"
          aria-label={label}
          onClick={onAction}
        >
          <ActionIcon size={19} aria-hidden="true" />
          {label}
          <ArrowUpRight size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="hero-metrics">
        {tiles.map(({ key, label: metricLabel, icon: Icon, tone }) => {
          const value = metrics[key];
          return (
            <button
              key={key}
              type="button"
              className={`hero-metric hero-${tone ?? key}`}
              aria-label={`${metricLabel}: ${value ?? "unknown"}`}
              disabled={value === null}
              onClick={() => onMetric(key)}
            >
              <span className="hero-metric-label">
                <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
                {metricLabel}
              </span>
              <span className="hero-value">{value ?? "—"}</span>
              <span className="hero-arrow">
                <ArrowUpRight size={17} aria-hidden="true" />
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
