import { loadOptions } from "./lookup";
import { useEffect, useState } from "react";
import { groupMakes } from "./makeGroups";
import type { FormEvent } from "react";

export type VehicleSelection = { year: string; make: string; model: string };

type VehicleSearchProps = {
  selection: VehicleSelection;
  onChange: (selection: VehicleSelection) => void;
  onSearch: (event: FormEvent<HTMLFormElement>) => void;
  submitting: boolean;
  savedOnly: boolean;
  onImported: (id: number) => void;
};

type OptionResult = {
  key: string;
  options: string[];
  error: boolean;
  incomplete: boolean;
  fallback?: boolean;
};

const optionCache = new Map<string, { options: string[]; expires: number }>();
const OPTION_CACHE_MS = 15 * 60 * 1000;

function useVehicleOptions(url: string | null, attempt: number, savedOnly: boolean) {
  const [result, setResult] = useState<OptionResult | null>(null);
  const cacheKey = (savedOnly ? "saved:" : "live:") + url;
  const key = cacheKey + "#" + attempt;

  useEffect(() => {
    if (url === null) return;
    const cached = optionCache.get(cacheKey);
    if (attempt === 0 && cached && cached.expires > Date.now()) {
      setResult({ key, options: cached.options, error: false, incomplete: false });
      return;
    }
    const controller = new AbortController();

    async function load(requestUrl: string) {
      try {
        const data = await loadOptions(requestUrl, controller.signal, savedOnly);
        if (!controller.signal.aborted) {
          const options = Array.isArray(data.options) ? data.options.filter((value: unknown): value is string => typeof value === "string") : [];
          if (data.incomplete !== true && options.length > 0) {
            optionCache.set(cacheKey, { options, expires: Date.now() + OPTION_CACHE_MS });
            if (optionCache.size > 120) optionCache.delete(optionCache.keys().next().value!);
          }
          setResult({ key, options, error: false, incomplete: data.incomplete === true, fallback: data.fallback === true });
        }
      } catch {
        if (!controller.signal.aborted) {
          setResult({ key, options: [], error: true, incomplete: false });
        }
      }
    }

    void load(url);
    return () => controller.abort();
  }, [cacheKey, key, url, savedOnly]);

  if (url !== null && result?.key === key) return { ...result, loading: false };
  const cached = url && attempt === 0 ? optionCache.get(cacheKey) : undefined;
  if (cached && cached.expires > Date.now()) return { options: cached.options, error: false, incomplete: false, loading: false };
  return { options: [], error: false, incomplete: false, loading: url !== null };
}

function includeSelection(options: string[], selection: string) {
  return selection && !options.includes(selection) ? [selection, ...options] : options;
}

