# Presenter script · ComplyOS in five minutes

**The question the presentation answers:** *Can Northstar Finance prove it follows its own security rules?*

You walk through one audit from start to finish. Every page has:

- a **step bar** at the top (1 to 6) and in the sidebar,
- a **“What happens here / Why it matters”** box you can read aloud,
- **one main green button** that moves the story forward.

Northstar Finance and its people, systems and files are a fictional company; no real systems are contacted. The screens do not say “demo” or “sample data”. If someone asks whether this is a real customer, say it is a reference company built to show a full audit.

## Before the meeting

```sh
./setup.sh present
```

Open `http://localhost:3000/audits` and switch the browser to full screen (F11, or Ctrl+Cmd+F on a Mac). The address bar shows clean product addresses: `/audits`, `/audits/plan`, `/audits/findings` and so on.

Without Docker, use `npm ci && npm run demo:mock` and open `http://127.0.0.1:3100/audits`.

If you rehearsed earlier, click **Start over** on the start page (or **Start a new audit** at the end of the report).

## The script

| Step | Click | Say |
| --- | --- | --- |
| Start (0:00) | **Start the audit** | “Most companies find out whether they follow their own rules once a year, from spreadsheets. Let’s see it done in five minutes.” |
| 1 · Company policies (0:20) | Open a document, then **Let AI read the policies** | “These are the company’s own rules: an employee exit procedure and a data protection policy. The compliance team uploads them once.” |
| 2 · Audit plan (0:50) | Point at the quotes, then **Approve the plan** | “The AI turned the rules into four checks. Each check quotes the exact sentence it comes from and lists the systems it needs. A person approves the plan. The AI never decides alone what to look at.” |
| 3 · Run the audit (1:30) | **Run the audit** and let the log run | “ComplyOS connects read-only. It reads permission lists and settings, never private content such as salaries. 1,000 people, 500 files and 800 laptops are checked in seconds.” |
| 4 · Findings (2:10) | Read the red card, then **Fix this now** | “Jordan Lee left two weeks ago and can still open the payroll table and three other systems. There is also a public file with staff contact details and an unencrypted laptop. Each item has an owner. One laptop didn’t report, and the audit says so instead of guessing.” |
| | On the public file card: **Request link removal (as Alex)** → **Approve (as Priya)** → **Re-scan the file** | “Problems that aren't fixed here get a ticket in your own ServiceNow or Jira, which closes on its own. This one we can fix directly: two people again, then a re-scan proves the link is gone.” |
| | Point at the **Laptop data scan** card | “Jordan's laptop still has a payroll export: 412 Aadhaar and PAN numbers, confirmed by checksum and the column header. Only the counts left the laptop.” |
| 5 · Fix and verify (3:00) | **Request removal (as Alex)** → **Approve (as Priya)** → **Remove the access** | “Two people are involved. Alex requests, Priya approves exactly what will be removed.” |
| | The payroll database fails. Click **Retry the payroll database** | “This happens in real life. ComplyOS doesn’t mark the case as done while access is still open.” |
| | **Check again** | “We don’t trust the change, we check it. Every system is read again. All four accesses are gone.” |
| 6 · Report (4:20) | Point at the **Coverage** line, scroll the report, click **Print or save as PDF** | “First line: how much was actually scanned, out of everything we know exists. A laptop that never reported counts as not checked, never as clean. Then each rule, the evidence, what was fixed and who approved it. Audit preparation becomes one click.” |
| | Scroll to **Framework coverage** and **Signature and evidence** | “Each check maps to SOC 2, ISO 27001, PCI DSS, the DPDP Act and the DPDP Rules 2025, with a status from this audit. The report is signed, and this fingerprint changes if anything in it changes.” |

## Live laptop scan with the demo folder

`demo_folder/` holds 35 files belonging to the fictional Northstar Finance: Word, Excel, PowerPoint, legacy `.doc` and `.xls`, OpenDocument, PDF, email with an attachment, `.zip` and `.tar.gz` archives, a gzipped backup, CSV, TSV, JSON, HTML, RTF, a log, a vCard, `.env`, YAML, Python, SQL, an SSH key with no extension, images and an unknown binary. Every name, number, key and token is made up. Rebuild the folder with `python3 scripts/demo/make-demo-folder.py`.

Open **Live laptop scan**, press **Choose a folder to scan…** and pick `demo_folder`, or run `scripts/demo/laptop-scan.sh demo_folder`. The agent reads every file type, including files inside archives and email attachments. Expect these results:

| Result | Files |
| --- | --- |
| Personal data or secrets | 27 files: Aadhaar, PAN, GSTIN, IFSC, IBAN, card numbers, phone numbers, emails, dates of birth, addresses, AWS, GitHub and Slack keys, passwords in code and a private key |
| Duplicate | `Downloads/employee_master (1).xlsx`, a second copy of the employee master. It is counted only once |
| Backup | `Backups/employee_master_2025.csv.gz`. It is reported, but left out of the headline totals |
| Clean | 4 files: the roadmap, the offsite agenda, the security policy and the logo |
| Not inspected | `Misc/offsite_venue.jpg` (needs OCR: install `tesseract`) and `Misc/telemetry_cache.bin` (no readable text). They are never counted as clean |

### Audit the laptop against a policy and the user's access

1. In **1 · Company policy**, press **Upload policy…** and pick a file from `demo_policy/` (Word, PDF or Markdown; any file type works). Or press **Use the sample policy**. The 10 rules appear. Each one quotes its line in the document.
2. In **2 · Whose laptop**, pick the user. Their access comes from a mock identity directory: **Sam Mehta** (Sales) can open the CRM, the support desk and the shared drive, but not the HR share, payroll, finance, GitHub or the security mailbox.
3. Scan `demo_folder`. Every file is judged as it arrives. **Breaks the policy** means the user's role may not hold that data. **No access to source** means the file came from a system the user cannot open, yet it is on their laptop. Each reason quotes the policy line it relies on.

For Sam, `HR/employee_master.xlsx` shows: found without access to the HR file share, Aadhaar and PAN only for HR and Payroll, and IFSC codes only for Finance and Payroll. Switch to **Priya Iyer** (HR, Payroll) and the same file needs no access exception. Switch the user at any time: the audit updates without scanning again.

## Questions people often ask

- **Does the AI change anything on its own?** No. The AI only builds the checklist. Changes need a request and a second person’s approval.
- **Do you read our data?** No. ComplyOS reads who has access, not the content. File checks report only the *type* of personal data found.
- **What if a system isn’t connected?** The check is marked “not checked”. It is never reported as passing.
- **Is this a real customer?** Northstar Finance is a reference company. The same workflow runs on real systems: access removal and re-checking work live against PostgreSQL ([live run](live-demo.md)). GitHub, AWS, Entra ID and Microsoft 365 are built and tested, and are qualified with each customer during the pilot.

## Use your own documents

On step 1, open **Use your own documents instead** and upload up to eight `.txt` or `.md` files. The AI matches rules about payroll or database access, leaver access (Entra ID, AWS IAM, GitHub, Saviynt), public file sharing and laptop encryption.
