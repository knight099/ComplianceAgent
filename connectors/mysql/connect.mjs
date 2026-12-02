// One MySQL connection for the relay or executor. Always TLS: the server certificate is verified,
// except on a loopback address (the relay on the database host) or with MYSQL_TLS=insecure for a lab
// server with a self-signed certificate. MYSQL_CA_FILE names the CA that signed the server certificate.
import mysql from "mysql2/promise";
import { readFileSync } from "node:fs";

export async function mysqlQuery(url, { readOnly = false, env = process.env } = {}) {
  if (!url) throw Error("Configure the MySQL connection URL");
  const u = new URL(url);
  if (u.protocol !== "mysql:") throw Error("The MySQL URL must start with mysql://");
  const local = ["127.0.0.1", "localhost", "::1"].includes(u.hostname);
  const ssl = { rejectUnauthorized: !local && env.MYSQL_TLS !== "insecure", minVersion: "TLSv1.2", ...(env.MYSQL_CA_FILE ? { ca: readFileSync(env.MYSQL_CA_FILE) } : {}) };
  const conn = await mysql.createConnection({
    host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
    database: u.pathname.slice(1) || undefined, ssl, connectTimeout: 10000, multipleStatements: false, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
  });
  // Statement timeout (MySQL 5.7.8+ for SELECT); a read-only session for the relay.
  await conn.query("SET SESSION max_execution_time = 30000");
  if (readOnly) await conn.query("SET SESSION TRANSACTION READ ONLY");
  return {
    query: async (sql, params = []) => (await conn.query(sql, params))[0],
    end: () => conn.end(),
  };
}
