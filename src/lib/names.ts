/** The name to greet someone by: the first word of their name, skipping titles like "CA" or "Dr". */
const TITLES = new Set(["ca", "cs", "cma", "dr", "mr", "mrs", "ms", "shri", "smt", "sri"]);

export function firstNameOf(fullName: string | null | undefined): string {
  const words = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  return words.find((w) => !TITLES.has(w.replace(/\.$/, "").toLowerCase())) ?? words[0] ?? "";
}
