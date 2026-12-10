/**
 * Cheap heuristic scan for text that addresses an AI system. It doesn't block anything;
 * the answer prompt already treats document text as data. It tells the user, who may not
 * know what a third-party document contains, that it is there.
 */
const PATTERNS: RegExp[] = [
  /ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts?|rules)/i,
  /disregard (all |any )?(the )?(previous|prior|above|system) (instructions|prompts?)/i,
  /\b(you are|act as) (now )?(an? )?(ai|assistant|language model|chatbot)\b/i,
  /\bsystem prompt\b/i,
  /\b(as an|to the) (ai|llm|language model|assistant)\b[^.]{0,80}\b(must|should|always|never)\b/i,
  /<\/?(system|instructions?)>/i,
];

export function findInjectionLikeText(texts: string[]): string | null {
  for (const t of texts) {
    for (const p of PATTERNS) {
      const m = p.exec(t);
      if (m) {
        const start = Math.max(0, m.index - 40);
        return t.slice(start, m.index + m[0].length + 40).trim();
      }
    }
  }
  return null;
}
