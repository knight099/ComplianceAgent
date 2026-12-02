// One SQL Server connection for the relay or executor. Always encrypted: the server certificate is
// verified, except on a loopback address or with SQLSERVER_TLS=insecure for a lab server.
// URL: sqlserver://user:password@host:1433/database
import sql from "mssql";

export async function sqlserverQuery(url, { env = process.env, database } = {}) {
  if (!url) throw Error("Configure the SQL Server connection URL");
  const u = new URL(url);
  if (u.protocol !== "sqlserver:") throw Error("The SQL Server URL must start with sqlserver://");
  const local = ["127.0.0.1", "localhost", "::1"].includes(u.hostname);
  const pool = new sql.ConnectionPool({
    server: u.hostname, port: Number(u.port || 1433), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
    database: database ?? (u.pathname.slice(1) || "master"),
    options: { encrypt: true, trustServerCertificate: local || env.SQLSERVER_TLS === "insecure", appName: "ComplyOS relay" },
    pool: { max: 1, min: 0 }, requestTimeout: 30000, connectionTimeout: 10000,
  });
  await pool.connect();
  // query("... @p0 ... @p1", [a, b]): positional values bound as named parameters.
  const query = async (text, params = []) => {
    const r = pool.request();
    params.forEach((v, i) => r.input("p" + i, v));
    return (await r.query(text)).recordset ?? [];
  };
  return { query, end: () => pool.close() };
}

// Bracket-quote an identifier for dynamic SQL (database names in three-part names).
export const bracket = (s) => "[" + String(s).replace(/]/g, "]]") + "]";
