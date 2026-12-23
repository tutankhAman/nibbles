import type {
  FindingsPage,
  FindingsQuery,
  Proof as ProofData,
  Report,
} from "../../../runner/src/report";

type EvidenceProps = {
  report: Report;
  sample: boolean;
};

type OpenProof = (slot: number, mutationId: string) => void;

export type FindingsProps = EvidenceProps & {
  page: FindingsPage;
  query: FindingsQuery;
  onQuery: (query: FindingsQuery) => void;
  onProof: OpenProof;
  onReport?: () => void;
};

export type ProofProps = EvidenceProps & {
  proof: ProofData;
  onBack: () => void;
  onProof?: OpenProof;
  onReport?: () => void;
  onDownload?: (proof: ProofData) => void;
};

export type MorningReportProps = EvidenceProps & {
  events?: readonly import("../../../../packages/contracts/src/timeline").TimelineEvent[];
  cleanup?: { at: string; seq: number };
  onProof: OpenProof;
  onFindings: (metric?: FindingsQuery["metric"]) => void;
  onHistory?: () => void;
  onExport?: () => void;
};
