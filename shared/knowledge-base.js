// The knowledge-base part of `pm prompt` (DD-017). The 0.x server ran the
// knowledge-base command (qmd) itself and appended its output to the prompt. The 1.x server cannot
// reach the machine's knowledge base, so it answers with the queries in `qmdQueries`, and the
// client runs them and appends the results here, in 0.x's words.
//
// Pure ESM with no Node built-ins: the caller passes `run(query)`, which runs the command for one
// query and returns its output, or null when it fails.

/** `answer` from POST context/prompt: one query, appended when its output is not empty. */
export function appendPromptKnowledge(answer, run) {
  const { qmdQueries, ...rest } = answer;
  for (const q of qmdQueries ?? []) {
    const out = run(q);
    if (out && out.trim()) rest.prompt += `\n\n## Knowledge Base Context\n\n${out.trim()}`;
  }
  return rest;
}
