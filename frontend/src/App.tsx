import NhtsaSourceLinks from "./NhtsaSourceLinks";
import { lookupAvailable, separateLookup, syncReports } from "./lookup";
import { bands, compareText, groupMiles, matches } from "./insights";
import { Mileage, ReportActions } from "./ReportTools";
import { useMemo, useEffect, useRef, useState } from "react";
import AiComplaintAnalysis from "./AiComplaintAnalysis";
import VehicleSearch from "./VehicleSearch";
import GarageStartup from "./GarageStartup";
import Garage, { GarageSidebar, formatSyncDate, vehicleTitle } from "./Garage";
import type { SavedVehicle } from "./Garage";
import type { VehicleSelection } from "./VehicleSearch";

type ComponentStat = { name: string; count: number };
type Complaint = {
  has_run?: boolean;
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
const COMPLAINT_PAGE_SIZE = 30;

function ErrorMessage({ message }: { message: string }) {
  return (
    <div className="error" role="alert">
      {message}
    </div>
  );
}

type View = "garage" | "compare";
type GaragePane = "welcome" | "overview" | "find" | "report";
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

async function fetchSavedList() {
  const response = await fetch("/api/vehicles");
  if (!response.ok) throw new Error("Could not load saved vehicles.");
  return { saved: await response.json() as VehicleSummary[], offline: response.headers.get("X-AfterBadge-Mode") === "saved" };
}

async function fetchReport(id: number, signal: AbortSignal): Promise<Vehicle> {
  const response = await fetch("/api/vehicles/" + id, { signal });
  if (!response.ok) throw new Error("Unable to load saved vehicle.");
  return response.json();
}

export default function App() {
  const [view, setView] = useState<View>("garage");
  const [garagePane, setGaragePane] = useState<GaragePane>("welcome");
  const [recent, setRecent] = useState(readRecent);
  const [initialLoading, setInitialLoading] = useState(true);
  const [selection, setSelection] = useState<VehicleSelection>({ year: "", make: "", model: "" });
  const [vehicle, setVehicle] = useState<Vehicle | null>(null);
  const [savedOnly, setSavedOnly] = useState(false);
  const [savedRuns, setSavedRuns] = useState<Set<string>>(() => new Set());
  const [aiReady, setAiReady] = useState(false);
  const [lookupOnline, setLookupOnline] = useState(false);
  const savedReportsOnly = separateLookup ? !lookupOnline : savedOnly;

  useEffect(() => {
    let active = true;
    async function check() {
      const [online, ai] = await Promise.all([lookupAvailable(), lookupAvailable("ai")]);
      if (active) {
        setLookupOnline(online);
        setAiReady(ai);
      }
    }
    void check();
    const timer = window.setInterval(check, 10000);
    window.addEventListener("focus", check);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, []);
  const [history, setHistory] = useState<VehicleSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [backgroundNotice, setBackgroundNotice] = useState("");
  const [reportError, setReportError] = useState("");
  const [pendingVehicleId, setPendingVehicleId] = useState<number | null>(null);
  const [selectedVehicleId, setSelectedVehicleId] = useState<number | null>(null);
  const [refreshingId, setRefreshingId] = useState<number | null>(null);
  const [garageAttempt, setGarageAttempt] = useState(0);
  const [selectedComplaintId, setSelectedComplaintId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("problems");
  const [query,setQuery] = useState("");
  const [range,setRange] = useState<number|null>(null);
  const groups = useMemo(() => groupMiles(vehicle?.complaints ?? []), [vehicle]);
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
  const reportRequest = useRef<AbortController | null>(null);
  const reportCache = useRef(new Map<number, Vehicle>());
  const navigationVersion = useRef(0);
  const syncInFlight = useRef(false);
  const [compareTarget, setCompareTarget] = useState<"left" | "right" | null>("left");

  function resetComparison() {
    comparisonRequest.current?.abort();
    comparisonRequest.current = null;
    setComparison(null);
    setComparisonLoading(false);
    setComparisonError("");
  }

  useEffect(() => () => {
    comparisonRequest.current?.abort();
    reportRequest.current?.abort();
  }, []);

  function navigate(next: View) {
    setDrawerOpen(false);
    navigationVersion.current += 1;
    setError("");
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
    const target = compareTarget ?? (!leftId ? "left" : !rightId ? "right" : null);
    if (!target) {
      setComparisonError("Choose Vehicle A or Vehicle B before replacing a selection.");
      return;
    }
    if (target === "left") {
      setLeftId(selected);
      if (rightId === selected) setRightId(leftId);
      setCompareTarget(rightId && rightId !== selected ? null : "right");
    } else {
      setRightId(selected);
      if (leftId === selected) setLeftId(rightId);
      setCompareTarget(leftId && leftId !== selected ? null : "left");
    }
    resetComparison();
  }

  function clearComplaintFilters() {
    setQuery("");
    setRange(null);
    setComponentFilter("ALL");
    setPatternFilter(null);
    setFocusedComplaint(null);
    setSelectedComplaintId(null);
  }

  function resetReportFilters() {
    clearComplaintFilters();
    setComplaintLimit(COMPLAINT_PAGE_SIZE);
  }

  async function loadSaved(id: number) {
    reportRequest.current?.abort();
    reportRequest.current = null;
    setSelectedVehicleId(id);
    setReportError("");
    const cached = reportCache.current.get(id);
    if (cached) {
      setVehicle(cached);
      setPendingVehicleId(null);
      return;
    }
    const request = new AbortController();
    reportRequest.current = request;
    setVehicle(null);
    setPendingVehicleId(id);
    try {
      const data = await fetchReport(id, request.signal);
      if (reportRequest.current !== request || request.signal.aborted) return;
      reportCache.current.set(data.id, data);
      setVehicle(data);
    } catch (failure) {
      if (reportRequest.current === request && !request.signal.aborted) {
        setReportError(failure instanceof Error ? failure.message : "Could not load this report.");
      }
    } finally {
      if (reportRequest.current === request) {
        reportRequest.current = null;
        setPendingVehicleId(null);
      }
    }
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
    setInitialLoading(true);
    setListError("");
    async function openGarage() {
      try {
        const { saved, offline } = await fetchSavedList();
        if (!active) return;
        setSavedOnly(offline);
        setHistory(saved);
      } catch (failure) {
        if (active) setListError(failure instanceof Error ? failure.message : "Could not load saved vehicles.");
      } finally {
        if (active) setInitialLoading(false);
      }
    }
    void openGarage();
    return () => { active = false; };
  }, [garageAttempt]);

  function openReportSection(next: Tab, filter?: { pattern?: string; complaint?: string }) {
    setTab(next);
    setQuery("");
    setRange(null);
    setComponentFilter("ALL");
    setPatternFilter(filter?.pattern ?? null);
    setFocusedComplaint(filter?.complaint ?? null);
    setSelectedComplaintId(filter?.complaint ?? null);
    openGaragePane("report");
  }

  function openCompare(id?: number) {
    if (id !== undefined) {
      const selected = String(id);
      setLeftId(selected);
      if (rightId === selected) setRightId("");
      setCompareTarget(!rightId || rightId === selected ? "right" : null);
      resetComparison();
    }
    navigate("compare");
  }

  async function chooseSaved(id: number, destination: "overview" | "report") {
    const saved = history.find((entry) => entry.id === id);
    if (saved) setSelection({ make: saved.make, model: saved.model, year: String(saved.year) });
    remember(id);
    if (view === "compare" || garagePane !== "report") setTab("problems");
    resetReportFilters();
    openGaragePane(destination);
    await loadSaved(id);
  }

  async function syncVehicle(lookup: VehicleSelection, refreshId?: number) {
    const { year, make, model } = lookup;
    if (syncInFlight.current || !year || !make || !model) return;
    syncInFlight.current = true;
    const before = navigationVersion.current;
    setError("");
    setBackgroundNotice("");
    setLoading(true);
    setRefreshingId(refreshId ?? null);
    try {
      const params = new URLSearchParams({ year, make, model });
      const response = await syncReports(params);
      if (!response.ok) {
        let detail = "Unable to retrieve this vehicle from NHTSA.";
        try { detail = (await response.json()).detail || detail; } catch { /* invalid response body */ }
        throw new Error(detail);
      }
      const data: Vehicle & { fallback?: boolean } = await response.json();
      const fallbackMessage = `Couldn’t refresh ${vehicleTitle(data)}. Showing the last saved report.`;
      if (data.fallback) setBackgroundNotice(fallbackMessage);
      reportCache.current.set(data.id, data);
      setHistory((previous) => [
        data, ...previous.filter((item) => item.id !== data.id),
      ].map(({ id, make, model, year, complaint_count, recall_count }) => ({ id, make, model, year, complaint_count, recall_count })));
      if (refreshId !== undefined) {
        resetComparison();
        setVehicle((current) => current?.id === data.id ? data : current);
        if (!data.fallback && navigationVersion.current !== before) setBackgroundNotice(`${vehicleTitle(data)} refreshed.`);
      } else if (navigationVersion.current === before) {
        reportRequest.current?.abort();
        reportRequest.current = null;
        setPendingVehicleId(null);
        setSelectedVehicleId(data.id);
        setReportError("");
        setVehicle(data);
        remember(data.id);
        setSelection({ make: data.make, model: data.model, year: String(data.year) });
        setTab("problems");
        resetReportFilters();
        openGaragePane("overview");
      } else if (!data.fallback) {
        setBackgroundNotice(`${vehicleTitle(data)} added to your garage.`);
      }
    } catch (failure) {
      if (refreshId !== undefined && separateLookup && !(await lookupAvailable())) {
        setLookupOnline(false);
        setBackgroundNotice("Live updates paused. Your saved report is still available.");
        return;
      }
      const message = failure instanceof Error ? failure.message : "Request failed.";
      if (navigationVersion.current === before) setError(message);
      else setBackgroundNotice(`Could not load ${year} ${make} ${model}: ${message}`);
    } finally {
      syncInFlight.current = false;
      setLoading(false);
      setRefreshingId(null);
    }
  }

  function refreshVehicle() {
    if (!vehicle) return;
    void syncVehicle({ year: String(vehicle.year), make: vehicle.make, model: vehicle.model }, vehicle.id);
  }

  async function search(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { year, make, model } = selection;
    if (loading || initialLoading || !year || !make || !model) return;
    const existing = history.find((entry) => String(entry.year) === year &&
      entry.make.toUpperCase() === make.toUpperCase() && entry.model.toUpperCase() === model.toUpperCase());
    if (existing) {
      await chooseSaved(existing.id, "overview");
      return;
    }
    if (savedReportsOnly) {
      setError("Live updates paused. Choose a vehicle from your Garage.");
      return;
    }
    await syncVehicle(selection);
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
  }, [vehicle?.id, query, range, componentFilter, patternFilter, focusedComplaint]);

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
      (range === null || groups[range].has(c.odi_number)) &&
      (!query || matches(c,query)) &&
      (componentFilter === "ALL" || c.components.includes(componentFilter)) &&
      (!patternIds || patternIds.has(c.odi_number)) &&
      (!focusedComplaint || c.odi_number === focusedComplaint),
  );
  const activeComplaint = complaints.find((c) => c.odi_number === selectedComplaintId) ?? complaints[0];

  function selectComplaint(odiNumber: string) {
    setSelectedComplaintId(odiNumber);
    if (window.matchMedia("(max-width: 1050px)").matches) {
      requestAnimationFrame(() => {
        document.querySelector(".complaint-reader")?.scrollIntoView({
          block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
      });
    }
  }
  const hasComplaintFilters = range !== null || !!query || componentFilter !== "ALL" || Boolean(patternFilter || focusedComplaint);
  const pendingVehicle = history.find((entry) => entry.id === pendingVehicleId);
  const selectedVehicle = history.find((entry) => entry.id === selectedVehicleId);
  const maxCount = Math.max(
    1,
    ...(vehicle?.top_components.map((c) => c.count) ?? []),
  );

  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerToggle = useRef<HTMLButtonElement>(null);
  const reportArea = useRef<HTMLElement>(null);

  function closeDrawer() {
    setDrawerOpen(false);
    drawerToggle.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!drawerOpen) return;
    const small = window.matchMedia("(max-width: 960px)");
    const area = reportArea.current;
    function update() {
      if (area) area.inert = small.matches;
    }
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) closeDrawer();
    }
    update();
    small.addEventListener("change", update);
    document.addEventListener("keydown", dismiss);
    return () => {
      if (area) area.inert = false;
      small.removeEventListener("change", update);
      document.removeEventListener("keydown", dismiss);
    };
  }, [drawerOpen]);
  const garageVehicles = sortSaved(history, recent);

  // The introduction is a separate screen; the Garage stays out of the
  // way until the visitor chooses to begin.
  if (view === "garage" && garagePane === "welcome") {
    return (
      <div className="page welcome-page">
        <GarageStartup />
        <main className="welcome-main" id="main" tabIndex={-1}>
          <div className="welcome-content">
            <h1 className="welcome-logo">
              <span className="logo-mark welcome-mark" aria-hidden="true">AB</span>
              <span>AfterBadge</span>
            </h1>
            <p>Explore vehicle complaints, recalls and recurring issues using public NHTSA data. Compare vehicles and use AI to make sense of owner reports.</p>
            <button type="button" className="welcome-cta" onClick={() => {
              setSelection({ year: "", make: "", model: "" });
              openGaragePane("find");
              requestAnimationFrame(() => document.getElementById("main")?.focus({ preventScroll: true }));
            }}>Let's go <span aria-hidden="true">→</span></button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className={drawerOpen ? "page drawer-open" : "page"}>
      <GarageStartup />
      <a href="#main" className="skip-link">Skip to content</a>
      <header className="app-header">
        <div className="header wrap">
          <div className="garage-tools">
            <button type="button" className="garage-switch" ref={drawerToggle} role="switch" aria-checked={drawerOpen} aria-controls="garage-drawer"
              title={drawerOpen ? "Close Garage" : "Open Garage"} onClick={() => setDrawerOpen(open => !open)}>
              <span className="garage-switch-track" aria-hidden="true"><span className="garage-switch-thumb" /></span>
              <span>Garage</span>
            </button>
            <button type="button" className="find-vehicle-action" onClick={findVehicle}>
              <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="M10 3v14M3 10h14" strokeLinecap="round"/>
              </svg>
              Find a vehicle
            </button>
          </div>
          <button type="button" className="logo" onClick={() => { setSelection({ year: "", make: "", model: "" }); findVehicle(); }} aria-label="AfterBadge home">
            <span className="logo-mark" aria-hidden="true">AB</span>
            <span>AfterBadge</span>
          </button>
          <nav className="app-nav" aria-label="Main">
            <button type="button" aria-current={view === "compare" ? "page" : undefined}
              onClick={() => openCompare()}>Compare</button>
          </nav>
        </div>
      </header>

      {drawerOpen && <div className="drawer-shade" aria-hidden="true" onClick={closeDrawer} />}
      <div id="garage-drawer" aria-hidden={!drawerOpen}>
        <GarageSidebar vehicles={garageVehicles} selectedId={selectedVehicleId ?? undefined}
          compareSlots={view === "compare" ? { left: leftId, right: rightId } : undefined}
          loading={initialLoading} pendingId={pendingVehicleId ?? undefined}
          onClose={closeDrawer}
          onSelect={id => { closeDrawer(); selectFromSidebar(id); }}
          onCompare={() => { closeDrawer(); openCompare(); }} />
      </div>
      <main ref={reportArea} className={view === "garage" && garagePane === "find" ? "garage-main find-main" : "garage-main"} id="main" tabIndex={-1}>
        <div className="garage">
          {backgroundNotice && <div className="garage-notice"><p role="status">{backgroundNotice}</p>
            <button type="button" aria-label="Dismiss update" onClick={() => setBackgroundNotice("")}>×</button></div>}

          {view === "compare" ? (
            <div className="garage-detail garage-inner pane-enter" key="compare">
              <section className="page-heading">
                <h1>Compare vehicles</h1>
                <p>Choose a slot, then select a vehicle in your garage or use the dropdown.</p>
              </section>
              <div className="comparison-workspace">
        <section
          className="search-panel compare-panel"
          aria-label="Compare vehicles"
        >
          <h2 className="panel-title">Choose two saved vehicles</h2>
          <div className="compare-controls">
            <div className="slot-selector" role="group" aria-label="Assign saved vehicle to">
              <button type="button" aria-pressed={compareTarget === "left"} onClick={() => { setCompareTarget("left"); setComparisonError(""); }}>Set A</button>
              <button type="button" aria-pressed={compareTarget === "right"} onClick={() => { setCompareTarget("right"); setComparisonError(""); }}>Set B</button>
            </div>
            <button type="button" className="secondary-button" disabled={!leftId && !rightId}
              onClick={() => { setLeftId(rightId); setRightId(leftId); setCompareTarget(!rightId ? "left" : !leftId ? "right" : null); resetComparison(); }}>Swap</button>
            <button type="button" className="text-button" disabled={!leftId && !rightId}
              onClick={() => { setLeftId(""); setRightId(""); setCompareTarget("left"); resetComparison(); }}>Clear</button>
          </div>
          <p className="hint slot-hint" role="status">{compareTarget ? `Select a saved vehicle for slot ${compareTarget === "left" ? "A" : "B"}.` : "Both slots selected. Choose Set A or Set B to replace a vehicle."}</p>
          <form className="compare-grid" onSubmit={compareSaved}>
            <label>
              Vehicle A
              <select
                value={leftId}
                onChange={(e) => {
                  setLeftId(e.target.value);
                  setCompareTarget(!e.target.value ? "left" : rightId ? null : "right");
                  resetComparison();
                }}
                required
              >
                <option value="">Select first vehicle</option>
                {garageVehicles.map((v) => (
                  <option key={v.id} value={v.id} disabled={rightId === String(v.id)}>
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
                  setCompareTarget(!e.target.value ? "right" : leftId ? null : "left");
                  resetComparison();
                }}
                required
              >
                <option value="">Select second vehicle</option>
                {garageVehicles.map((v) => (
                  <option key={v.id} value={v.id} disabled={leftId === String(v.id)}>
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
            <p className="compare-insight">{compareText(comparison)} These shares describe complaints, not failure rates.</p>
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
                        <th scope="col">{vehicleTitle(comparison.left)}</th>
                        <th scope="col">{vehicleTitle(comparison.right)}</th>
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
            <Garage savedOnly={savedReportsOnly} key="overview" vehicles={garageVehicles} vehicle={vehicle} loading={initialLoading || pendingVehicleId !== null}
              pendingName={pendingVehicle ? vehicleTitle(pendingVehicle) : undefined}
              error={listError || reportError || error}
              onRetry={listError ? () => setGarageAttempt((attempt) => attempt + 1) : reportError && selectedVehicleId !== null ? () => void loadSaved(selectedVehicleId) : undefined}
              refreshing={vehicle?.id === refreshingId} refreshDisabled={loading}
              onRefresh={refreshVehicle} onCompare={openCompare} onOpen={openReportSection} />
          ) : garagePane === "find" ? (
            <div className="garage-detail garage-inner garage-find pane-enter" key="find">
              <section className="page-heading">
                <h1>Find a vehicle</h1>
                <p>{savedReportsOnly ? "Live updates paused. Choose a saved vehicle." : "Choose a year, make, and model to load NHTSA reports."}</p>
              </section>
              <section className="search-panel" aria-label="Vehicle search">
                <VehicleSearch savedOnly={savedReportsOnly} onImported={id => { remember(id); openGaragePane("overview"); resetReportFilters(); setTab("problems"); void loadSaved(id); setGarageAttempt(n => n + 1); }} selection={selection} onChange={setSelection} onSearch={search}
                  submitting={initialLoading || loading} />
                {loading && <p className="loading-notice" role="status">Fetching reports from NHTSA. You can keep browsing while this finishes.</p>}
                {listError && <div className="garage-error"><ErrorMessage message={listError} /><button type="button" className="secondary-button" onClick={() => setGarageAttempt(n => n + 1)}>Try again</button></div>}
                {error && <ErrorMessage message={error} />}
              </section>
            </div>
          ) : (
            <div className="garage-detail garage-inner pane-enter" key="report">
              <button type="button" className="garage-link garage-back" onClick={() => openGaragePane("overview")}>← Garage overview</button>
              {(reportError || error) && <ErrorMessage message={reportError || error} />}
              {reportError && selectedVehicleId !== null && <button type="button" className="secondary-button" onClick={() => void loadSaved(selectedVehicleId)}>Retry report</button>}
              {pendingVehicleId !== null && <div className="garage-empty" role="status"><h1>Loading {pendingVehicle ? vehicleTitle(pendingVehicle) : "vehicle"}…</h1><div className="report-skeleton" aria-hidden="true"><span /><span /><span /></div></div>}
              {!vehicle && pendingVehicleId === null && !reportError && <p className="muted">Select a saved vehicle to view its report{selectedVehicle ? ` for ${vehicleTitle(selectedVehicle)}` : ""}.</p>}
              {vehicle && (
                <section className="results vehicle-detail">
            <div className="result-header">
              <div>
                <div className="micro-label">Vehicle report</div>
                <h1>{vehicleTitle(vehicle)}</h1>
                <ReportActions key={vehicle.id} vehicle={vehicle} groups={groups} />
              </div>
              <div className="report-refresh">
                <div className="fresh"><span>{savedReportsOnly ? "Saved report" : "Last synced"}</span><strong>{formatSyncDate(vehicle.last_synced_at)}</strong></div>
                {!savedReportsOnly && <button type="button" className="secondary-button" disabled={loading} onClick={refreshVehicle}>{refreshingId === vehicle.id ? "Refreshing…" : "Refresh reports"}</button>}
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
                              <NhtsaSourceLinks id={p.examples[0].odi_number} rawUrl={p.examples[0].source_url}
                                label={`Original ODI #${p.examples[0].odi_number}`} />
                            </div>
                          )}
                          <button
                            type="button"
                            className="pattern-button"
                            onClick={() => {
                              setFocusedComplaint(null);
                              setSelectedComplaintId(null);
                              setPatternFilter(p.key);
                              setQuery("");
                              setRange(null);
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
                <Mileage vehicle={vehicle} groups={groups} onSelect={index => {
                  openReportSection("complaints");
                  setRange(index);
                }} />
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
                            setQuery("");
                            setRange(null);
                            setComponentFilter(s.name);
                            setSelectedComplaintId(null);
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
              <div className="content-card complaint-desk" role="tabpanel" id="report-panel-complaints" aria-labelledby="report-tab-complaints">
                <div className="card-heading">
                  <h3 id="complaint-records-heading" tabIndex={-1}>Owner complaints</h3>
                  <select aria-label="Filter by component" value={componentFilter}
                    onChange={(e) => { setComponentFilter(e.target.value); setFocusedComplaint(null); setSelectedComplaintId(null); }}>
                    <option value="ALL">All components</option>
                    {vehicle.top_components.map((stat) => <option key={stat.name}>{stat.name}</option>)}
                  </select>
                </div>
                <input className="report-search" type="search" aria-label="Search complaints" placeholder="Search by keyword, part or ODI number" value={query}
                  onChange={e => { setQuery(e.target.value); setSelectedComplaintId(null); setFocusedComplaint(null); }} />
                {hasComplaintFilters && (
                  <div className="filter-chip">
                    <span>{focusedComplaint ? `ODI #${focusedComplaint}` : selectedPattern ? selectedPattern.title : range !== null ? bands[range]+" mi" : componentFilter !== "ALL" ? componentFilter : "Search results"}</span>
                    <button type="button" onClick={clearComplaintFilters}>Show all complaints</button>
                  </div>
                )}
                <p aria-live="polite" className="muted complaint-count">{complaints.length} matching {complaints.length === 1 ? "complaint" : "complaints"} · Consumer reports, not verified defects.</p>
                {complaints.length === 0 ? (
                  <div className="complaint-empty">
                    <h4>{vehicle.complaint_count === 0 ? "No complaints returned" : "No complaints match these filters"}</h4>
                    <p className="muted">{vehicle.complaint_count === 0 ? "Try the model family in Find a vehicle." : "Clear the filters to browse all available reports."}</p>
                    {hasComplaintFilters && <button type="button" className="secondary-button" onClick={clearComplaintFilters}>Clear filters</button>}
                  </div>
                ) : (
                  <div className="complaint-layout">
                    <div className="complaint-list" role="group" aria-label="Complaint records">
                      {complaints.slice(0, complaintLimit).map((c) => (
                        <button type="button" key={c.odi_number} aria-current={activeComplaint?.odi_number === c.odi_number ? "true" : undefined}
                          onClick={() => selectComplaint(c.odi_number)} className="complaint-row">
                          <span className="complaint-row-top"><strong>ODI #{c.odi_number}{(c.has_run || savedRuns.has(c.odi_number)) && <small className="saved-ai-label"> · AI saved</small>}</strong><span>{c.date_filed || "Date unavailable"}</span></span>
                          <span className="complaint-row-label">{c.components.join(" · ") || "Uncategorized"}</span>
                          <span className="complaint-row-preview">{c.summary || "No description provided."}</span>
                        </button>
                      ))}
                      {complaints.length > complaintLimit && <button type="button" className="secondary-button complaint-more" onClick={() => setComplaintLimit((limit) => limit + COMPLAINT_PAGE_SIZE)}>Show more complaints</button>}
                    </div>
                    {activeComplaint && <article className="complaint-reader" key={activeComplaint.odi_number} aria-label="Selected complaint">
                      <div className="record-top"><strong>ODI #{activeComplaint.odi_number}</strong><span>{activeComplaint.date_filed || "Date unavailable"}</span></div>
                      <div className="tags"><span className="reported-parts-label">NHTSA parts</span>{activeComplaint.components.map((name) => <span className="tag" key={name}>{name}</span>)}</div>
                      <p className="complaint-original">{activeComplaint.summary || "No description provided."}</p>
                      {selectedPattern?.matched_phrases?.[activeComplaint.odi_number] && <p className="group-match"><strong>Matched phrase</strong> “{selectedPattern.matched_phrases[activeComplaint.odi_number]}”</p>}
                      <AiComplaintAnalysis aiReady={aiReady} key={activeComplaint.odi_number} onResult={id => setSavedRuns(previous => new Set(previous).add(id))} hasRun={activeComplaint.has_run || savedRuns.has(activeComplaint.odi_number)} odiNumber={activeComplaint.odi_number} sourceUrl={activeComplaint.source_url} />
                    </article>}
                  </div>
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
                      <NhtsaSourceLinks id={r.campaign_number} rawUrl={r.source_url} label="View official campaign" />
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
