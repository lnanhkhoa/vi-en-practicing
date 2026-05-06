export type Level = 'A1' | 'A2' | 'B1' | 'B2' | 'C1';
export type Length = 'short' | 'medium' | 'long';
export type Mode = 'easy' | 'normal';
export type Verdict = 'correct' | 'close' | 'wrong';

export interface AiTiming {
  fetch_ms: number;
  parse_ms: number;
  total_ms: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface Sentence {
  id: string;
  vn: string;
  reference_en: string;
  chips: string[];
  notes: string;
  timing?: AiTiming;
}

export interface Mistake {
  span: string;
  issue: string;
  fix: string;
}

export interface GradeRes {
  score: number;
  verdict: Verdict;
  mistakes: Mistake[];
  alternatives: string[];
  reference: string;
  timing?: AiTiming;
}

export interface Controls {
  level: Level;
  topic: string;
  length: Length;
  mode: Mode;
}
