import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface Props {
  chips: string[];
  sentenceId: string;
  disabled: boolean;
  onChange: (answer: string) => void;
  onSubmit: () => void;
}

// Stable shuffle keyed on sentence id so re-renders don't reshuffle.
function shuffle<T>(items: T[], seedStr: string): T[] {
  let seed = 0;
  for (const c of seedStr) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

const CHIP_BASE =
  'rounded-full border px-3 py-1.5 text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

export default function ChipBoard({ chips, sentenceId, disabled, onChange, onSubmit }: Props) {
  const shuffled = useMemo(
    () => shuffle(chips.map((text, idx) => ({ text, idx })), sentenceId),
    [chips, sentenceId],
  );
  const [placed, setPlaced] = useState<number[]>([]);

  useEffect(() => {
    setPlaced([]);
  }, [sentenceId]);

  useEffect(() => {
    onChange(placed.map(i => shuffled[i]!.text).join(' '));
  }, [placed, shuffled, onChange]);

  const place = (i: number) => {
    if (disabled || placed.includes(i)) return;
    setPlaced([...placed, i]);
  };
  const remove = (i: number) => {
    if (disabled) return;
    setPlaced(placed.filter(x => x !== i));
  };

  const available = shuffled
    .map((c, i) => ({ ...c, i }))
    .filter(c => !placed.includes(c.i));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-h-14 flex-wrap items-center gap-1.5 rounded-xl border border-dashed bg-card p-2.5">
        {placed.length === 0 ? (
          <span className="text-sm text-muted-foreground">
            Tap chips below to build your answer
          </span>
        ) : (
          placed.map(i => (
            <button
              key={`p-${i}`}
              type="button"
              onClick={() => remove(i)}
              disabled={disabled}
              className={cn(CHIP_BASE, 'border-primary bg-primary text-primary-foreground hover:opacity-90')}
            >
              {shuffled[i]!.text}
            </button>
          ))
        )}
      </div>

      <div className="flex flex-wrap gap-1.5 rounded-xl border bg-card p-2.5">
        {available.map(c => (
          <button
            key={`a-${c.i}`}
            type="button"
            onClick={() => place(c.i)}
            disabled={disabled}
            className={cn(CHIP_BASE, 'bg-muted hover:bg-accent')}
          >
            {c.text}
          </button>
        ))}
      </div>

      <div className="flex justify-end">
        <Button onClick={onSubmit} disabled={disabled || placed.length === 0}>
          Submit
        </Button>
      </div>
    </div>
  );
}
