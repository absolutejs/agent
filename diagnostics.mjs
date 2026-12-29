// Package-owned offline checks. Only static call metadata is inspected.
const targets = [
  { from: "@absolutejs/agent", name: "defineAgentStack", methods: ["get"] },
];
function inspect(input, { absent, unknown }) {
  function stack(r, c) {
    const rows = c.method
      ? c.receiverMembers?.("$self")
      : c.members?.("$self", "list");
    const name = r.get("$self");
    if (c.method) stringField(r, name, "component lookup");
    if (!rows) {
      r.pending.add("components");
      return;
    }
    const names = new Set();
    for (const row of rows) {
      const key = row.literal("name");
      stringField(r, key, "component name");
      if (typeof key === "string") {
        if (names.has(key)) r.errors.add("Duplicate component name");
        names.add(key);
      }
      const result = row.returnedField?.("productionReady", "$self");
      if (
        typeof result === "string" ||
        typeof result === "number" ||
        result === null
      )
        r.errors.add("Return a boolean from productionReady");
    }
    if (
      c.method &&
      typeof name === "string" &&
      !names.has(name) &&
      !r.pending.size
    )
      r.errors.add("Unknown component lookup");
  }
  function stringField(r, v, key, pattern) {
    if (v === unknown) r.pending.add(key);
    else if (
      typeof v !== "string" ||
      !v.trim() ||
      (pattern && !pattern.test(v))
    )
      r.errors.add("Invalid " + key);
  }
  stack(input, input.call);
}
export default {
  contract: 1,
  check(context) {
    if (!context.reviewSource)
      return [
        {
          id: "source",
          label: "agent diagnostics",
          status: "skip",
          detail: "Use Doctor 0.147.0 or later for package source checks.",
        },
      ];
    return context.reviewSource(targets, inspect);
  },
};
