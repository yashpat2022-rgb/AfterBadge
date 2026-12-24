import NhtsaSourceLinks from "./NhtsaSourceLinks";
import { aiOrigin } from "./lookup";
import { useState } from "react";
import AiRunReviewPanel from "./AiRunReviewPanel";
import type { AiReview, AiRun } from "./AiRunReviewPanel";

type RunPage = { runs: AiRun[]; next_before_id: number | null };
type Action = "analyze" | "history" | "rerun" | "older";

const runDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function runLabel(run: AiRun) {
  return "Run #" + run.id + " · " + runDate.format(new Date(run.created_at));
}

function RunDetails({ run, path, onReview }: {
  run: AiRun;
  path: string;
  onReview: (runId: number, review: AiReview) => void;
}) {
  return (
    <section className="ai-run-card">
      <header className="ai-run-card-header">
        <h5>Run #{run.id}</h5>
        <time dateTime={run.created_at}>{runDate.format(new Date(run.created_at))}</time>
      </header>
      {run.issues.length === 0 ? (
        <p>No clear symptoms found in this run.</p>
      ) : (
        <ul className="ai-issues">
          {run.issues.map(({ category, component, evidence, uncertainty_reason }, index) => {
            const reason = uncertainty_reason || (component === "unknown"
              ? "The report does not clearly identify a part." : "");
            return (
              <li key={index}>
                <div className="ai-issue-header">
                  <strong>{category.replace(/_/g, " ")}</strong>
                  <span className="ai-part-tag">{component === "unknown" ? "Part unknown" : component.replace(/_/g, " ")}</span>
                </div>
                <blockquote>“{evidence}”</blockquote>
                {reason && <p className="ai-uncertain"><span>Needs review</span> {reason}</p>}
              </li>
            );
          })}
        </ul>
      )}
      <details className="ai-disclosure ai-run-details">
        <summary>Original complaint used for this run</summary>
        <div className="ai-disclosure-body">
          <blockquote>{run.complaint_text}</blockquote>
        </div>
      </details>
      <details className="ai-disclosure ai-run-details">
        <summary>Technical details</summary>
        <div className="ai-disclosure-body">
          <dl>
            <dt>Model</dt><dd>{run.model}</dd>
            <dt>NHTSA tags</dt><dd>{run.reported_components.join(", ") || "None"}</dd>
            <dt>Allowed labels</dt><dd>{run.components.join(", ")}</dd>
            <dt>Prompt</dt><dd>{run.prompt_prefix}</dd>
          </dl>
        </div>
      </details>
      <AiRunReviewPanel key={run.id} run={run} path={path} onSaved={(review) => onReview(run.id, review)} />
    </section>
  );
}

