// Teams own systems. Organization admins create teams and choose who is in them. A team's
// managers connect and run their team's systems (relays, executors, laptops) without being
// organization admins. Team members see the compliance of their own team's systems only;
// admins, and people who belong to no team, see the whole organization.
import { organizationTransaction, scopedQuery } from "./store.mjs";
import { AdminError, connectSystem, enrollLaptop, isAdmin } from "./admin.mjs";
import { latestLeaverReports } from "./leaver-access.mjs";
import { latestSharingReviews } from "./sharing-reviews.mjs";
import { latestDeviceScans } from "./device-scans.mjs";
import { classificationOverview } from "./data-classification.mjs";
import { listRemovals } from "./access-removals.mjs";
import { latestOAuthApps } from "./oauth-apps.mjs";

const q = (org, sql, params = []) => scopedQuery("assessment", org, sql, [org, ...params]).then((r) => r.rows);
const slug = (v) => typeof v === "string" && /^[a-z0-9][a-z0-9-]{0,40}$/.test(v);

async function record(db, org, actor, action, target, detail) {
  await db.query("INSERT INTO admin_events(organization_id,actor,action,target,detail) VALUES ($1,$2,$3,$4,$5)",
    [org, actor, action, target, JSON.stringify(detail ?? {})]);
}

export async function listTeams(org) {
  const [teams, members, sources] = await Promise.all([
    q(org, "SELECT id, name, created_by, created_at FROM teams WHERE organization_id=$1 ORDER BY name"),
    q(org, "SELECT team, operator, role FROM team_members WHERE organization_id=$1 ORDER BY operator"),
    q(org, "SELECT team, source FROM source_teams WHERE organization_id=$1 ORDER BY source"),
  ]);
  return teams.map((t) => ({
    ...t,
    members: members.filter((m) => m.team === t.id).map(({ operator, role }) => ({ operator, role })),
    sources: sources.filter((s) => s.team === t.id).map((s) => s.source),
  }));
}

// The teams an operator belongs to, with their role in each.
export async function teamsOf(operator) {
  return q(operator.organization_id, "SELECT team, role FROM team_members WHERE organization_id=$1 AND operator=$2", [operator.name]);
}

// Sources an operator may see: null means every source (admins, and people in no team).
export async function visibleSources(operator) {
  if (isAdmin(operator)) return null;
  const mine = await teamsOf(operator);
  if (!mine.length) return null;
  const rows = await q(operator.organization_id, "SELECT source FROM source_teams WHERE organization_id=$1 AND team = ANY($2)", [mine.map((m) => m.team)]);
  return new Set(rows.map((r) => r.source));
}

export function visible(set, source) {
  return set === null || set.has(source);
}

async function requireManager(operator, team) {
  if (isAdmin(operator)) return;
  const mine = await teamsOf(operator);
  if (!mine.some((m) => m.team === team && m.role === "manager")) throw new AdminError("Only this team's managers can do that", 403);
}

// ---------- administration (organization admins) ----------
export async function createTeam(admin, { id, name }) {
  if (!isAdmin(admin)) throw new AdminError("Only administrators can create teams", 403);
  if (!slug(id)) throw new AdminError("Team IDs use lowercase letters, digits and dashes, for example it or hr");
  if (typeof name !== "string" || !name.trim() || name.length > 120) throw new AdminError("Give the team a name");
  try {
    await organizationTransaction("assessment", admin.organization_id, async (db) => {
      await db.query("INSERT INTO teams(organization_id,id,name,created_by) VALUES ($1,$2,$3,$4)", [admin.organization_id, id, name.trim(), admin.name]);
      await record(db, admin.organization_id, admin.name, "create_team", id, { name: name.trim() });
    });
  } catch (e) {
    if (e.code === "23505") throw new AdminError("A team with that ID already exists", 409);
    throw e;
  }
  return { id, name: name.trim() };
}

