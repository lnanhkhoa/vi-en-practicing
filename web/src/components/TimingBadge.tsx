import type { AiTiming } from '../types';

interface Props {
  label: string;
  serverTiming?: AiTiming;
  roundTripMs?: number;
}

// Compact pill showing AI latency + client roundtrip + token usage when available.
export default function TimingBadge({ label, serverTiming, roundTripMs }: Props) {
  if (!serverTiming && roundTripMs == null) return null;
  const tokens = serverTiming?.total_tokens
    ? ` · ${serverTiming.prompt_tokens ?? '?'}→${serverTiming.completion_tokens ?? '?'} tok`
    : '';
  const ai = serverTiming ? `AI ${serverTiming.total_ms}ms` : '';
  const rt = roundTripMs != null ? `RTT ${roundTripMs}ms` : '';
  return (
    <span
      className="self-end -mt-2 inline-flex items-center rounded-full border bg-muted px-2 py-0.5 font-mono text-[0.72rem] text-muted-foreground cursor-help"
      title={timingTitle(serverTiming, roundTripMs)}
    >
      {label} · {[ai, rt].filter(Boolean).join(' · ')}{tokens}
    </span>
  );
}

function timingTitle(t?: AiTiming, rtt?: number): string {
  const parts: string[] = [];
  if (t) parts.push(`fetch ${t.fetch_ms}ms`, `parse ${t.parse_ms}ms`, `total ${t.total_ms}ms`);
  if (rtt != null) parts.push(`client roundtrip ${rtt}ms`);
  if (t?.total_tokens) parts.push(`tokens ${t.prompt_tokens}/${t.completion_tokens}/${t.total_tokens}`);
  return parts.join(' • ');
}
