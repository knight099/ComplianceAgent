// Called by start.sh after it provisions its private disposable cluster.
import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import { issue } from "../../lib/identities.mjs";

const [dir] = process.argv.slice(2);
const db = new pg.Client({connectionString:process.env.DATABASE_URL});
await db.connect();
try {
  await db.query("CREATE DATABASE payroll");
  const source = new URL(process.env.DATABASE_URL);
  source.pathname = "/payroll";
  const payroll = new pg.Client({connectionString:source.href});
  await payroll.connect();
  try {
    await payroll.query("CREATE ROLE payroll_reader LOGIN; CREATE ROLE payroll_collector LOGIN; CREATE ROLE payroll_executor LOGIN");
    await payroll.query("CREATE TABLE public.salaries(employee_code text, salary_band text); ALTER TABLE public.salaries OWNER TO payroll_executor; GRANT SELECT ON public.salaries TO payroll_reader");
    await payroll.query(await readFile(new URL("../../relay/grant-executor-setup.sql",import.meta.url),"utf8"));
    await payroll.query("GRANT USAGE ON SCHEMA complyos_executor TO payroll_executor; GRANT SELECT, INSERT ON complyos_executor.grant_receipts TO payroll_executor");
  } finally { await payroll.end(); }
  for (const name of ["investigator","approver"]) {
    const credential = await issue(db,"operator",name,null,name === "investigator" ? "analyst" : "reviewer");
    await writeFile(dir+"/"+name,credential+"\n",{mode:0o600});
  }
  for (const [file,name] of [["collector","payroll-relay"],["executor","payroll-executor"]]) {
    await writeFile(dir+"/"+file,await issue(db,"relay",name,"payroll"),{mode:0o600});
  }
  const resource=["public","salaries"];
  const scope={source:"payroll",hrObserved:new Date().toISOString(),hrRevision:"HR-104",resources:[resource],
    employees:[{id:"EMP104",role:"payroll_reader",businessRole:"Payroll",status:"terminated"}]};
  const policy={source:"payroll",id:"offboarding",version:"1",reviewer:"Payroll owner",reference:"SOP-04",
    datasets:[{resource,classification:"restricted",roles:{Payroll:"read"}}]};
  for (const [name,data] of Object.entries({scope,policy}))
    await writeFile(dir+"/"+name+".json",JSON.stringify(data,null,2));
} finally { await db.end(); }