export default function VehicleSearch({
  selection, onChange, onSearch, submitting, savedOnly, onImported,
}: VehicleSearchProps) {
  const { year, make, model } = selection;
  const [attempt, setAttempt] = useState(0);
  const endpoint = "/api/vehicle-options";
  const yearQuery = new URLSearchParams({ year });
  const modelQuery = new URLSearchParams({ year, make });
  const years = useVehicleOptions(endpoint, attempt, savedOnly);
  const makes = useVehicleOptions(year ? endpoint + "?" + yearQuery : null, attempt, savedOnly);
  const models = useVehicleOptions(year && make ? endpoint + "?" + modelQuery : null, attempt, savedOnly);
  const hasError = years.error || makes.error || models.error;
  const fallback = ("fallback" in makes && makes.fallback) || ("fallback" in models && models.fallback);
  const incomplete = makes.incomplete || models.incomplete;

  return (
    <>
      <form className="search-grid" onSubmit={onSearch}>
        <label>
          Year
          <select
            value={year}
            onChange={(event) => onChange({ year: event.target.value, make: "", model: "" })}
            disabled={submitting || years.loading || (years.options.length === 0 && !year)}
            required
          >
            <option value="">{years.loading ? "Loading years…" : "Choose a year"}</option>
            {includeSelection(years.options, year).map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label>
          Make
          <select
            value={make}
            onChange={(event) => onChange({ year, make: event.target.value, model: "" })}
            disabled={submitting || !year || makes.loading || (makes.options.length === 0 && !make)}
            required
          >
            <option value="">
              {!year ? "Choose a year first" : makes.loading ? "Loading makes…" :
                makes.options.length || make ? "Choose a make" : "No makes available"}
            </option>
            {groupMakes(makes.options, make).map(group => (
              <optgroup key={group.label} label={group.label}>
                {group.makes.map(option => <option key={option}>{option}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label>
          Model
          <select
            value={model}
            onChange={(event) => onChange({ year, make, model: event.target.value })}
            disabled={submitting || !make || models.loading || (models.options.length === 0 && !model)}
            required
          >
            <option value="">
              {!make ? "Choose a make first" : models.loading ? "Loading models…" :
                models.options.length || model ? "Choose a model" : "No models available"}
            </option>
            {includeSelection(models.options, model).map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <button disabled={submitting || !year || !make || !model}>
          {submitting ? "Loading reports…" : "View reports"}
        </button>
      </form>
      {savedOnly ? (
        new URLSearchParams(window.location.search).get("import") === "1"
          ? <ImportReports onImported={onImported} />
          : null
      ) : <p className="hint">
        Saved vehicle searches open the existing report. To fetch fresh NHTSA data, use Refresh reports. Can’t find a trim? Try the model family, such as BMW 3 Series.
      </p>}
      {(hasError || incomplete) && (
        <div className="vehicle-options-notice" role="status">
          {hasError ? "Could not load vehicle options." : fallback ? "Can’t reach NHTSA. Showing saved choices where available." : "Some vehicle options may be missing."}
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
        </div>
      )}
    </>
  );
}

function ImportReports({ onImported }: { onImported: (id: number) => void }) {
  const [vehicle, setVehicle] = useState({ year: "", make: "", model: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { year, make, model } = vehicle;
  const ready = Number(year) >= 1949 && Number(year) <= 2035 && make.trim() && model.trim();
  const query = new URLSearchParams({ make: make.trim(), model: model.trim(), modelYear: year });
  const types = ["complaints", "recalls"];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const files: Record<string, unknown> = {};
      for (const type of types) {
        const file = form.get(type);
        if (!(file instanceof File) || file.size > 25000000) throw new Error("Choose files under 25 MB each.");
        files[type] = JSON.parse(await file.text());
      }
      const response = await fetch("/api/import?" + new URLSearchParams(vehicle), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(files),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Check the vehicle and files.");
      optionCache.clear();
      onImported(data.id);
    } catch (err) {
      setError(err instanceof SyntaxError ? "Choose the original JSON files from NHTSA." :
        err instanceof Error ? err.message : "Could not import reports.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="report-import">
      <summary>Import a new vehicle from NHTSA</summary>
      <p className="hint">Live updates are off. Enter the vehicle as NHTSA lists it, then open both links and save each page as a JSON file.</p>
      <form onSubmit={submit}>
        <fieldset disabled={busy}>
          <div className="search-grid">
            {(["year", "make", "model"] as const).map(field => (
              <label key={field}>{field[0].toUpperCase() + field.slice(1)}
                <input required value={vehicle[field]} maxLength={field === "year" ? 4 : 80}
                  onChange={e => { setError(""); setVehicle({ ...vehicle, [field]: e.target.value }); }} />
              </label>
            ))}
          </div>
          {ready && <div key={query.toString()} className="file-list">
            {types.map(type => <div key={type}>
              <a href={`https://api.nhtsa.gov/${type}/${type}ByVehicle?${query}`} target="_blank" rel="noopener noreferrer">Open {type} ↗</a>
              <input aria-label={type + " JSON file"} type="file" name={type} required />
            </div>)}
            <button className="secondary-button">{busy ? "Saving…" : "Add to garage"}</button>
          </div>}
        </fieldset>
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  );
}
