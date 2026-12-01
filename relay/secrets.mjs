// The relay host's encrypted credential store, and a check for secret references.
//   node relay/secrets.mjs set NAME          reads the value from standard input (not echoed, not in shell history)
//   node relay/secrets.mjs list              names only
//   node relay/secrets.mjs delete NAME
//   node relay/secrets.mjs check REFERENCE   reads the secret and reports only that it worked
// Use a stored value as local:NAME in any relay setting, for example SOURCE_DATABASE_URL=local:payroll-db.
// Values never leave this host and are never printed.
import { localStore, resolveSecret, SecretError } from "../lib/secrets.mjs";

const [op, arg] = process.argv.slice(2);
try {
  const store = localStore();
  if (op === "set" && arg) {
    let value = "";
    for await (const chunk of process.stdin) value += chunk;
    value = value.replace(/\r?\n$/, "");
    if (!value) throw new SecretError("Nothing on standard input");
    store.set(arg, value);
    console.log(`Stored ${arg}. Use it as local:${arg}`);
  } else if (op === "list") {
    for (const n of store.names()) console.log(n);
  } else if (op === "delete" && arg) {
    console.log(store.delete(arg) ? "Deleted " + arg : "No such name");
  } else if (op === "check" && arg) {
    const v = await resolveSecret(arg);
    console.log(`ok: ${arg} resolved (${v.length} characters)`);
  } else {
    console.error("Usage: node relay/secrets.mjs set NAME | list | delete NAME | check REFERENCE");
    process.exitCode = 2;
  }
} catch (e) {
  console.error(e instanceof SecretError ? e.message : "Failed: " + (e.code ?? e.name));
  process.exitCode = 1;
}