export async function setTeamMember(admin, { team, operator, role }) {
  if (!isAdmin(admin)) throw new AdminError("Only administrators can change team membership", 403);
  if (!["manager", "member", null].includes(role ?? null)) throw new AdminError("Role must be manager or member");
  if (typeof operator !== "string" || !operator) throw new AdminError("Choose a person");
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    const { rows } = await db.query("SELECT 1 FROM public.org_identities() WHERE kind='operator' AND name=$1 AND revoked_at IS NULL", [operator]);
    if (!rows.length) throw new AdminError("Active operator not found", 404);
    if (!role) {
      await db.query("DELETE FROM team_members WHERE organization_id=$1 AND team=$2 AND operator=$3", [admin.organization_id, team, operator]);
    } else {
      try {
        await db.query(
          `INSERT INTO team_members(organization_id,team,operator,role,added_by) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (organization_id,team,operator) DO UPDATE SET role=excluded.role`, [admin.organization_id, team, operator, role, admin.name]);
      } catch (e) {
        if (e.code === "23503") throw new AdminError("Unknown team", 404);
        throw e;
      }
    }
    await record(db, admin.organization_id, admin.name, role ? "set_team_member" : "remove_team_member", team, { operator, role });
    return { team, operator, role: role ?? null };
  });
}

export async function assignSource(admin, { source, team }) {
  if (!isAdmin(admin)) throw new AdminError("Only administrators can assign systems to teams", 403);
  if (typeof source !== "string" || !source || source.length > 200) throw new AdminError("Choose a system");
  return organizationTransaction("assessment", admin.organization_id, async (db) => {
    if (!team) await db.query("DELETE FROM source_teams WHERE organization_id=$1 AND source=$2", [admin.organization_id, source]);
    else
      try {
        await db.query(
          `INSERT INTO source_teams(organization_id,source,team,assigned_by) VALUES ($1,$2,$3,$4)
           ON CONFLICT (organization_id,source) DO UPDATE SET team=excluded.team, assigned_by=excluded.assigned_by, assigned_at=clock_timestamp()`,
          [admin.organization_id, source, team, admin.name]);
      } catch (e) {
        if (e.code === "23503") throw new AdminError("Unknown team", 404);
        throw e;
      }
    await record(db, admin.organization_id, admin.name, "assign_source", source, { team: team ?? null });
    return { source, team: team ?? null };
  });
}

// ---------- team managers ----------
// Connect a system for a team: the relay (and optional executor) credential is bound to the
// system, and the system belongs to the team from the start.
export async function connectForTeam(operator, { team, system, value, executor }) {
  await requireManager(operator, team);
  // The authority comes from being this team's manager (checked above), not from the admin role.
  const result = await connectSystem(operator, { system, value, executor });
  await organizationTransaction("assessment", operator.organization_id, async (db) => {
    const { rows } = await db.query("SELECT team FROM source_teams WHERE organization_id=$1 AND source=$2", [operator.organization_id, result.source]);
    if (rows[0] && rows[0].team !== team) throw new AdminError("That system belongs to another team", 409);
    await db.query(
      `INSERT INTO source_teams(organization_id,source,team,assigned_by) VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id,source) DO NOTHING`,
      [operator.organization_id, result.source, team, operator.name]);
    await record(db, operator.organization_id, operator.name, "connect_for_team", result.source, { team, system });
  });
  return { ...result, team };
}

export async function enrollLaptopForTeam(operator, { team, ...laptop }) {
  await requireManager(operator, team);
  const result = await enrollLaptop(operator, laptop);
  await organizationTransaction("assessment", operator.organization_id, async (db) => {
    await db.query(
      `INSERT INTO source_teams(organization_id,source,team,assigned_by) VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id,source) DO NOTHING`,
      [operator.organization_id, result.device, team, operator.name]);
    await record(db, operator.organization_id, operator.name, "enroll_laptop_for_team", result.device, { team });
  });
  return { ...result, team };
}

