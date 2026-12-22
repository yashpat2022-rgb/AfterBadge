// Curated for US shoppers. Keep the API value intact for model lookups.
const popular = new Set([
  "ACURA", "ALFA ROMEO", "AUDI", "BENTLEY", "BMW", "BUICK", "CADILLAC",
  "CHEVROLET", "CHRYSLER", "DODGE", "FORD", "GENESIS", "GMC", "HONDA",
  "HYUNDAI", "INFINITI", "JAGUAR", "JEEP", "KIA", "LAND ROVER", "LEXUS",
  "LINCOLN", "MASERATI", "MAZDA", "MERCEDES-BENZ", "MINI", "MITSUBISHI",
  "NISSAN", "PORSCHE", "RAM", "RIVIAN", "SUBARU", "TESLA", "TOYOTA",
  "VOLKSWAGEN", "VOLVO",
]);

export function groupMakes(options: string[], selected = "") {
  const byName = new Map<string, string>();
  for (const make of [selected, ...options]) {
    const name = make.trim().toUpperCase();
    if (name && !byName.has(name)) byName.set(name, make);
  }
  const common: string[] = [];
  const other: string[] = [];
  for (const name of [...byName.keys()].sort()) {
    const group = popular.has(name) ? common : other;
    group.push(byName.get(name)!);
  }
  return [
    { label: "Popular makes", makes: common },
    { label: "Other makes", makes: other },
  ].filter(group => group.makes.length);
}
