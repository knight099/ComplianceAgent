// The demo agent evaluates only the fixed read-only collectors and reports their outputs.
export function agentReview(analysis, results, scope) {
  const checks = (analysis?.controls ?? []).map((control) => {
    const result = results?.find((row) => row.id === control.id);
    const status = !result
      ? "Planned"
      : result.missing.length
        ? "Source needed"
        : result.findings.length
          ? "Needs action"
          : result.unknown.length
            ? "Evidence incomplete"
            : "No finding";
    return {
      id: control.id,
      status,
      sources: control.needs,
      authorized: control.needs.filter((id) => scope.includes(id)),
      records: result?.checked ?? 0,
    };
  });
  return { mode: "rule-based simulation", checks };
}
