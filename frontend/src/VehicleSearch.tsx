import { useEffect, useState } from "react";
import { groupMakes } from "./makeGroups";
import type { FormEvent } from "react";

export type VehicleSelection = { year: string; make: string; model: string };

type VehicleSearchProps = {
  selection: VehicleSelection;
  onChange: (selection: VehicleSelection) => void;
  onSearch: (event: FormEvent<HTMLFormElement>) => void;
  submitting: boolean;
};

type OptionResult = {
  key: string;
  options: string[];
  error: boolean;
  incomplete: boolean;
};

const optionCache = new Map<string, { options: string[]; expires: number }>();
const OPTION_CACHE_MS = 15 * 60 * 1000;

function useVehicleOptions(url: string | null, attempt: number) {
  const [result, setResult] = useState<OptionResult | null>(null);
  const key = url === null ? "" : url + "#" + attempt;

  useEffect(() => {
    if (url === null) return;
    const cached = optionCache.get(url);
    if (attempt === 0 && cached && cached.expires > Date.now()) {
      setResult({ key, options: cached.options, error: false, incomplete: false });
      return;
    }
    const controller = new AbortController();

    async function load(requestUrl: string) {
      try {
        const response = await fetch(requestUrl, { signal: controller.signal });
        if (!response.ok) throw new Error("Could not load vehicle options.");
        const data = await response.json();
        if (!controller.signal.aborted) {
          const options = Array.isArray(data.options) ? data.options.filter((value: unknown): value is string => typeof value === "string") : [];
          if (data.incomplete !== true && options.length > 0) {
            optionCache.set(requestUrl, { options, expires: Date.now() + OPTION_CACHE_MS });
            if (optionCache.size > 120) optionCache.delete(optionCache.keys().next().value!);
          }
          setResult({ key, options, error: false, incomplete: data.incomplete === true });
        }
      } catch {
        if (!controller.signal.aborted) {
          setResult({ key, options: [], error: true, incomplete: false });
        }
      }
    }

    void load(url);
    return () => controller.abort();
  }, [key, url]);

  if (url !== null && result?.key === key) return { ...result, loading: false };
  const cached = url && attempt === 0 ? optionCache.get(url) : undefined;
  if (cached && cached.expires > Date.now()) return { options: cached.options, error: false, incomplete: false, loading: false };
  return { options: [], error: false, incomplete: false, loading: url !== null };
}

function includeSelection(options: string[], selection: string) {
  return selection && !options.includes(selection) ? [selection, ...options] : options;
}

export default function VehicleSearch({
  selection, onChange, onSearch, submitting,
}: VehicleSearchProps) {
  const { year, make, model } = selection;
  const [attempt, setAttempt] = useState(0);
  const endpoint = "/api/vehicle-options";
  const yearQuery = new URLSearchParams({ year });
  const modelQuery = new URLSearchParams({ year, make });
  const years = useVehicleOptions(endpoint, attempt);
  const makes = useVehicleOptions(year ? endpoint + "?" + yearQuery : null, attempt);
  const models = useVehicleOptions(year && make ? endpoint + "?" + modelQuery : null, attempt);
  const hasError = years.error || makes.error || models.error;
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
      <p className="hint">
        Saved vehicle searches open the existing report. To fetch fresh NHTSA data, use Refresh reports. Can’t find a trim? Try the model family, such as BMW 3 Series.
      </p>
      {(hasError || incomplete) && (
        <div className="vehicle-options-notice" role="status">
          {hasError ? "Could not load vehicle options." : "Some vehicle options may be missing."}
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
        </div>
      )}
    </>
  );
}
