# Presenter script · ComplyOS in five minutes

**The question the presentation answers:** *Can this laptop prove it follows the company's own data policy?*

You run one real audit, start to finish, on the laptop you are presenting from. Nothing is pre-recorded. The steps are:
1. Upload a real policy document.
2. The agent scans a real folder.
3. Two people approve each fix, and the file is really moved into a quarantine folder.
4. A second scan proves the fix worked.

Every page has:

- a **step bar** at the top (1 to 6) and in the sidebar,
- a **“What happens here / Why it matters”** box you can read aloud,
- **one main green button** that moves the story forward.

The sample files in `demo_folder/` and the policy in `demo_policy/` belong to the fictional Northstar Finance; every name, number and key is made up. The access directory (who can open which system) is sample data.

## Before the meeting

Run the dashboard **on the presenting laptop itself**. The scan, quarantine and re-check run on that laptop, so use Node.js 24 and Python 3, not Docker:

```sh
npm ci
npm run demo:mock
```

Open `http://127.0.0.1:3100/audits` and switch the browser to full screen (F11, or Ctrl+Cmd+F on a Mac). If you rehearsed earlier, click **Start over** on the start page. That also moves every quarantined file back into the folder.

On macOS, **Choose a folder…** opens the Finder folder picker. On Linux it needs `zenity`. Anywhere, you can type the folder's full path instead; it is filled in with this repository's `demo_folder`.

Quarantined files go to `~/ComplyOS Quarantine/<audit time>/`. **Start over** or **Start a new audit** puts them back.

## The script

| Step | Click | Say |
| --- | --- | --- |
| Start (0:00) | **Start the audit** | “Most companies find out whether they follow their own data rules once a year, from spreadsheets. Let’s audit this laptop, live, in five minutes.” |
| 1 · Company policy (0:20) | **Upload the policy…** → `demo_policy/Northstar Data Handling Policy.docx` | “This is the company’s data-handling policy, an ordinary Word document. ComplyOS reads it and finds 10 rules. Each one quotes its sentence, so every finding can be traced back to the policy.” |
| | **Build the audit plan** | |
| 2 · Audit plan (0:50) | Point at the checks and evidence, keep **Sam Mehta · Sales Manager**, then **Approve the plan (as Alex Kapoor)** | “Each rule becomes a check, with the evidence it needs. This laptop belongs to Sam in Sales. Sam can open the CRM and the support desk, nothing in HR, payroll or finance. A person approves the plan before anything is looked at.” |
| 3 · Scan the laptop (1:20) | **Scan this folder** (the `demo_folder` path is already filled in) | “The agent reads every file: Word, Excel, PDFs, old .doc and .xls, emails and attachments, zips, code, images. Only file names, types and counts leave the laptop, never the contents.” |
| | Point at the counters, then **See the findings** | “35 files. 27 hold personal data or secrets. 26 break the policy, and 21 come from systems Sam cannot even open.” |
| 4 · Findings (2:10) | Point at `Backups/employee_master_2025.csv.gz` and `HR/employee_master.xlsx` | “A copy of the employee master is on a Sales laptop. Sam has no access to the HR share, Aadhaar and PAN are only for HR and Payroll, and it is a backup copy. Every reason quotes the policy line.” |
| | **Fix them** | |
| 5 · Fix and verify (2:50) | On the first file: **Request quarantine (as Alex)** → **Approve (as Priya)** → **Quarantine the file** | “Two people, every time. Alex asks, Priya approves. The file is moved off the laptop folder into quarantine. Look, it is gone from the folder.” (Optional: show the folder in Finder.) |
| | On a second file: **Request an exception…**, type a reason → **Approve** → **Record the exception** | “Sometimes a file is allowed for a while. That is an exception, with a reason and an approver, not a silent pass.” |
| | **Request quarantine for all critical** → **Approve all** → **Carry out** | “The rest go the same way: requested, approved, carried out.” |
| | **Re-check the folder** | “We don’t trust the change, we check it. The agent scans the folder again. Every quarantined file is confirmed gone.” |
| 6 · Report (4:00) | Scroll the report, click **Print or save as PDF** | “This is what the auditor gets: each check from the policy, the files that failed it, what was fixed, who asked, who approved and when, and what could not be read. The fingerprint changes if anything in the report changes.” |
| | **Start a new audit** (after the meeting) | Puts every quarantined file back. |

### Expected results for `demo_folder` (Sam Mehta)

| Result | Count |
| --- | --- |
| Files read | 35 |
| With personal data or secrets | 27, including one duplicate and one backup copy |
| Clean | 4 |
| Not inspected | 2: `Misc/offsite_venue.jpg` (needs OCR: install `tesseract`) and `Misc/telemetry_cache.bin` (no readable text). They are never counted as clean |
| Findings | 26, of which 23 critical and 21 from systems Sam cannot access |

To audit another person (for example Priya Iyer in HR, who may hold the HR files), click **Start over** and choose them on step 2.

## Questions people often ask

- **Does the AI change anything on its own?** No. The AI only builds the checklist. Changes need a request and a second person’s approval.
- **What if a system isn’t connected?** The check is marked “not checked”. It is never reported as passing.
- **Is this real?** The policy reading, the scan, the quarantine and the re-check are real and run on this laptop. The files belong to a fictional company, and the access directory is sample data; in production it comes from Entra ID groups and each system's permission lists.
- **Do you upload our files?** No. Only file names, types and counts of each kind of data leave the laptop. The contents and the matched numbers stay on it.

## Use your own documents

On step 1, upload your own policy: Word, PDF, Markdown, text or any other file. Rules are found from sentences like "Aadhaar and PAN numbers may only be stored by HR and Payroll staff", "Payment card numbers must never be stored on laptops", "Backups of personal data must not be kept on laptops" and "Employees may only keep files from systems they have been granted access to". On step 3, scan any folder on the laptop. Files outside `demo_folder` show their source as "not mapped", and only the policy rules are checked for them.
