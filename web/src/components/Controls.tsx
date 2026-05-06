import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { Controls } from '../types';

const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1'] as const;
const LENGTHS = ['short', 'medium', 'long'] as const;
const TOPIC_SUGGESTIONS = [
  'daily life',
  'family',
  'food',
  'travel',
  'work',
  'school',
  'health',
  'shopping',
  'hobbies',
  'weather',
  'technology',
  'money',
  'sports',
  'music',
  'movies',
  'news',
];

interface Props {
  value: Controls;
  busy: boolean;
  onChange: (next: Controls) => void;
  onGenerate: () => void;
}

export default function ControlsBar({ value, busy, onChange, onGenerate }: Props) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <Label className="text-xs text-muted-foreground">Level</Label>
            <Select
              value={value.level}
              disabled={busy}
              onValueChange={v => onChange({ ...value, level: v as Controls['level'] })}
            >
              <SelectTrigger className="w-[110px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LEVELS.map(l => (
                  <SelectItem key={l} value={l}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1">
            <Label className="text-xs text-muted-foreground">Length</Label>
            <Select
              value={value.length}
              disabled={busy}
              onValueChange={v => onChange({ ...value, length: v as Controls['length'] })}
            >
              <SelectTrigger className="w-[130px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LENGTHS.map(l => (
                  <SelectItem key={l} value={l}>
                    {l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex min-w-[180px] flex-1 flex-col gap-1">
            <Label htmlFor="topic" className="text-xs text-muted-foreground">
              Topic
            </Label>
            <Input
              id="topic"
              value={value.topic}
              disabled={busy}
              placeholder="Type any topic, or pick one below"
              onChange={e => onChange({ ...value, topic: e.target.value })}
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {TOPIC_SUGGESTIONS.map(t => {
            const active = value.topic.trim().toLowerCase() === t;
            return (
              <button
                key={t}
                type="button"
                disabled={busy}
                onClick={() => onChange({ ...value, topic: t })}
                className={cn(
                  'rounded-full border px-2.5 py-1 text-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                {t}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div role="tablist" className="inline-flex overflow-hidden rounded-lg border">
            {(['easy', 'normal'] as const).map(m => {
              const active = value.mode === m;
              return (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={busy}
                  onClick={() => onChange({ ...value, mode: m })}
                  className={cn(
                    'px-3.5 py-2 text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground hover:bg-accent',
                  )}
                >
                  {m === 'easy' ? 'Easy (chips)' : 'Normal (free-type)'}
                </button>
              );
            })}
          </div>
          <Button onClick={onGenerate} disabled={busy} className="ml-auto">
            {busy ? 'Loading…' : 'New sentence'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
