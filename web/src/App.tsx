import { useCallback, useEffect, useState } from 'react';
import * as api from './api';
import ControlsBar from './components/Controls';
import SentenceCard from './components/SentenceCard';
import ChipBoard from './components/ChipBoard';
import FreeType from './components/FreeType';
import Feedback from './components/Feedback';
import ThemeToggle from './components/ThemeToggle';
import TimingBadge from './components/TimingBadge';
import type { Controls, GradeRes, Sentence } from './types';

// 'reviewing' is the SSE-substate of grading: model has started producing tokens.
// Generation no longer streams — pool is hit synchronously and is usually warm.
type Status = 'idle' | 'generating' | 'answering' | 'grading' | 'reviewing' | 'graded';

const DEFAULT_CONTROLS: Controls = {
  level: 'B1',
  topic: 'daily life',
  length: 'medium',
  mode: 'easy',
};

export default function App() {
  const [controls, setControls] = useState<Controls>(DEFAULT_CONTROLS);
  const [status, setStatus] = useState<Status>('idle');
  const [sentence, setSentence] = useState<Sentence | null>(null);
  const [answer, setAnswer] = useState('');
  const [feedback, setFeedback] = useState<GradeRes | null>(null);
  const [error, setError] = useState<string | null>(null);

  const busy =
    status === 'generating' || status === 'grading' || status === 'reviewing';

  const [genRtt, setGenRtt] = useState<number | null>(null);
  const [gradeRtt, setGradeRtt] = useState<number | null>(null);

  const handleGenerate = useCallback(async () => {
    setError(null);
    setFeedback(null);
    setGradeRtt(null);
    setAnswer('');
    setStatus('generating');
    try {
      const { sentence: s, roundTripMs } = await api.nextSentence({
        level: controls.level,
        topic: controls.topic,
        length: controls.length,
      });
      setSentence(s);
      setGenRtt(roundTripMs);
      setStatus('answering');
    } catch (e) {
      setError((e as Error).message);
      setStatus('idle');
    }
  }, [controls.level, controls.topic, controls.length]);

  const handleSubmit = useCallback(async () => {
    if (!sentence || !answer.trim()) return;
    setError(null);
    setStatus('grading');
    try {
      const { grade: g, roundTripMs } = await api.gradeStream(sentence.id, answer.trim(), {
        onStarted: () => setStatus(s => (s === 'grading' ? 'reviewing' : s)),
      });
      setFeedback(g);
      setGradeRtt(roundTripMs);
      setStatus('graded');
    } catch (e) {
      setError((e as Error).message);
      setStatus('answering');
    }
  }, [sentence, answer]);

  const handleNext = useCallback(() => {
    setFeedback(null);
    setAnswer('');
    void handleGenerate();
  }, [handleGenerate]);

  // Esc resets the current attempt without re-fetching.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && sentence && !busy) {
        setAnswer('');
        setFeedback(null);
        setStatus('answering');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sentence, busy]);

  const sentenceLoading = status === 'generating';

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 px-5 py-8 pb-12">
      <header className="flex items-center justify-between border-b pb-3">
        <h1 className="text-2xl font-semibold">VI → EN Practice</h1>
        <ThemeToggle />
      </header>

      <ControlsBar
        value={controls}
        busy={busy}
        onChange={setControls}
        onGenerate={handleGenerate}
      />

      {error && (
        <div className="rounded-lg border border-destructive px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      )}

      <SentenceCard
        sentence={sentenceLoading ? null : sentence}
        loading={sentenceLoading}
      />
      {sentence && !sentenceLoading && (
        <TimingBadge
          label="generate"
          serverTiming={sentence.timing}
          roundTripMs={genRtt ?? undefined}
        />
      )}

      {sentence && !sentenceLoading && status !== 'graded' && status !== 'grading' && status !== 'reviewing' && (
        controls.mode === 'easy' ? (
          <ChipBoard
            chips={sentence.chips}
            sentenceId={sentence.id}
            disabled={false}
            onChange={setAnswer}
            onSubmit={handleSubmit}
          />
        ) : (
          <FreeType
            chips={sentence.chips}
            sentenceId={sentence.id}
            value={answer}
            disabled={false}
            onChange={setAnswer}
            onSubmit={handleSubmit}
          />
        )
      )}

      {(status === 'grading' || status === 'reviewing' || status === 'graded') && (
        <>
          <Feedback
            feedback={feedback}
            loading={status === 'grading' || status === 'reviewing'}
            loadingLabel={status === 'reviewing' ? 'Reviewing…' : 'Grading…'}
            onNext={handleNext}
          />
          {feedback && (
            <TimingBadge
              label="grade"
              serverTiming={feedback.timing}
              roundTripMs={gradeRtt ?? undefined}
            />
          )}
        </>
      )}

      <footer className="mt-2 text-center text-xs text-muted-foreground">
        Esc resets attempt · ⌘↩ submits in Normal mode
      </footer>
    </div>
  );
}