// Laptops reported by a device-management system (ManageEngine), grouped by that system.
async function managedLaptops(org) {
  const { rows } = await scopedQuery("evidence", org, `
    SELECT via AS source, max(observed) AS at, count(*)::int AS laptops,
      count(*) FILTER (WHERE protection = 'Unencrypted')::int AS unencrypted,
      count(*) FILTER (WHERE protection NOT IN ('Encrypted','Unencrypted'))::int AS unknown
    FROM (SELECT DISTINCT ON (observation->>'via', observation->>'source') observation->>'via' AS via,
            (observation->>'observed')::timestamptz AS observed, observation->'facts'->0->>'protection' AS protection
          FROM collected_evidence WHERE organization_id=$1 AND observation->>'collector' IN ('manageengine/1','jamf/1')
          ORDER BY observation->>'via', observation->>'source', observation->>'observed' DESC) d
    GROUP BY via`, [org]);
  return rows.map((r) => ({ ...r, observedAt: r.at ? new Date(r.at).toISOString() : null }));
}

// ---------- each team's compliance ----------
// Per team the operator can see: its systems, when each last reported, and what is open.
export async function teamCompliance(operator) {
  const org = operator.organization_id;
  const [teams, mine, leaver, sharing, scans, classes, removals, managed, apps] = await Promise.all([
    listTeams(org), teamsOf(operator), latestLeaverReports(org), latestSharingReviews(org), latestDeviceScans(org),
    classificationOverview(org), listRemovals(org), managedLaptops(org), latestOAuthApps(org),
  ]);
  const admin = isAdmin(operator);
  const shown = admin || !mine.length ? teams : teams.filter((t) => mine.some((m) => m.team === t.id));
  return shown.map((t) => {
    const owns = new Set(t.sources);
    const systems = [];
    const add = (source, kind, observedAt, open, detail) => systems.push({ source, kind, observedAt, open, detail });
    for (const r of leaver.filter((x) => owns.has(x.source))) {
      const retained = r.report.results.filter((x) => x.decision === "ACCESS_RETAINED").length;
      const unknown = r.report.results.filter((x) => x.decision === "UNKNOWN").length;
      add(r.source, r.system + " leavers", r.report.observedAt, retained, `${retained} leavers with access, ${unknown} unknown`);
    }
    for (const r of sharing.filter((x) => owns.has(x.source))) {
      const n = r.summary?.withPersonalData ?? 0;
      add(r.source, "file sharing", r.observedAt ?? r.observed_at, n, `${n} public files with personal data`);
    }
    for (const c of classes.filter((x) => owns.has(x.source))) {
      add(c.source, "data map", c.observedAt, c.unreviewedSensitive.length, `${c.unreviewedSensitive.length} sensitive tables without an access review`);
    }
    for (const s of scans.filter((x) => owns.has(x.device))) {
      const n = s.stats.with_findings ?? 0;
      add(s.device, "laptop", s.observed, n, `${n} files with personal data or secrets`);
    }
    for (const m of managed.filter((x) => owns.has(x.source))) {
      add(m.source, "endpoint manager", m.observedAt, m.unencrypted,
        `${m.laptops} laptops: ${m.unencrypted} unencrypted, ${m.unknown} with encryption unknown`);
    }
    for (const r of apps.filter((x) => owns.has(x.source))) {
      add(r.source, "app consents", r.observedAt, r.summary.high, `${r.summary.high} high-risk apps of ${r.summary.apps}`);
    }
    const reported = new Set(systems.map((s) => s.source));
    for (const source of t.sources) if (!reported.has(source)) add(source, "not reported yet", null, 0, "No evidence collected yet");
    const active = removals.filter((r) => owns.has(r.source) && ["proposed", "approved", "leased", "executed"].includes(r.state)).length;
    const myRole = mine.find((m) => m.team === t.id)?.role ?? (admin ? "admin" : null);
    return {
      id: t.id, name: t.name, myRole, members: t.members, systems,
      open: systems.reduce((n, s) => n + s.open, 0), removalsInProgress: active,
      notReporting: systems.filter((s) => !s.observedAt || Date.now() - Date.parse(s.observedAt) > 24 * 3600 * 1000).length,
    };
  });
}
