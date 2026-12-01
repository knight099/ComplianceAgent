// Replaces people and account identifiers with case-scoped aliases before data reaches a
// model, and maps aliases back in the model's answer. The mapping never leaves the server.
export function createPseudonyms() {
  const forward = new Map();
  const reverse = new Map();
  const counters = {};
  function alias(kind, value) {
    if (value === null || value === undefined || value === "") return value;
    const key = kind + "\u0000" + value;
    if (!forward.has(key)) {
      counters[kind] = (counters[kind] ?? 0) + 1;
      const name = kind + "-" + counters[kind];
      forward.set(key, name);
      reverse.set(name, String(value));
    }
    return forward.get(key);
  }
  function restore(text) {
    return String(text).replace(/\b(Person|Account|System)-\d+\b/g, (m) => reverse.get(m) ?? m);
  }
  return { alias, restore };
}
