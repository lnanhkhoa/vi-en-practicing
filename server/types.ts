// Shared types for VI->EN translation practice tool.

export type Level = 'A1' | 'A2' | 'B1' | 'B2' | 'C1';
export type Length = 'short' | 'medium' | 'long';
export type Verdict = 'correct' | 'close' | 'wrong';
export type SentenceStatus = 'pending' | 'served' | 'passed';

export interface PoolKey {
  level: Level;
  topic: string;
  length: Length;
}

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
  level: Level;
  topic: string;
  length: Length;
  timing?: AiTiming;
  createdAt: string;
}

export interface Attempt {
  id: string;
  sentenceId: string;
  userAnswer: string;
  score: number;
  verdict: Verdict;
  mistakes: Mistake[];
  alternatives: string[];
  timing?: AiTiming;
  createdAt: string;
}

export interface GenerateReq {
  level: Level;
  topic: string;
  length: Length;
}

export interface GenerateRes {
  id: string;
  vn: string;
  reference_en: string;
  chips: string[];
  notes: string;
}

export interface Mistake {
  span: string;
  issue: string;
  fix: string;
}

export interface GradeReq {
  id: string;
  user_answer: string;
}

export interface GradeRes {
  score: number;
  verdict: Verdict;
  mistakes: Mistake[];
  alternatives: string[];
  reference: string;
}
