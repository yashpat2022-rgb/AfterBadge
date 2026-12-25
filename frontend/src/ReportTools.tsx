import { useState } from "react";
import { bands, snapshot } from "./insights";
import type { Report } from "./insights";
import "./tools.css";

type Props = { vehicle: Report; groups: Map<string,number>[] };

export function ReportActions({vehicle, groups}: Props) {
  const [message,setMessage] = useState("");
  const [manual,setManual] = useState("");
  const hash = "#" + snapshot(vehicle, groups);
  async function share() {
    const url = (import.meta.env.PROD ? window.location.origin : "https://afterbadge-workspace.naturalbagel11.chatgpt.site") + "/report.html" + hash;
    try {
      await navigator.clipboard.writeText(url);
      setMessage("Summary link copied");
      window.setTimeout(() => setMessage(""), 3500);
    } catch { setManual(url); }
  }
  return <div className="report-tools">
    <button type="button" onClick={share}>Copy summary link</button>
    <a target="_blank" rel="noopener noreferrer" href={"/report.html?print=1" + hash}>Save PDF</a>
    <span role="status">{message}</span>
    {manual && <input aria-label="Copy summary link manually" readOnly value={manual} onFocus={e => e.target.select()} />}
  </div>;
}

export function Mileage({vehicle,groups,onSelect}: Props & {onSelect:(index:number)=>void}) {
  const counts = groups.map(g => g.size);
  const total = counts.reduce((a,b) => a+b,0);
  return <section className="mile-panel">
    <h3>Mileage in owner reports</h3>
    <p>{total} of {vehicle.complaint_count} complaints mention a clear mileage. {total ? "Choose a range to read them. Mileage may describe a different event." : "There isn’t enough detail to show a breakdown."}</p>
    {!!total && bands.map((band,i) => <button key={band} disabled={!counts[i]} onClick={() => onSelect(i)}>
      <span>{band} mi</span><span className="track"><i style={{width: 100*counts[i]/Math.max(...counts)+"%"}} /></span><strong>{counts[i]}</strong>
    </button>)}
  </section>;
}
