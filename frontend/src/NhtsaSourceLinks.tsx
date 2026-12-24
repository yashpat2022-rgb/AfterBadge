type Props = { id: string; rawUrl: string; label: string };

// NHTSA's consumer lookup accepts both ODI and recall campaign numbers.
// Keep the API URL available separately as exact source evidence.
export default function NhtsaSourceLinks({ id, rawUrl, label }: Props) {
  const publicUrl = "https://www.nhtsa.gov/recalls?nhtsaId=" + encodeURIComponent(id);
  return (
    <span className="nhtsa-source-links">
      <a href={publicUrl} target="_blank" rel="noopener noreferrer">{label} ↗</a>
      <a className="raw-source-link" href={rawUrl} target="_blank" rel="noopener noreferrer"
        title="Original NHTSA API response (JSON)">View raw data ↗</a>
    </span>
  );
}
