import { useEffect, useRef, useState } from "react";
import AiComplaintAnalysis from "./AiComplaintAnalysis";
import VehicleSearch from "./VehicleSearch";
import GarageStartup from "./GarageStartup";
import Garage, { GarageSidebar, vehicleTitle } from "./Garage";
import type { SavedVehicle } from "./Garage";
import type { VehicleSelection } from "./VehicleSearch";

type ComponentStat = { name: string; count: number };
type Complaint = {
  odi_number: string;
  components: string[];
  summary: string;
  date_filed: string;
  source_url: string;
};
type Recall = {
  campaign_number: string;
  component: string;
  summary: string;
  consequence: string;
  remedy: string;
  source_url: string;
};
type PatternExample = {
  odi_number: string;
  matched_phrase: string;
  summary: string;
  source_url: string;
};
type ProblemPattern = {
  key: string;
  title: string;
  description: string;
  count: number;
  odi_numbers: string[];
  matched_phrases?: Record<string, string>;
  examples: PatternExample[];
};
type VehicleSummary = SavedVehicle;
type Vehicle = VehicleSummary & {
  last_synced_at: string | null;
  complaint_count: number;
  recall_count: number;
  top_components: ComponentStat[];
  problem_patterns: ProblemPattern[];
  complaints: Complaint[];
  recalls: Recall[];
};

type ComparisonVehicle = VehicleSummary & {
  last_synced_at: string | null;
  complaint_count: number;
  recall_count: number;
};
type ComponentComparison = {
  name: string;
  left_count: number;
  right_count: number;
};
type Comparison = {
  left: ComparisonVehicle;
  right: ComparisonVehicle;
  component_comparison: ComponentComparison[];
};

const REPORT_TABS = [
  { id: "problems", label: "Problem groups" },
  { id: "complaints", label: "Complaints" },
  { id: "recalls", label: "Recalls" },
] as const;
type Tab = typeof REPORT_TABS[number]["id"];
const COMPLAINT_PAGE_SIZE = 150;

function ErrorMessage({ message }: { message: string }) {
  return (
    <div className="error" role="alert">
      {message}
    </div>
  );
}

type View = "garage" | "compare";
type GaragePane = "overview" | "find" | "report";
const RECENT_KEY = "afterbadge.recentVehicles.v1";

function readRecent(): number[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is number => Number.isSafeInteger(id) && id > 0) : [];
  } catch {
    return [];
  }
}

function sortSaved(vehicles: VehicleSummary[], recent: number[]) {
  const positions = new Map(recent.map((id, index) => [id, index]));
  return [...vehicles].sort((a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity));
}

async function fetchSavedList(): Promise<VehicleSummary[]> {
  const response = await fetch("/api/vehicles");
  if (!response.ok) throw new Error("Could not load saved vehicles.");
  return response.json();
}

async function fetchReport(id: number): Promise<Vehicle> {
  const response = await fetch("/api/vehicles/" + id);
  if (!response.ok) throw new Error("Unable to load saved vehicle.");
  return response.json();
}

