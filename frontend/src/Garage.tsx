export type SavedVehicle = {
  id: number;
  make: string;
  model: string;
  year: number;
  complaint_count?: number;
  recall_count?: number;
};

export type GarageReport = SavedVehicle & {
  last_synced_at: string | null;
  complaint_count: number;
  recall_count: number;
  problem_patterns: { key: string; title: string; count: number }[];
  complaints: { odi_number: string; summary: string; date_filed: string; components: string[] }[];
};

type Section = "problems" | "complaints" | "recalls";

function displayName(value: string) {
  return value.replace(/[A-Z]{3,}/g, (word) => {
    if (["BMW", "GMC", "MINI", "AMG", "SRT", "TRD", "RDX", "MDX", "NSX", "TLX", "ILX", "RSX", "TSX", "CRX", "GTI", "GLI", "WRX", "GTR", "SUV", "EVS", "PHEV", "AWD", "FWD", "RWD"].includes(word)) return word;
    return word[0] + word.slice(1).toLowerCase();
  });
}

export function vehicleTitle(vehicle: SavedVehicle) {
  return vehicle.year + " " + displayName(vehicle.make) + " " + displayName(vehicle.model);
}

// SQLite historically returned UTC timestamps without the offset.
export function formatSyncDate(raw: string | null) {
  if (!raw) return "Refresh date unavailable";
  const date = new Date(/Z$|[+-]\d{2}:\d{2}$/.test(raw) ? raw : raw + "Z");
  return Number.isNaN(date.getTime()) ? "Refresh date unavailable" :
    new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function filedDate(raw: string) {
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(raw)) {
    const [month, day, year] = raw.split("/").map(Number);
    return Date.UTC(year, month - 1, day);
  }
  const timestamp = Date.parse(raw);
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function excerpt(raw: string) {
  const plain = raw.trim().replace(/\s+/g, " ");
  if (!plain) return "No description provided";
  return plain.length > 98 ? plain.slice(0, 98).trimEnd() + "…" : plain;
}

function counted(total: number | undefined, singular: string) {
  if (total === undefined) return "";
  return total + " " + singular + (total === 1 ? "" : "s");
}

export default function Garage({
  vehicles, vehicle, loading, pendingName, error, onRetry, refreshing, refreshDisabled, onRefresh, onCompare, onOpen,
}: {
  vehicles: SavedVehicle[];
  vehicle: GarageReport | null;
  loading: boolean;
  pendingName?: string;
  error: string;
  onRetry?: () => void;
  refreshing: boolean;
  refreshDisabled: boolean;
  onRefresh: () => void;
  onCompare: (id?: number) => void;
  onOpen: (section: Section, filter?: { pattern?: string; complaint?: string }) => void;
}) {
  const latest = vehicle ? [...vehicle.complaints]
    .sort((a, b) => filedDate(b.date_filed) - filedDate(a.date_filed)).slice(0, 3) : [];
  const stats = vehicle ? [
    { count: vehicle.complaint_count, label: "Complaints", destination: "complaints" },
    { count: vehicle.recall_count, label: "Recalls", destination: "recalls" },
    { count: vehicle.problem_patterns.length, label: "Problem groups", destination: "problems" },
  ] as const : [];

  return (
    <div className="garage-detail pane-enter" aria-busy={loading}>
        {error && <div className="garage-error"><p className="error" role="alert">{error}</p>{onRetry && <button type="button" className="secondary-button" onClick={onRetry}>Try again</button>}</div>}
        {!vehicle && <div className="garage-empty">
          <h1 role={loading ? "status" : undefined}>{loading ? pendingName ? `Loading ${pendingName}…` : "Loading your garage…" : "No vehicle open"}</h1>
          {loading ? <div className="report-skeleton" aria-hidden="true"><span /><span /><span /></div> :
            <p>{vehicles.length > 0 ? "Choose a saved vehicle to open its report." :
            "Find a vehicle to see its NHTSA reports. AfterBadge saves each successful lookup here."}</p>}
        </div>}
        {vehicle && <>
          <header className="garage-detail-heading">
            <div>
              <div className="micro-label">Saved vehicle</div>
              <h1>{vehicleTitle(vehicle)}</h1>
              <p role={refreshing ? "status" : undefined}>{refreshing ? "Refreshing reports from NHTSA…" : `Last refreshed ${formatSyncDate(vehicle.last_synced_at)}`}</p>
            </div>
            <div className="garage-heading-actions">
              <button type="button" className="secondary-button" disabled={refreshDisabled} onClick={onRefresh}>{refreshing ? "Refreshing…" : "Refresh reports"}</button>
              <button type="button" className="secondary-button" onClick={() => onCompare(vehicle.id)}>Compare this car</button>
            </div>
          </header>
          <div className="garage-stats">
            {stats.map(({ count, label, destination }) => (
              <button type="button" key={destination} onClick={() => onOpen(destination)}>
                <span>{label}</span><strong>{count}</strong><span aria-hidden="true" className="garage-chevron">›</span>
              </button>
            ))}
          </div>

          <section className="garage-section" aria-labelledby="garage-groups">
            <header><h3 id="garage-groups">Common problem groups</h3>
              <button type="button" className="garage-link" onClick={() => onOpen("problems")}>See all groups <span aria-hidden="true">↗</span></button>
            </header>
            {vehicle.problem_patterns.length ? (
              <ul>{vehicle.problem_patterns.slice(0, 3).map((group) => (
                <li key={group.key}><button type="button" className="garage-row" onClick={() => onOpen("complaints", { pattern: group.key })}>
                  <strong>{group.title}</strong><span>{counted(group.count, "report")}</span>
                </button></li>
              ))}</ul>
            ) : <p className="garage-section-empty">No matching groups in the saved complaints.</p>}
          </section>

          <section className="garage-section" aria-labelledby="garage-latest">
            <header><h3 id="garage-latest">Latest complaints</h3>
              <button type="button" className="garage-link" onClick={() => onOpen("complaints")}>Open all complaints <span aria-hidden="true">↗</span></button>
            </header>
            {latest.length ? (
              <ul>{latest.map((report) => (
                <li key={report.odi_number}><button type="button" className="garage-row" onClick={() => onOpen("complaints", { complaint: report.odi_number })}>
                  <span className="garage-excerpt">{excerpt(report.summary)}</span>
                  <span>{report.date_filed || "Date unavailable"}</span>
                </button></li>
              ))}</ul>
            ) : <p className="garage-section-empty">No saved complaints for this vehicle.</p>}
          </section>
          <p className="garage-source">Source: NHTSA. Complaint counts don’t measure reliability.</p>
        </>}
    </div>
  );
}


export function GarageSidebar({
  vehicles, selectedId, compareSlots, loading, pendingId, notice, onDismissNotice, onSelect, onFind, onCompare,
}: {
  vehicles: SavedVehicle[];
  selectedId?: number;
  compareSlots?: { left: string; right: string };
  loading: boolean;
  pendingId?: number;
  notice?: string;
  onDismissNotice: () => void;
  onSelect: (id: number) => void;
  onFind: () => void;
  onCompare: () => void;
}) {
  return (
    <aside className="garage-sidebar" aria-labelledby="garage-heading">
        <h2 id="garage-heading">Your garage</h2>
        <p className="garage-count">{counted(vehicles.length, "saved vehicle")}</p>
        <button type="button" className="garage-find" onClick={onFind}>+ Find a vehicle</button>
        {notice && <div className="garage-notice"><p role="status">{notice}</p><button type="button" aria-label="Dismiss update" onClick={onDismissNotice}>×</button></div>}
        {vehicles.length > 0 && (
          <nav className="garage-saved" aria-label="Saved vehicles">
            <h3>Saved vehicles</h3>
            <ul>
              {vehicles.map((entry) => {
                const slot = compareSlots ? compareSlots.left === String(entry.id) ? "A" : compareSlots.right === String(entry.id) ? "B" : null : null;
                return <li key={entry.id}>
                  <button type="button" className="garage-car" onClick={() => onSelect(entry.id)}
                    aria-current={!compareSlots && selectedId === entry.id ? "true" : undefined}
                    data-compare-slot={slot ?? undefined} disabled={loading} aria-busy={pendingId === entry.id || undefined}>
                    <span className="garage-car-title">{vehicleTitle(entry)}</span>
                    <span className="garage-car-meta">
                      {pendingId === entry.id ? "Loading report…" : [counted(entry.complaint_count, "complaint"), counted(entry.recall_count, "recall")].filter(Boolean).join(" · ")}
                    </span>
                    {slot ? <span className="garage-slot" aria-label={"Vehicle " + slot}>{slot}</span>
                      : <span aria-hidden="true" className="garage-chevron">›</span>}
                  </button>
                </li>;
              })}
            </ul>
          </nav>
        )}
        {!compareSlots && vehicles.length > 1 && <button type="button" className="garage-link garage-compare-all"
          onClick={() => onCompare()}>Compare saved vehicles <span aria-hidden="true">↗</span></button>}
      </aside>
  );
}
