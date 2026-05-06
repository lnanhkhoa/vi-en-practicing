import { Card, CardContent } from '@/components/ui/card';
import type { Sentence } from '../types';

interface Props {
  sentence: Sentence | null;
  loading: boolean;
  loadingLabel?: string;
}

export default function SentenceCard({ sentence, loading, loadingLabel }: Props) {
  if (loading && !sentence) {
    return (
      <Card>
        <CardContent className="italic text-muted-foreground">
          {loadingLabel ?? 'Generating…'}
        </CardContent>
      </Card>
    );
  }
  if (!sentence) {
    return (
      <Card>
        <CardContent className="text-muted-foreground">
          Pick controls and click "New sentence" to start.
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardContent>
        <div className="text-[1.35rem] font-medium leading-snug">{sentence.vn}</div>
        {sentence.notes && (
          <div className="mt-1 text-sm text-muted-foreground">{sentence.notes}</div>
        )}
      </CardContent>
    </Card>
  );
}