export default function App() {
  const [view, setView] = useState<View>("garage");
  const [garagePane, setGaragePane] = useState<GaragePane>("overview");
  const [recent, setRecent] = useState(readRecent);
  const [initialLoading, setInitialLoading] = useState(true);
  const [selection, setSelection] = useState<VehicleSelection>({ year: "", make: "", model: "" });
  const [vehicle, setVehicle] = useState<Vehicle | null>(null);
  const [history, setHistory] = useState<VehicleSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("problems");
  const [componentFilter, setComponentFilter] = useState("ALL");
  const [patternFilter, setPatternFilter] = useState<string | null>(null);
  const [focusedComplaint, setFocusedComplaint] = useState<string | null>(null);
  const [complaintLimit, setComplaintLimit] = useState(COMPLAINT_PAGE_SIZE);
  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [comparisonLoading, setComparisonLoading] = useState(false);
  const [comparisonError, setComparisonError] = useState("");
  const comparisonRequest = useRef<AbortController | null>(null);

  function resetComparison() {
    comparisonRequest.current?.abort();
    comparisonRequest.current = null;
    setComparison(null);
    setComparisonLoading(false);
    setComparisonError("");
  }

  useEffect(() => () => comparisonRequest.current?.abort(), []);

  function navigate(next: View) {
    setView(next);
    window.scrollTo(0, 0);
  }

  function openGaragePane(pane: GaragePane) {
    setGaragePane(pane);
    navigate("garage");
  }

  function findVehicle() {
    setError("");
    openGaragePane("find");
  }

  function selectFromSidebar(id: number) {
    if (view !== "compare") {
      void chooseSaved(id, garagePane === "report" ? "report" : "overview");
      return;
    }
    const selected = String(id);
    if (selected === leftId || selected === rightId || comparisonLoading) return;
    if (!leftId) setLeftId(selected);
    else setRightId(selected);
    resetComparison();
  }

  function remember(id: number) {
    setRecent((previous) => [id, ...previous.filter((value) => value !== id)].slice(0, 500));
  }

  useEffect(() => {
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
    } catch {
      // The garage still works when storage is disabled.
    }
  }, [recent]);

  useEffect(() => {
    let active = true;
    async function openGarage() {
      try {
        const saved = await fetchSavedList();
        if (!active) return;
        setHistory(saved);
        const first = sortSaved(saved, readRecent())[0];
        if (!first) return;
        const report = await fetchReport(first.id);
        if (active) {
          setVehicle(report);
          setSelection({ make: report.make, model: report.model, year: String(report.year) });
        }
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : "Could not load saved vehicles.");
      } finally {
        if (active) setInitialLoading(false);
      }
    }
    void openGarage();
    return () => { active = false; };
  }, []);

  function openReportSection(next: Tab, filter?: { pattern?: string; complaint?: string }) {
    setTab(next);
    setComponentFilter("ALL");
    setPatternFilter(filter?.pattern ?? null);
    setFocusedComplaint(filter?.complaint ?? null);
    openGaragePane("report");
  }

  function openCompare(id?: number) {
    if (id !== undefined) {
      const selected = String(id);
      setLeftId(selected);
      if (rightId === selected) setRightId("");
      resetComparison();
    }
    navigate("compare");
  }

  async function chooseSaved(id: number, destination: "overview" | "report") {
    if (loading || initialLoading) return;
    setLoading(true);
    setError("");
    try {
      const data = await fetchReport(id);
      setVehicle(data);
      remember(data.id);
      setSelection({ make: data.make, model: data.model, year: String(data.year) });
      if (view === "compare" || garagePane !== "report") setTab("problems");
      setComponentFilter("ALL");
      setPatternFilter(null);
      setFocusedComplaint(null);
      openGaragePane(destination);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setLoading(false);
    }
  }

  async function search(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { year, make, model } = selection;
    if (loading || initialLoading || !year || !make || !model) return;
    setError("");
    setLoading(true);
    try {
      const params = new URLSearchParams({ year, make, model });
      const response = await fetch(`/api/vehicles/sync?${params}`, {
        method: "POST",
      });
      if (!response.ok) {
        let detail = "Unable to retrieve this vehicle from NHTSA.";
        try {
          detail = (await response.json()).detail || detail;
        } catch {
          /* ignore invalid body */
        }
        throw new Error(detail);
      }
      const data: Vehicle = await response.json();
      setVehicle(data);
      remember(data.id);
      setHistory((previous) => [
        data, ...previous.filter((item) => item.id !== data.id),
      ].map(({ id, make, model, year, complaint_count, recall_count }) => ({ id, make, model, year, complaint_count, recall_count })));
      resetComparison();
      setTab("problems");
      setComponentFilter("ALL");
      setPatternFilter(null);
      setFocusedComplaint(null);
      openGaragePane("overview");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setLoading(false);
    }
  }

  async function compareSaved(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setComparisonError("");
    if (!leftId || !rightId || leftId === rightId) {
      setComparisonError("Choose two different saved vehicles.");
      return;
    }
    comparisonRequest.current?.abort();
    const request = new AbortController();
    comparisonRequest.current = request;
    setComparison(null);
    setComparisonLoading(true);
    try {
      const params = new URLSearchParams({
        left_id: leftId,
        right_id: rightId,
      });
      const response = await fetch(`/api/compare?${params}`, { signal: request.signal });
      if (!response.ok) {
        let detail = "Could not compare these vehicles.";
        try {
          detail = (await response.json()).detail || detail;
        } catch {
          /* ignore invalid response */
        }
        throw new Error(detail);
      }
      const result: Comparison = await response.json();
      if (comparisonRequest.current === request && !request.signal.aborted) {
        setComparison(result);
      }
    } catch (e) {
      if (comparisonRequest.current === request && !request.signal.aborted) {
        setComparisonError(e instanceof Error ? e.message : "Comparison failed.");
      }
    } finally {
      if (comparisonRequest.current === request) {
        comparisonRequest.current = null;
        if (!request.signal.aborted) setComparisonLoading(false);
      }
    }
  }

  useEffect(() => {
    setComplaintLimit(COMPLAINT_PAGE_SIZE);
  }, [vehicle?.id, componentFilter, patternFilter, focusedComplaint]);

  useEffect(() => {
    if (view === "garage" && garagePane === "report" && tab === "complaints" && (patternFilter || focusedComplaint)) {
      document.getElementById("complaint-records-heading")?.focus();
    }
  }, [view, garagePane, tab, patternFilter, focusedComplaint]);

  const selectedPattern = vehicle?.problem_patterns?.find(
    (p) => p.key === patternFilter,
  );
  const patternIds = selectedPattern
    ? new Set(selectedPattern.odi_numbers)
    : null;
  const complaints = (vehicle?.complaints ?? []).filter(
    (c) =>
      (componentFilter === "ALL" || c.components.includes(componentFilter)) &&
      (!patternIds || patternIds.has(c.odi_number)) &&
      (!focusedComplaint || c.odi_number === focusedComplaint),
  );
  const maxCount = Math.max(
    1,
    ...(vehicle?.top_components.map((c) => c.count) ?? []),
  );

  const garageVehicles = sortSaved(history, recent);

  return (
    <div className="page">
      <GarageStartup />
      <a href="#main" className="skip-link">Skip to content</a>
      <header className="app-header">
        <div className="header wrap">
          <button type="button" className="logo" onClick={() => openGaragePane("overview")} aria-label="AfterBadge home">
            <span className="logo-mark" aria-hidden="true">AB</span>
            <span>AfterBadge</span>
          </button>
          <nav className="app-nav" aria-label="Main">
            <button type="button" aria-current={view === "garage" ? "page" : undefined}
              onClick={() => openGaragePane("overview")}>Garage</button>
            <button type="button" aria-current={view === "compare" ? "page" : undefined}
              onClick={() => openCompare()}>Compare</button>
          </nav>
          <a className="header-source" href="https://www.nhtsa.gov/nhtsa-datasets-and-apis"
            target="_blank" rel="noopener noreferrer">NHTSA data ↗</a>
        </div>
      </header>

      <main className="garage-main" id="main" tabIndex={-1}>
        <div className="garage">
          <GarageSidebar vehicles={garageVehicles} selectedId={vehicle?.id}
            compareSlots={view === "compare" ? { left: leftId, right: rightId } : undefined}
            loading={initialLoading || loading || comparisonLoading} onSelect={selectFromSidebar}
            onFind={findVehicle} onCompare={() => openCompare()} />

          {view === "compare" ? (
            <div className="garage-detail garage-inner">
              <section className="page-heading">
                <h1>Compare vehicles</h1>
                <p>Choose two saved vehicles from the sidebar or the dropdowns.</p>
              </section>
              <div className="comparison-workspace">
        <section
          className="search-panel compare-panel"
          aria-label="Compare vehicles"
        >
          <h2 className="panel-title">Choose two saved vehicles</h2>
          <form className="compare-grid" onSubmit={compareSaved}>
            <label>
              Vehicle A
              <select
                value={leftId}
                onChange={(e) => {
                  setLeftId(e.target.value);
                  resetComparison();
                }}
                required
              >
                <option value="">Select first vehicle</option>
                {garageVehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {vehicleTitle(v)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Vehicle B
              <select
                value={rightId}
                onChange={(e) => {
                  setRightId(e.target.value);
                  resetComparison();
                }}
                required
              >
                <option value="">Select second vehicle</option>
                {garageVehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {vehicleTitle(v)}
                  </option>
                ))}
              </select>
            </label>
            <button
              disabled={
                comparisonLoading ||
                history.length < 2 ||
                !leftId ||
                !rightId ||
                leftId === rightId
              }
            >
              {comparisonLoading ? "Comparing…" : "Compare"}
            </button>
          </form>
          {history.length < 2 && (
            <p className="hint">
              <button className="text-button" type="button" onClick={findVehicle}>Find a vehicle</button> to add more cars to your garage.
            </p>
          )}
          {comparisonError && <ErrorMessage message={comparisonError} />}
        </section>

        {comparison && (
          <section
            className="results comparison-results"
            aria-label="Comparison results"
          >
            <h2 className="section-heading">Comparison results</h2>
            <div className="comparison-summary-grid">
              {[comparison.left, comparison.right].map((v, i) => (
                <div className="comparison-summary" key={v.id}>
                  <span className="micro-label">
                    Vehicle {i === 0 ? "A" : "B"}
                  </span>
                  <h3>
                    {vehicleTitle(v)}
                  </h3>
                  <div className="comparison-stat">
                    <span>Consumer complaints</span>
                    <strong>{v.complaint_count}</strong>
                  </div>
                  <div className="comparison-stat">
                    <span>Recall campaigns</span>
                    <strong>{v.recall_count}</strong>
                  </div>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => void chooseSaved(v.id, "report")}
                  >
                    Open report
                  </button>
                </div>
              ))}
            </div>
            <div className="content-card">
              <h3 className="comparison-heading">
                Reported component categories
              </h3>
              <p className="muted">
                Counts represent consumer complaints mentioning each category. A
                single complaint may appear in multiple categories. The same
                number of complaints does not mean the same risk of failure.
              </p>
              {comparison.component_comparison.length === 0 ? (
                <p className="muted">
                  Neither vehicle has component-tagged complaints in the
                  imported records.
                </p>
              ) : (
                <div className="compare-table-wrap">
                  <table className="compare-table">
                    <thead>
                      <tr>
                        <th scope="col">Component</th>
                        <th scope="col">Vehicle A reports</th>
                        <th scope="col">Vehicle B reports</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparison.component_comparison.map((row) => (
                        <tr key={row.name}>
                          <th scope="row">{row.name}</th>
                          <td>{row.left_count}</td>
                          <td>{row.right_count}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="disclaimer">
              Report counts aren’t adjusted for how many cars were sold or how long they’ve been on the road.
              They can’t tell you which vehicle is more reliable.
            </div>
          </section>
        )}

              </div>
            </div>
          ) : garagePane === "overview" ? (
            <Garage vehicles={garageVehicles} vehicle={vehicle} loading={initialLoading || loading}
              error={error} onCompare={openCompare} onOpen={openReportSection} />
          ) : garagePane === "find" ? (
            <div className="garage-detail garage-inner">
              <button type="button" className="garage-link garage-back" onClick={() => openGaragePane("overview")}>← Garage overview</button>
              <section className="page-heading">
                <h1>Find a vehicle</h1>
                <p>Choose a year, make, and model to load NHTSA reports.</p>
              </section>
              <section className="search-panel" aria-label="Vehicle search">
                <VehicleSearch selection={selection} onChange={setSelection} onSearch={search}
                  submitting={initialLoading || loading} />
                {error && <ErrorMessage message={error} />}
              </section>
            </div>
          ) : (
            <div className="garage-detail garage-inner">
              <button type="button" className="garage-link garage-back" onClick={() => openGaragePane("overview")}>← Garage overview</button>
              {error && <ErrorMessage message={error} />}
              {vehicle && (
                <section className="results vehicle-detail">
            <div className="result-header">
              <div>
                <div className="micro-label">Vehicle report</div>
                <h1>{vehicleTitle(vehicle)}</h1>
              </div>
              <div className="fresh">
                <span>Last synced</span>
                <strong>
                  {vehicle.last_synced_at
                    ? new Date(vehicle.last_synced_at).toLocaleString()
                    : "Not available"}
                </strong>
              </div>
            </div>
            <div className="metrics">
              <div className="metric">
                <span>Complaints</span>
                <strong>{vehicle.complaint_count}</strong>
              </div>
              <div className="metric">
                <span>Recalls</span>
                <strong>{vehicle.recall_count}</strong>
              </div>
              <div className="metric">
                <span>Component tags</span>
                <strong>{vehicle.top_components.length}</strong>
              </div>
            </div>
            <div className="tabs" role="tablist" aria-label="Report sections">
              {REPORT_TABS.map(({ id, label }, index) => (
                <button
                  key={id}
                  id={"report-tab-" + id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  aria-controls={"report-panel-" + id}
                  tabIndex={tab === id ? 0 : -1}
                  className={tab === id ? "active" : ""}
                  onClick={() => setTab(id)}
                  onKeyDown={(event) => {
                    const count = REPORT_TABS.length;
                    const next = event.key === "ArrowRight" ? (index + 1) % count
                      : event.key === "ArrowLeft" ? (index - 1 + count) % count
                      : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : -1;
                    if (next < 0) return;
                    event.preventDefault();
                    const nextId = REPORT_TABS[next].id;
                    setTab(nextId);
                    document.getElementById("report-tab-" + nextId)?.focus();
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === "problems" && (
              <div className="pattern-layout" role="tabpanel" id="report-panel-problems" aria-labelledby="report-tab-problems">
                <div className="content-card">
                  <div className="card-heading">
                    <h3>Similar reported problems</h3>

                  </div>
                  <p className="muted">
                    Complaints with similar wording are grouped here. Open a group to read the source reports.
                  </p>
                  {!vehicle.problem_patterns ||
                  vehicle.problem_patterns.length === 0 ? (
                    <div className="pattern-empty">
                      No matches for the current problem groups. You can still
                      browse the original complaints.
                    </div>
                  ) : (
                    <div className="pattern-grid">
                      {vehicle.problem_patterns.map((p) => (
                        <article className="pattern-card" key={p.key}>
                          <div className="pattern-top">
                            <h4>{p.title}</h4>
                            <span className="pattern-count">
                              {p.count} {p.count === 1 ? "report" : "reports"}
                            </span>
                          </div>
                          <p className="muted">{p.description}</p>
                          {p.examples.length > 0 && (
                            <div className="pattern-example">
                              <span className="micro-label">
                                Sample quote
                              </span>
                              <p>“{p.examples[0].matched_phrase}”</p>
                              <a
                                href={p.examples[0].source_url}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                Original ODI #{p.examples[0].odi_number} ↗
                              </a>
                            </div>
                          )}
                          <button
                            type="button"
                            className="pattern-button"
                            onClick={() => {
                              setFocusedComplaint(null);
                              setPatternFilter(p.key);
                              setComponentFilter("ALL");
                              setTab("complaints");
                            }}
                          >
                            View {p.count} {p.count === 1 ? "complaint" : "complaints"}
                          </button>
                        </article>
                      ))}
                    </div>
                  )}
                </div>
                <div className="content-card">
                  <div className="card-heading">
                    <h3>Reported component categories</h3>

                  </div>
                  <p className="muted">
                    Select a tag to see the complaints NHTSA linked to it. One complaint can have several tags.
                  </p>
                  {vehicle.top_components.length === 0 ? (
                    <p>No reported complaints were returned for this query.</p>
                  ) : (
                    <div className="chart">
                      {vehicle.top_components.slice(0, 14).map((s) => (
                        <button
                          key={s.name}
                          className="barrow"
                          onClick={() => {
                            setComponentFilter(s.name);
                            setPatternFilter(null);
                            setFocusedComplaint(null);
                            setTab("complaints");
                          }}
                        >
                          <span className="barlabel">{s.name}</span>
                          <span className="bar-track">
                            <span
                              className="bar-fill"
                              style={{
                                width: `${(s.count / maxCount) * 100}%`,
                              }}
                            />
                          </span>
                          <strong>{s.count}</strong>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "complaints" && (
              <div className="content-card" role="tabpanel" id="report-panel-complaints" aria-labelledby="report-tab-complaints">
                <div className="card-heading">
                  <h3 id="complaint-records-heading" tabIndex={-1}>Original owner complaints</h3>
                  <select
                    aria-label="Filter by component"
                    value={componentFilter}
                    onChange={(e) => setComponentFilter(e.target.value)}
                  >
                    <option value="ALL">All components</option>
                    {vehicle.top_components.map((s) => (
                      <option key={s.name}>{s.name}</option>
                    ))}
                  </select>
                </div>
                {vehicle.complaint_count === 0 && (
                  <p className="muted">No complaints found under this model name. You can try the model family in the dropdown.</p>
                )}
                {focusedComplaint && (
                  <div className="filter-chip">
                    <span>Showing complaint <strong>ODI #{focusedComplaint}</strong></span>
                    <button type="button" onClick={() => setFocusedComplaint(null)}>Show all complaints</button>
                  </div>
                )}
                {selectedPattern && (
                  <div className="filter-chip">
                    <span>
                      Problem group:{" "}
                      <strong>{selectedPattern.title}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setPatternFilter(null)}
                    >
                      Clear group filter
                    </button>
                  </div>
                )}
                <p className="muted">
                  Showing {Math.min(complaints.length, complaintLimit)} of{" "}
                  {complaints.length} matching complaint records. Reports are
                  allegations submitted by consumers, not verified defects or
                  failure rates.
                </p>
                <div className="records">
                  {complaints.slice(0, complaintLimit).map((c) => (
                    <article className="record" key={c.odi_number}>
                      <div className="record-top">
                        <strong>ODI #{c.odi_number}</strong>
                        <span>{c.date_filed || "Date unavailable"}</span>
                      </div>
                      <div className="tags">
                        <span className="reported-parts-label">NHTSA parts</span>
                        {c.components.map((name) => (
                          <span className="tag" key={name}>
                            {name}
                          </span>
                        ))}
                      </div>
                      <p>{c.summary || "No description provided."}</p>
                      {selectedPattern?.matched_phrases?.[c.odi_number] && (
                        <p className="group-match">
                          <strong>Matched phrase</strong>{" "}
                          “{selectedPattern.matched_phrases[c.odi_number]}”
                        </p>
                      )}
                      <AiComplaintAnalysis
                        odiNumber={c.odi_number}
                        sourceUrl={c.source_url}
                      />
                    </article>
                  ))}
                </div>
                {complaints.length > complaintLimit && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setComplaintLimit((limit) => limit + COMPLAINT_PAGE_SIZE)}
                  >
                    Show more complaints
                  </button>
                )}
              </div>
            )}

            {tab === "recalls" && (
              <div className="content-card" role="tabpanel" id="report-panel-recalls" aria-labelledby="report-tab-recalls">
                <div className="card-heading">
                  <h3>Official recall campaigns</h3>
                  <span className="micro-label">
                    {vehicle.recall_count} found
                  </span>
                </div>
                {vehicle.recalls.length === 0 && (
                  <p className="muted">
                    No recalls were returned for this make/model/year. Check
                    NHTSA directly for VIN-specific status.
                  </p>
                )}
                <div className="records">
                  {vehicle.recalls.map((r) => (
                    <article className="record" key={r.campaign_number}>
                      <div className="record-top">
                        <strong>Campaign #{r.campaign_number}</strong>
                      </div>
                      <div className="tags">
                        <span className="tag">
                          {r.component || "Component not listed"}
                        </span>
                      </div>
                      <p>{r.summary}</p>
                      {r.consequence && (
                        <p>
                          <b>Potential consequence:</b> {r.consequence}
                        </p>
                      )}
                      {r.remedy && (
                        <p>
                          <b>Remedy:</b> {r.remedy}
                        </p>
                      )}
                      <a
                        href={r.source_url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        View official campaign ↗
                      </a>
                    </article>
                  ))}
                </div>
              </div>
            )}
            <div className="disclaimer">
              Complaint counts don’t measure reliability. For vehicle-specific recalls, check your VIN with NHTSA.
            </div>
          </section>
        )}
            </div>
          )}
        </div>
      </main>
      <footer className="footer wrap">
        <span>AfterBadge · By Yash Patil</span>
        <span>
          Source:{" "}
          <a
            href="https://www.nhtsa.gov/nhtsa-datasets-and-apis"
            target="_blank"
            rel="noopener noreferrer"
          >
            NHTSA Open Data ↗
          </a>{" "}
          · Not affiliated with NHTSA
        </span>
      </footer>
    </div>
  );
}
