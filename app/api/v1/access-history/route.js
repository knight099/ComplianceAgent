import { requireOperator } from "../../../../lib/auth.mjs";
import { visible, visibleSources } from "../../../../lib/teams.mjs";
import { accessAt, timeline } from "../../../../lib/access-history.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

// GET ?at=2026-10-01T00:00:00Z[&target=payroll][&employee=E1][&system=postgres]  who had access then
// GET ?employee=E1&timeline=1                                                     one person's history
export async function GET(req) {
  const operator = await requireOperator(req);
  if (operator instanceof Response) return operator;
  const p = new URL(req.url).searchParams;
  const text = (k, max = 200) => {
    const v = p.get(k);
    return v && v.length <= max ? v : null;
  };
  try {
    // Team members see the history of their own team's systems only.
    const mine = await visibleSources(operator);
    if (p.get("timeline") === "1") {
      const t = await timeline(operator.organization_id, text("employee"));
      return reply({ ...t, intervals: t.intervals.filter((i) => visible(mine, i.source)),
        events: t.events.filter((e) => visible(mine, e.source)) });
    }
    const r = await accessAt(operator.organization_id, { at: text("at", 40) ?? undefined, target: text("target"), employee: text("employee"), system: text("system", 20) });
    return reply({ ...r, access: r.access.filter((a) => visible(mine, a.source)), sources: r.sources.filter((s) => visible(mine, s.source)),
      notCovered: r.notCovered.filter((s) => visible(mine, s.source)) });
  } catch (e) {
    if (/^(Invalid date|Choose a person)/.test(e.message)) return reply({ error: e.message }, 400);
    throw e;
  }
}
