import { STATUS, type RequestStatus } from "@/services/hiringService";

const tones = {
  plain: "border-suite-line bg-suite-surface-muted text-suite-ink",
  positive: "border-suite-positive/40 bg-suite-positive-soft text-suite-positive",
  warning: "border-suite-warning/40 bg-suite-warning-soft text-suite-warning",
  danger: "border-suite-danger/40 bg-suite-danger-soft text-suite-danger",
};

export function HiringStatus({ status }: { status: RequestStatus }) {
  const { label, tone } = STATUS[status];
  return <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded border px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{label}</span>;
}
