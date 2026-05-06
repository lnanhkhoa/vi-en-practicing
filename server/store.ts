// Thin facade over the Drizzle-backed repo. Existing imports still work via these names.

export {
  appendSentence as append,
  findSentenceById as findById,
  recentSentences as loadAll,
} from './db/repo';
