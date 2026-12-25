import { useState } from "react";
import type { FormEvent } from "react";

type AiIssue = { category: string; evidence: string; component: string; uncertainty_reason?: string };
type ReviewKind = "correction" | "missed";

export type AiReview = {
  id: number;
  created_at: string;
  kind: ReviewKind;
  issue_index: number | null;
  category: string;
  component: string;
  evidence: string;
  note: string;
};

export type AiRun = {
  id: number;
  created_at: string;
  complaint_text: string;
  reported_components: string[];
  model: string;
  prompt_prefix: string;
  components: string[];
  issues: AiIssue[];
  reviews: AiReview[];
};

const plainLabel = (value: string) => value.replace(/_/g, " ");

export default function AiRunReviewPanel({ run, path, onSaved }: {
  run: AiRun;
  path: string;
  onSaved: (review: AiReview) => void;
}) {
  const [kind, setKind] = useState<ReviewKind | null>(null);
  const [index, setIndex] = useState(0);
  const [category, setCategory] = useState("");
  const [component, setComponent] = useState("unknown");
  const [evidence, setEvidence] = useState("");
  const [note, setNote] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  function chooseIssue(issueIndex: number) {
    const issue = run.issues[issueIndex];
    setIndex(issueIndex);
    setCategory(plainLabel(issue.category));
    setComponent(issue.component);
    setEvidence(issue.evidence);
  }

  function openForm(nextKind: ReviewKind) {
    setKind(nextKind);
    setNote("");
    setStatus("");
    setError("");
    if (nextKind === "correction") {
      chooseIssue(0);
    } else {
      setCategory("");
      setComponent("unknown");
      setEvidence("");
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !kind) return;
    if (!category.trim() || !evidence.trim()) {
      setError("Enter a symptom label and quote from the original complaint.");
      return;
    }
    setSaving(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch(path + "/ai-runs/" + run.id + "/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind, issue_index: kind === "correction" ? index : null,
          category, component, evidence, note,
        }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        throw new Error(typeof data?.detail === "string" ? data.detail : "Could not save this review.");
      }
      onSaved(data as AiReview);
      setKind(null);
      setStatus("Review saved. The AI result is unchanged.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save this review.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="ai-disclosure ai-review">
      <summary>Review this run{run.reviews.length > 0 && <span className="ai-review-count">{run.reviews.length}</span>}</summary>
      <div className="ai-disclosure-body">
      {run.reviews.length > 0 && (
        <ul className="ai-issues ai-review-items">
          {run.reviews.map((review) => {
            const issue = review.issue_index === null ? undefined : run.issues[review.issue_index];
            return (
              <li key={review.id}>
                <strong>{review.kind === "correction" ? "Correction" : "Missed symptom"}: {plainLabel(review.category)}</strong>
                {issue && <p>AI had: {plainLabel(issue.category)} ({plainLabel(issue.component)})</p>}
                <p>Reviewer’s part: {plainLabel(review.component)}</p>
                <blockquote>“{review.evidence}”</blockquote>
                {review.note && <p>{review.note}</p>}
                <small>{new Date(review.created_at).toLocaleString()}</small>
              </li>
            );
          })}
        </ul>
      )}
      {status && <p role="status">{status}</p>}
      {!kind && (
        <div className="ai-action-group">
          {run.issues.length > 0 && <button type="button" className="complaint-ai-button ai-button-quiet"
            onClick={() => openForm("correction")}>Correct a label</button>}
          <button type="button" className="complaint-ai-button ai-button-quiet"
            onClick={() => openForm("missed")}>Flag a missed symptom</button>
        </div>
      )}
      {kind && (
        <form onSubmit={(event) => void save(event)}>
          <fieldset disabled={saving}>
            <legend>{kind === "correction" ? "Correct a label" : "Flag a missed symptom"}</legend>
            {kind === "correction" && (
              <label className="ai-field">AI issue to correct
                <select value={index} onChange={(event) => chooseIssue(Number(event.target.value))}>
                  {run.issues.map((issue, position) => (
                    <option key={position} value={position}>{position + 1}. {plainLabel(issue.category)}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="ai-field">Symptom label <input required maxLength={120}
              value={category} onChange={(event) => setCategory(event.target.value)} /></label>
            <label className="ai-field">Part
              <select value={component} onChange={(event) => setComponent(event.target.value)}>
                {run.components.map((part) => <option key={part} value={part}>{plainLabel(part)}</option>)}
              </select>
            </label>
            <label className="ai-field">Evidence from the original complaint
              <textarea required maxLength={2000} rows={2}
                value={evidence} onChange={(event) => setEvidence(event.target.value)} />
            </label>
            <label className="ai-field">Note (optional) <textarea placeholder="Avoid names or personal details" maxLength={1000} rows={2}
              value={note} onChange={(event) => setNote(event.target.value)} /></label>
            {error && <p role="alert">{error}</p>}
            <div className="ai-action-group">
              <button type="submit" className="complaint-ai-button">{saving ? "Saving…" : "Save review"}</button>
              <button type="button" className="complaint-ai-button ai-button-quiet"
                onClick={() => { setError(""); setKind(null); }}>Cancel</button>
            </div>
          </fieldset>
        </form>
      )}
      </div>
    </details>
  );
}
