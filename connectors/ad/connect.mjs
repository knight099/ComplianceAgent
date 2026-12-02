// LDAP connection to Active Directory: ldaps:// (or ldap:// with StartTLS), certificate verified
// (AD_CA_FILE for an internal CA). Bind with a service account; the password is a secret reference.
import { Attribute, Change, Client } from "ldapts";
import { readFileSync } from "node:fs";

export async function adDirectory(url, bindDn, password, env = process.env) {
  const u = new URL(url);
  if (!["ldaps:", "ldap:"].includes(u.protocol)) throw Error("AD_URL must be ldaps://host:636 (or ldap:// for StartTLS)");
  const tls = { rejectUnauthorized: env.AD_TLS !== "insecure", minVersion: "TLSv1.2", ...(env.AD_CA_FILE ? { ca: readFileSync(env.AD_CA_FILE) } : {}) };
  const client = new Client({ url: u.href, timeout: 30000, connectTimeout: 10000, ...(u.protocol === "ldaps:" ? { tlsOptions: tls } : {}) });
  if (u.protocol === "ldap:") await client.startTLS(tls);
  await client.bind(bindDn, password);
  return {
    async search(base, { filter, attributes, scope = "sub" }) {
      const { searchEntries } = await client.search(base, { scope, filter, attributes, paged: { pageSize: 500 } });
      return searchEntries;
    },
    async modify(dn, attribute, value) {
      await client.modify(dn, new Change({ operation: "replace", modification: new Attribute({ type: attribute, values: [value] }) }));
    },
    end: () => client.unbind(),
  };
}
