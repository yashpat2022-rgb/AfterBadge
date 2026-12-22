type RecordText = { odi_number: string; summary: string; components: string[] };
type Car = {
  make: string; model: string; year: number; complaint_count: number; recall_count: number;
  last_synced_at?: string | null;
};
export type Report = Car & {
  top_components: { name: string; count: number }[];
  complaints: RecordText[];
  problem_patterns: { title: string; count: number; odi_numbers: string[] }[];
  recalls: { campaign_number: string; component: string }[];
};

export function matches(c: RecordText, query: string) {
  const text = [c.odi_number, ...c.components, c.summary].join(" ").toLowerCase();
  return query.toLowerCase().trim().replace(/^odi\s*#?\s*/,"").split(/\s+/).every(word => text.includes(word));
}

// Only accept explicit odometer contexts. Skip conflicting readings in one report.
export function mileage(text: string) {
  const values = new Set<number>();
  const pattern = /\b(?:(?:at|has|had|reached|odometer(?: reading)?|(?:failure )?mileage (?:was|is|of))\s+(?:(?:approximately|about|around|approx\.?|only|just over)\s+)?(\d{1,3}(?:,\d{3})+|\d{1,6})(k?)\s*(?:miles?|mi)\b(?!\s*(?:per|\/|away|later|from|after|before|a day|an hour|of driving)))/gi;
  for (const match of text.matchAll(pattern)) {
    const n = Number(match[1].replace(/,/g, "")) * (match[2] ? 1000 : 1);
    if (n > 0 && n < 1000000) values.add(n);
  }
  return values.size === 1 ? [...values][0] : null;
}

export const bands = ["Under 25k", "25k to <50k", "50k to <75k", "75k to <100k", "100k+"];
export function groupMiles(records: RecordText[]) {
  const groups = bands.map(() => new Map<string, number>());
  for (const c of records) {
    const n = mileage(c.summary);
    if (n !== null) groups[Math.min(Math.floor(n / 25000), 4)].set(c.odi_number, n);
  }
  return groups;
}

type Comparison = { left: Car; right: Car; component_comparison: { name: string; left_count: number; right_count: number }[] };
export function compareText({ left, right, component_comparison }: Comparison) {
  const a = left.complaint_count, b = right.complaint_count;
  if (!a || !b) return "We need complaints for both vehicles to compare part mentions.";
  const diff = (x: Comparison["component_comparison"][number]) => Math.abs(x.left_count / a - x.right_count / b);
  const top = [...component_comparison].sort((x,y) => diff(y) - diff(x))[0];
  if (!top) return "No part labels to compare yet.";
  if (!diff(top)) return "Both vehicles have the same share of complaints for each reported part.";
  const share = (car: Car, n: number) => n + " of " + car.complaint_count + " for the " + car.year + " " + car.make + " " + car.model + " (" + (100*n/car.complaint_count).toFixed(1) + "%)";
  return "The biggest difference is in complaints mentioning " + top.name.toLowerCase() + ". " +
    share(left, top.left_count) + " compared with " + share(right, top.right_count) + ".";
}

// A snapshot contains aggregate data and public record IDs only.
export function snapshot(v: Report, groups: Map<string,number>[]) {
  return encodeURIComponent(JSON.stringify({
    v: 1, car: [v.year, v.make, v.model].join(" "), date: v.last_synced_at || null,
    sample: v.make === "Sample", complaints: v.complaint_count, recalls: v.recall_count,
    parts: v.top_components.slice(0,5).map(x => [x.name, x.count]),
    issues: v.problem_patterns.slice(0,5).map(x => [x.title, x.count, x.odi_numbers[0]]),
    campaigns: v.recalls.slice(0,5).map(x => [x.component, x.campaign_number]),
    miles: groups.map(g => g.size)
  }));
}
