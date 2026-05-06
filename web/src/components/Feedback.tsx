import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import type { GradeRes } from '../types';

interface Props {
  feedback: GradeRes | null;
  loading: boolean;
  loadingLabel?: string;
  onNext: () => void;
}

const VERDICT_STYLES: Record<GradeRes['verdict'], { ring: string; chip: string; label: string }> = {
  correct: {
    ring: 'ring-emerald-500/40',
    chip: 'bg-emerald-500/15 text-emerald-500',
    label: 'text-emerald-500',
  },
  close: {
    ring: 'ring-amber-500/40',
    chip: 'bg-amber-500/15 text-amber-500',
    label: 'text-amber-500',
  },
  wrong: {
    ring: 'ring-red-500/40',
    chip: 'bg-red-500/15 text-red-500',
    label: 'text-red-500',
  },
};

export default function Feedback({ feedback, loading, loadingLabel, onNext }: Props) {
  if (loading) {
    return (
      <Card>
        <CardContent className="italic text-muted-foreground">
          {loadingLabel ?? 'Grading…'}
        </CardContent>
      </Card>
    );
  }
  if (!feedback) return null;

  const v = VERDICT_STYLES[feedback.verdict];

  return (
    <Card className={cn('ring-2', v.ring)}>
      <CardContent className="space-y-3">
        <div className="flex items-center gap-4">
          <div className={cn('min-w-16 rounded-lg px-3 py-1 text-center text-3xl font-bold', v.chip)}>
            {feedback.score}
          </div>
          <div className={cn('text-sm tracking-widest', v.label)}>
            {feedback.verdict.toUpperCase()}
          </div>
        </div>

        <div>
          <strong>Reference:</strong> {feedback.reference}
        </div>

        {feedback.mistakes.length > 0 && (
          <div>
            <strong>Mistakes</strong>
            <ul className="mt-1 ml-4 list-disc space-y-1">
              {feedback.mistakes.map((m, i) => (
                <li key={i}>
                  <code className="rounded bg-muted px-1">{m.span}</code> — {m.issue} →{' '}
                  <em>{m.fix}</em>
                </li>
              ))}
            </ul>
          </div>
        )}

        {feedback.alternatives.length > 0 && (
          <div>
            <strong>Alternatives</strong>
            <ul className="mt-1 ml-4 list-disc space-y-1">
              {feedback.alternatives.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex justify-end">
          <Button onClick={onNext}>Next sentence</Button>
        </div>
      </CardContent>
    </Card>
  );
}
