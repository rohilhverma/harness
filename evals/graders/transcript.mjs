// Deterministic graders on the transcript: the harness's printed output during a run.
// Each check in a plan's "verify" list whose kind is listed here is graded by gradeTranscript.

export const TRANSCRIPT_KINDS = new Set(["transcriptCount", "answerContains", "resumedConversation"]);

// Grades one check. `transcript` is the whole run's output, `stepStartPos` where the current step's
// output starts, `taskStep` whether the step was a task. `lastConversationId` is the conversation the
// harness last printed and `resumedId` the one a resume step opened. Returns { name, pass, detail }.
export function gradeTranscript(spec, { transcript, stepStartPos, taskStep, lastConversationId, resumedId }) {
  const result = (name, pass, detail) => ({ name: spec.kind + (name ? ":" + name : ""), pass: pass === true, detail: detail ?? "" });
  switch (spec.kind) {
    case "transcriptCount": {
      const region = taskStep ? transcript.slice(stepStartPos) : transcript;
      const count = (region.match(new RegExp(spec.regex, "g")) ?? []).length;
      const pass = spec.min !== undefined ? count >= spec.min : spec.exact !== undefined ? count === spec.exact : true;
      return result(spec.regex, pass, `count=${count}${spec.min !== undefined ? " (min " + spec.min + ")" : ""}${spec.exact !== undefined ? " (exact " + spec.exact + ")" : ""}`);
    }
    case "answerContains": {
      const region = transcript.slice(stepStartPos);
      const missing = spec.needles.filter((n) => !region.includes(n));
      return result(spec.needles.join("|"), missing.length === 0, missing.length ? "missing in step output: " + missing.join(" | ") : "");
    }
    case "resumedConversation":
      return result("", lastConversationId !== undefined && lastConversationId === resumedId,
        `active conversation ${lastConversationId ?? "(none)"} vs resumed ${resumedId ?? "(none)"}`);
    default: return result(spec.kind, false, "not a transcript check");
  }
}