export default function AiComplaintAnalysis({
  odiNumber,
  sourceUrl, hasRun, aiReady, onResult,
}: { odiNumber: string; sourceUrl: string; hasRun?: boolean; aiReady: boolean; onResult: (id: string) => void }) {
  const panelId = "complaint-analysis-" + odiNumber;
  const path = "/api/complaints/" + encodeURIComponent(odiNumber);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [runs, setRuns] = useState<AiRun[]>([]);
  const [nextBeforeId, setNextBeforeId] = useState<number | null>(null);
  const [comparing, setComparing] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const [right, setRight] = useState<number | null>(null);

  async function getJson<T>(url: string, method = "GET"): Promise<T> {
    const response = await fetch(url, { method });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.detail || "Could not load AI run data.");
    return data;
  }

  async function act(action: Action) {
    if (busy) return;
    setExpanded(true);
    setBusy(action);
    setError("");
    setNotice("");
    try {
      if (action === "older" && nextBeforeId !== null) {
        const page = await getJson<RunPage>(path + "/ai-runs?before_id=" + nextBeforeId);
        setRuns((previous) => [...previous, ...page.runs]);
        setNextBeforeId(page.next_before_id);
        return;
      }
      let selectedRun: AiRun | null = null;
      if (action === "analyze" || action === "rerun") {
        try {
          const result = await getJson<{ run: AiRun | null; cached: boolean }>(
            aiOrigin + path + "/analyze" + (action === "rerun" ? "?rerun=true" : ""), "POST",
          );
          selectedRun = result.run;
          if (selectedRun) onResult(odiNumber);
          setNotice(!selectedRun ? "No complaint text to analyze." : result.cached ? "Showing saved analysis." : "Run saved.");
        } catch (failure) {
          const message = failure instanceof TypeError ? "AfterBadge lost its connection to the local AI service." :
            failure instanceof Error ? failure.message : "Couldn’t run analysis.";
          const saved = await getJson<RunPage>(path + "/ai-runs");
          if (!saved.runs.length) throw new Error(message);
          setRuns(saved.runs);
          setNextBeforeId(saved.next_before_id);
          setLeft(saved.runs[0].id);
          setRight(saved.runs[1]?.id ?? null);
          setComparing(false);
          setNotice(message + " Showing the last saved analysis.");
          return;
        }
      }
      const page = await getJson<RunPage>(path + "/ai-runs");
      setRuns(page.runs);
      setNextBeforeId(page.next_before_id);
      const primary = selectedRun?.id ?? page.runs[0]?.id ?? null;
      setLeft(primary);
      setRight(page.runs.find((run) => run.id !== primary)?.id ?? null);
      if (page.runs.length < 2) setComparing(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not load AI run data.");
    } finally {
      setBusy(null);
    }
  }

  function appendReview(runId: number, review: AiReview) {
    setRuns((previous) => previous.map((run) => run.id === runId
      ? { ...run, reviews: [...run.reviews, review] } : run));
  }

  const leftRun = runs.find((run) => run.id === left);
  const rightRun = runs.find((run) => run.id === right);

  return (
    <>
      <div className="complaint-actions">
        <NhtsaSourceLinks id={odiNumber} rawUrl={sourceUrl} label="View original NHTSA record" />
        <div className="ai-action-group">
          <button type="button" className="complaint-ai-button ai-button-quiet" disabled={busy !== null}
            onClick={() => expanded ? setExpanded(false) : void act("history")}
            aria-controls={panelId} aria-expanded={expanded}>
            {expanded ? "Hide analysis" : hasRun || runs.length ? "View saved analysis" : "Run history"}
          </button>
          {aiReady ? <button type="button" className="complaint-ai-button" disabled={busy !== null}
            onClick={() => void act("analyze")} aria-controls={panelId}>
            {busy === "analyze" ? "Analyzing…" : "Analyze with AI"}
          </button> : <span className="ai-analysis-note" role="status">New AI runs paused</span>}
        </div>
      </div>

      <div id={panelId} className="ai-analysis" hidden={!expanded} aria-busy={busy !== null}>
        <header className="ai-panel-header">
          <div>
            <h4>AI analysis</h4>
            {runs.length > 0 && <span className="ai-history-count">{nextBeforeId !== null ? runs.length + "+" : runs.length} saved {runs.length === 1 ? "run" : "runs"}</span>}
          </div>
          {runs.length > 0 && (
            <div className="ai-action-group">
              {runs.length > 1 && (
                <button type="button" className="complaint-ai-button ai-button-quiet"
                  aria-pressed={comparing} disabled={busy !== null}
                  onClick={() => setComparing((value) => !value)}>
                  {comparing ? "Show one run" : "Compare runs"}
                </button>
              )}
              {aiReady && <button type="button" className="complaint-ai-button ai-button-quiet" disabled={busy !== null}
                onClick={() => void act("rerun")}>Run again</button>}
            </div>
          )}
        </header>

        <div aria-live="polite" className="ai-messages">
          {busy && <p>{busy === "analyze" || busy === "rerun" ? "Analyzing this report…" : "Loading saved runs…"}</p>}
          {error && <p role="alert">{error}</p>}
          {notice && <p>{notice}</p>}
        </div>
        {!busy && runs.length === 0 && !error && !notice && <p className="ai-empty">No saved runs yet.</p>}
        {runs.length > 0 && (
          <>
            <div className={"ai-run-grid" + (comparing ? " ai-run-grid-compare" : "")}>
              <div className="ai-run-column">
                {runs.length > 1 && (
                  <label className="ai-field">{comparing ? "First run" : "Saved run"}
                    <select value={left ?? ""} onChange={(event) => {
                      const id = Number(event.target.value);
                      setLeft(id);
                      if (id === right) setRight(left);
                    }}>
                      {runs.map((run) => <option key={run.id} value={run.id}>{runLabel(run)}</option>)}
                    </select>
                  </label>
                )}
                {leftRun && <RunDetails run={leftRun} path={path} onReview={appendReview} />}
              </div>
              {comparing && runs.length > 1 && (
                <div className="ai-run-column">
                  <label className="ai-field">Compare with
                    <select value={right ?? ""} onChange={(event) => setRight(Number(event.target.value))}>
                      {runs.filter((run) => run.id !== left).map((run) => (
                        <option key={run.id} value={run.id}>{runLabel(run)}</option>
                      ))}
                    </select>
                  </label>
                  {rightRun && <RunDetails run={rightRun} path={path} onReview={appendReview} />}
                </div>
              )}
            </div>
            <footer className="ai-panel-footer">
              <p className="ai-analysis-note">AI labels describe symptoms, not confirmed causes. Check the supporting quote before relying on a label.</p>
              {nextBeforeId !== null && (
                <button type="button" className="complaint-ai-button ai-button-quiet" disabled={busy !== null}
                  onClick={() => void act("older")}>Load older runs</button>
              )}
            </footer>
          </>
        )}
      </div>
    </>
  );
}
