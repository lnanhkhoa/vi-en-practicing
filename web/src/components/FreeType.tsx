import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

interface Props {
  chips: string[];
  sentenceId: string;
  value: string;
  disabled: boolean;
  onChange: (v: string) => void;
  onSubmit: () => void;
}

export default function FreeType({ chips, sentenceId, value, disabled, onChange, onSubmit }: Props) {
  const [hintLevel, setHintLevel] = useState(0);

  useEffect(() => {
    setHintLevel(0);
  }, [sentenceId]);

  const hint =
    hintLevel > 0
      ? chips.slice(0, hintLevel).join(' ') + (hintLevel < chips.length ? ' …' : '')
      : '';

  return (
    <div className="flex flex-col gap-3">
      {hint && (
        <div className="rounded-md border-l-[3px] border-primary bg-muted px-3 py-2 text-sm text-muted-foreground">
          Hint: <span className="text-foreground">{hint}</span>
        </div>
      )}
      <Textarea
        value={value}
        disabled={disabled}
        rows={3}
        placeholder="Type your English translation…"
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            if (value.trim()) onSubmit();
          }
        }}
      />
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          onClick={() => setHintLevel(Math.min(hintLevel + 1, chips.length))}
          disabled={disabled || hintLevel >= chips.length}
        >
          Hint ({hintLevel}/{chips.length})
        </Button>
        <Button onClick={onSubmit} disabled={disabled || !value.trim()}>
          Submit <span className="ml-1 text-xs opacity-70">⌘↩</span>
        </Button>
      </div>
    </div>
  );
}
