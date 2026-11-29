import pg from "pg";

// Only direct table ACL entries are eligible. PostgreSQL table-level REVOKE can
// also remove column grants, so leave those cases for a DBA.
const inspect = `
SELECT current_database() AS database,c.oid::text AS table_oid,r.oid::text AS role_oid,
       c.relowner=r.oid AS owner,
       EXISTS(SELECT FROM pg_catalog.aclexplode(c.relacl) a WHERE a.grantee=r.oid AND a.privilege_type='SELECT') AS direct,
       EXISTS(SELECT FROM pg_catalog.pg_attribute col, LATERAL pg_catalog.aclexplode(col.attacl) a
         WHERE col.attrelid=c.oid AND a.grantee=r.oid AND a.privilege_type='SELECT') AS column_grant
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
JOIN pg_catalog.pg_roles r ON r.rolname=$3
WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind IN ('r','p')`;

export async function executeGrant(client, job, authorize) {
  const identity=[job.organization_id,job.proposal_id];
  const binding=JSON.stringify([job.target,job.resource,job.account]);
  const args=[...job.resource,job.account];
  const targetMatches=row => row && row.database===job.target.database &&
    row.table_oid===job.target.tableOid && row.role_oid===job.target.roleOid;
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL search_path=pg_catalog");
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='10s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[JSON.stringify(identity)]);
    const previous=await client.query(`SELECT outcome, source=$3 AND target=$4::jsonb AS matches
      FROM complyos_executor.grant_receipts WHERE organization_id=$1 AND proposal_id=$2`,[...identity,job.source,binding]);
    if (previous.rowCount) {
      await client.query("COMMIT");
      return previous.rows[0].matches ? previous.rows[0].outcome : "precondition_failed";
    }
    if (job.attempts!==1) {
      await client.query("ROLLBACK");
      return "uncertain";
    }
    const initial=(await client.query(inspect,args)).rows[0];
    if (!targetMatches(initial) || initial.owner || initial.column_grant || !(await authorize())) {
      await client.query("ROLLBACK");
      return "precondition_failed";
    }
    const table=job.resource.map(pg.escapeIdentifier).join(".");
    await client.query("LOCK TABLE ONLY "+table+" IN ACCESS EXCLUSIVE MODE");
    const before=(await client.query(inspect,args)).rows[0];
    if (!targetMatches(before) || before.owner || before.column_grant) {
      await client.query("ROLLBACK");
      return "precondition_failed";
    }
    if (before.direct) {
      await client.query("REVOKE SELECT ON TABLE "+table+" FROM "+pg.escapeIdentifier(job.account)+" RESTRICT");
      const after=(await client.query(inspect,args)).rows[0];
      if (!targetMatches(after) || after.direct) throw Error("Grant removal did not take effect");
    }
    const outcome=before.direct ? "revoked" : "already_absent";
    await client.query(`INSERT INTO complyos_executor.grant_receipts(organization_id,proposal_id,source,target,outcome)
      VALUES ($1,$2,$3,$4,$5)`,[...identity,job.source,binding,outcome]);
    await client.query("COMMIT");
    return outcome;
  } catch (error) {
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }
}
