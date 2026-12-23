const plain = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** What to call each company: its approved name, with the start of its ID when another one shares it. */
export function namesOf(names: Map<string, string>): (id: string) => string {
  const uses = new Map<string, number>();
  for (const name of names.values()) uses.set(plain(name), (uses.get(plain(name)) ?? 0) + 1);
  return (id) => {
    const short = `${id.slice(0, 10)}…`;
    const name = names.get(id);
    if (name === undefined) return short;
    return (uses.get(plain(name)) ?? 0) > 1 ? `${name} (${short})` : name;
  };
}
