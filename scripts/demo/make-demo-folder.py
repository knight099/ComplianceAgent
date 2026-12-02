#!/usr/bin/env python3
"""Builds demo_folder/: the files to scan in the live laptop scan.

Northstar Finance is a fictional company. Every name, number, key and token here is made up:
the identity numbers are generated to pass their checksums so the scanner reports them, but
they belong to nobody, and the keys and tokens open nothing.

    python3 scripts/demo/make-demo-folder.py            # writes demo_folder/
    python3 scripts/demo/make-demo-folder.py OUT_DIR

Needs python-docx, openpyxl, python-pptx, reportlab and Pillow. LibreOffice (soffice) adds
the legacy .doc and .xls files and the OpenDocument file; without it they are skipped.
"""
import email.message, gzip, io, json, os, pathlib, random, shutil, subprocess, sys, tarfile, tempfile, zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "demo_folder"
rng = random.Random(20261202)
FIXED_TIME = (2026, 11, 28, 10, 30, 0)

# ---------- made-up identifiers that pass the scanner's checks ----------
VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
      [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]]
VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],
      [9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]]
VINV = [0,4,3,2,1,5,6,7,8,9]

def aadhaar():
    body = str(rng.randint(2, 9)) + "".join(str(rng.randint(0, 9)) for _ in range(10))
    c = 0
    for i, ch in enumerate(reversed(body)):
        c = VD[c][VP[(i + 1) % 8][int(ch)]]
    n = body + str(VINV[c])
    return "%s %s %s" % (n[:4], n[4:8], n[8:])

def pan(kind="P"):
    L = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    return "".join(rng.choice(L) for _ in range(3)) + kind + rng.choice(L) + "%04d" % rng.randint(1, 9999) + rng.choice(L)

def gstin(state="29"):
    C = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    g = state + pan("C") + "1Z"
    total = sum((lambda p: p // 36 + p % 36)(C.index(ch) * (2 if i % 2 else 1)) for i, ch in enumerate(g))
    return g + C[(36 - total % 36) % 36]

def card(prefix="4", length=16):
    n = prefix + "".join(str(rng.randint(0, 9)) for _ in range(length - len(prefix) - 1))
    for d in range(10):
        s, alt = 0, True
        for ch in reversed(n + str(d)):
            alt = not alt
            v = int(ch) * (2 if alt else 1)
            s += v - 9 if v > 9 else v
        if s % 10 == 0:
            x = n + str(d)
            return " ".join(x[i:i + 4] for i in range(0, len(x), 4))

def iban(country="GB", bank="NWBK"):
    bban = bank + "".join(str(rng.randint(0, 9)) for _ in range(14))
    moved = "".join(str(ord(c) - 55) if c.isalpha() else c for c in bban + country + "00")
    return country + "%02d" % (98 - int(moved) % 97) + bban

def phone():
    return "+91 %d%04d %05d" % (rng.randint(6, 9), rng.randint(0, 9999), rng.randint(0, 99999))

def ifsc():
    return rng.choice(["HDFC", "ICIC", "SBIN", "UTIB", "KKBK"]) + "0" + "%06d" % rng.randint(1, 999999)

def dob():
    return "%02d/%02d/%d" % (rng.randint(1, 28), rng.randint(1, 12), rng.randint(1965, 2001))

def pin():
    return str(rng.randint(110001, 799999))

FIRST = ["Aarav", "Priya", "Rohan", "Ananya", "Vikram", "Meera", "Kabir", "Isha", "Arjun", "Nisha", "Dev", "Kavya",
         "Rahul", "Sneha", "Aditya", "Pooja", "Jordan", "Farhan", "Lakshmi", "Neel"]
LAST = ["Sharma", "Iyer", "Mehta", "Reddy", "Nair", "Kapoor", "Das", "Menon", "Gupta", "Rao", "Lee", "Khan", "Pillai", "Joshi"]
STREETS = ["MG Road, Bengaluru", "Linking Road, Mumbai", "Anna Salai, Chennai", "Park Street, Kolkata", "Banjara Hills, Hyderabad",
           "Koregaon Park, Pune", "Sector 21, Gurugram", "Salt Lake, Kolkata"]

def person(i):
    first, last = FIRST[i % len(FIRST)], LAST[(i * 7) % len(LAST)]
    return {"id": "NSF-%04d" % (1001 + i), "name": "%s %s" % (first, last),
            "email": "%s.%s@northstarfinance.example" % (first.lower(), last.lower()),
            "personal_email": "%s.%s%d@gmail.com" % (first.lower(), last.lower()[0], rng.randint(10, 99)),
            "phone": phone(), "aadhaar": aadhaar(), "pan": pan(), "dob": dob(),
            "address": "%d, %s %s" % (rng.randint(1, 220), rng.choice(STREETS), pin()),
            "ifsc": ifsc(), "account": "3%010d" % rng.randint(0, 10**10 - 1),
            "salary": rng.randrange(600000, 4200000, 5000)}

STAFF = [person(i) for i in range(24)]
JORDAN = next(p for p in STAFF if p["name"] == "Jordan Lee") if any(p["name"] == "Jordan Lee" for p in STAFF) else STAFF[16]
JORDAN["name"] = "Jordan Lee"
JORDAN["email"] = "jordan.lee@northstarfinance.example"

# Made-up secrets. They have the right shape and open nothing.
AWS_KEY = "AKIA" + "".join(rng.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") for _ in range(16))
GH_TOKEN = "ghp_" + "".join(rng.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789") for _ in range(36))
# Shaped so the ComplyOS scanner sees a Slack token but it is not a real Slack token format.
SLACK = "xoxb-nsf-" + "".join(rng.choice("abcdefghijklmnopqrstuvwxyz") for _ in range(20))
DB_PW = "Nsf-Prod-" + "".join(rng.choice("abcdefghjkmnpqrstuvwxyz23456789") for _ in range(10))

def write(rel, data):
    p = OUT / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data if isinstance(data, bytes) else data.encode())
    return p

def saved(fn):
    buf = io.BytesIO()
    fn(buf)
    return buf.getvalue()

# ---------- HR ----------
def hr():
    import openpyxl
    from openpyxl.styles import Font
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Employees"
    head = ["Employee ID", "Name", "Work email", "Mobile", "Aadhaar", "PAN", "Date of birth", "Address", "Bank IFSC", "Account no", "Annual CTC"]
    ws.append(head)
    for c in ws[1]: c.font = Font(bold=True)
    for p in STAFF:
        ws.append([p["id"], p["name"], p["email"], p["phone"], p["aadhaar"], p["pan"], p["dob"], p["address"], p["ifsc"], p["account"], p["salary"]])
    master = saved(wb.save)
    write("HR/employee_master.xlsx", master)
    # The same workbook downloaded again: a duplicate.
    write("Downloads/employee_master (1).xlsx", master)

    rows = ["emp_id,name,aadhaar_no,pan_no,bank_ifsc,account_no,net_pay_inr"]
    rows += ["%s,%s,%s,%s,%s,%s,%d" % (p["id"], p["name"], p["aadhaar"], p["pan"], p["ifsc"], p["account"], p["salary"] // 12) for p in STAFF]
    write("HR/Payroll/payroll_nov_2026.csv", "\n".join(rows) + "\n")

    import docx
    d = docx.Document()
    p = STAFF[1]
    d.add_heading("Offer of employment", 1)
    d.add_paragraph("Northstar Finance Pvt Ltd · Bengaluru")
    d.add_paragraph("Dear %s," % p["name"])
    d.add_paragraph("We are pleased to offer you the role of Senior Analyst, Lending Operations, with an annual CTC of INR %s." % format(p["salary"], ","))
    d.add_paragraph("Candidate details recorded at onboarding:")
    t = d.add_table(rows=0, cols=2)
    for k, v in [("Date of birth", p["dob"]), ("PAN", p["pan"]), ("Aadhaar", p["aadhaar"]), ("Personal email", p["personal_email"]),
                 ("Mobile", p["phone"]), ("Permanent address", p["address"])]:
        r = t.add_row().cells
        r[0].text, r[1].text = k, v
    d.add_paragraph("Please sign and return this letter by 15 December 2026.")
    write("HR/Offer letters/offer_letter_%s.docx" % p["name"].split()[0].lower(), saved(d.save))

    # A resume received by email, as a PDF.
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas
    r = STAFF[12]
    def resume(buf):
        c = canvas.Canvas(buf, pagesize=A4)
        c.setFont("Helvetica-Bold", 20); c.drawString(60, 780, r["name"])
        c.setFont("Helvetica", 11)
        y = 755
        for line in ["Email: %s" % r["personal_email"], "Mobile: %s" % r["phone"], "Date of birth: %s" % r["dob"],
                     "Address: %s" % r["address"], "", "Experience", "2019-2026  Credit risk analyst, Meridian Bank",
                     "2016-2019  Analyst, Coastline Capital", "", "Education", "MBA (Finance), 2016"]:
            c.drawString(60, y, line); y -= 18
        c.save()
    write("HR/Recruitment/resume_%s.pdf" % r["name"].replace(" ", "_").lower(), saved(resume))

    # Jordan Lee's exit: the leaver from the presentation.
    j = JORDAN
    write("HR/Exits/jordan_lee_full_and_final.txt",
          "Full and final settlement - Jordan Lee\nEmployee ID: %s\nLast working day: 17 November 2026\n"
          "PAN: %s\nBank IFSC: %s  Account: %s\nPersonal email for Form 16: %s\nMobile: %s\n"
          "Laptop NSF-LT-0412 returned: NO (follow up with IT)\n" % (j["id"], j["pan"], j["ifsc"], j["account"], j["personal_email"], j["phone"]))

# ---------- Finance ----------
def finance():
    import openpyxl
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Vendors"
    ws.append(["Vendor", "GSTIN", "PAN", "Bank IFSC", "IBAN (overseas)", "Contact email"])
    for name, country in [("Brightline Print Services", None), ("Kestrel IT Solutions", None), ("Harbour Cloud Ltd", "GB"),
                          ("Sahyadri Facilities", None), ("Lumen Data GmbH", "DE"), ("Orbit Couriers", None)]:
        ws.append([name, gstin(rng.choice(["27", "29", "07", "33"])), pan("C"), ifsc(),
                   iban(country, "NWBK" if country == "GB" else "COBA") if country else "",
                   "accounts@%s.example" % name.split()[0].lower()])
    write("Finance/vendor_master.xlsx", saved(wb.save))

    cards = [{"customer_id": "C-%05d" % rng.randint(10000, 99999), "name": STAFF[i]["name"],
              "card_number": card(rng.choice(["4", "51", "52", "55"])), "expiry": "%02d/%d" % (rng.randint(1, 12), rng.randint(27, 31)),
              "email": STAFF[i]["personal_email"]} for i in range(6)]
    write("Finance/Payments/card_refunds_pending.json", json.dumps({"exported": "2026-11-29", "refunds": cards}, indent=2) + "\n")

    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas
    def invoice(buf):
        c = canvas.Canvas(buf, pagesize=A4)
        c.setFont("Helvetica-Bold", 18); c.drawString(60, 780, "TAX INVOICE  INV-2026-1184")
        c.setFont("Helvetica", 11)
        y = 750
        for line in ["Supplier: Kestrel IT Solutions, Pune", "Supplier GSTIN: %s" % gstin("27"), "",
                     "Bill to: Northstar Finance Pvt Ltd", "GSTIN: %s" % gstin("29"), "PAN: %s" % pan("C"), "",
                     "Annual endpoint support (800 devices)     INR 9,60,000", "IGST 18%                                  INR 1,72,800",
                     "Total                                     INR 11,32,800", "", "Pay by NEFT to IFSC %s" % ifsc()]:
            c.drawString(60, y, line); y -= 18
        c.save()
    write("Finance/Invoices/INV-2026-1184.pdf", saved(invoice))

    write("Finance/Payments/neft_upload_batch_118.txt",
          "".join("NEFT|%s|%s|%s|%d|Salary Nov-26\n" % (p["name"], p["ifsc"], p["account"], p["salary"] // 12) for p in STAFF[:10]))

# ---------- Sales and support ----------
def sales():
    leads = ["Company\tContact\tEmail\tPhone\tStage"]
    for i in range(12):
        p = person(100 + i)
        leads.append("%s\t%s\t%s\t%s\t%s" % (rng.choice(["Asteria Retail", "Bluepeak Logistics", "Cedar Health", "Delta Agro", "Evergreen Hotels"]),
                                             p["name"], p["personal_email"], p["phone"], rng.choice(["Qualified", "Demo", "Proposal"])))
    write("Sales/leads_q4.tsv", "\n".join(leads) + "\n")

    from pptx import Presentation
    from pptx.util import Inches, Pt
    prs = Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[0])
    s.shapes.title.text = "Asteria Retail - lending partnership"
    s.placeholders[1].text = "Account review · November 2026"
    s = prs.slides.add_slide(prs.slide_layouts[1])
    s.shapes.title.text = "Key contacts"
    body = s.placeholders[1].text_frame
    for p in [person(200), person(201)]:
        body.add_paragraph().text = "%s  ·  %s  ·  %s" % (p["name"], p["personal_email"], p["phone"])
    s.notes_slide.notes_text_frame.text = "Their CFO asked us to keep the PAN on file: %s" % pan()
    write("Sales/asteria_account_review.pptx", saved(prs.save))

    cards = []
    for i in range(5):
        p = person(300 + i)
        cards.append("BEGIN:VCARD\nVERSION:3.0\nFN:%s\nEMAIL;TYPE=work:%s\nTEL;TYPE=cell:%s\nEND:VCARD" % (p["name"], p["personal_email"], p["phone"]))
    write("Sales/exported_contacts.vcf", "\n".join(cards) + "\n")

    c = person(400)
    write("Support/ticket_88213.html",
          "<!doctype html><html><body><h1>Ticket #88213 - card blocked</h1>"
          "<p><b>Customer:</b> %s</p><p><b>Email:</b> %s</p><p><b>Mobile:</b> %s</p>"
          "<p><b>Card:</b> %s</p><p>Customer says the card was declined at a fuel station.</p></body></html>\n"
          % (c["name"], c["personal_email"], c["phone"], card("4")))
    c = person(401)
    write("Support/chat_transcript_2026-11-27.rtf",
          "{\\rtf1\\ansi\\deff0 {\\fonttbl {\\f0 Helvetica;}}\\f0\\fs22 "
          "Agent: Can you confirm your registered mobile?\\par Customer: %s\\par "
          "Agent: And your PAN for the loan file?\\par Customer: %s\\par "
          "Agent: Thank you, I have also noted your Aadhaar %s.\\par }\n" % (c["phone"], c["pan"], c["aadhaar"]))
    write("Support/app_server_2026-11-30.log",
          "".join("2026-11-30T09:%02d:11Z INFO  login ok user=%s ip=10.4.%d.%d\n" % (i, person(500 + i)["personal_email"], rng.randint(0, 255), rng.randint(1, 254)) for i in range(8))
          + "2026-11-30T09:12:45Z ERROR payment failed card=%s reason=insufficient_funds\n" % card("5")
          + "2026-11-30T09:13:02Z WARN  retry customer mobile=%s\n" % phone())

# ---------- Mail ----------
def mail():
    j = JORDAN
    msg = email.message.EmailMessage()
    msg["From"] = "Priya Iyer <priya.iyer@northstarfinance.example>"
    msg["To"] = "Alex Kapoor <alex.kapoor@northstarfinance.example>"
    msg["Subject"] = "RE: Jordan Lee - access still open after exit"
    msg["Date"] = "Fri, 27 Nov 2026 16:42:10 +0530"
    msg.set_content("Alex,\n\nJordan left on 17 November but can still open the payroll table. "
                    "Attaching the extract they ran last week so we know what left the database.\n\n"
                    "Their personal email is %s and mobile %s if we need to reach them.\n\nPriya\n" % (j["personal_email"], j["phone"]))
    rows = ["emp_id,name,aadhaar,pan,net_pay"] + ["%s,%s,%s,%s,%d" % (p["id"], p["name"], p["aadhaar"], p["pan"], p["salary"] // 12) for p in STAFF[:8]]
    msg.add_attachment(("\n".join(rows) + "\n").encode(), maintype="text", subtype="csv", filename="payroll_extract_jordan.csv")
    write("Mail/RE_ Jordan Lee - access still open after exit.eml", bytes(msg))

# ---------- Engineering ----------
def engineering():
    write("Engineering/payments-api/.env",
          "NODE_ENV=production\nDATABASE_HOST=db.internal.northstarfinance.example\nDATABASE_USER=payments_app\n"
          "PASSWORD=\"%s\"\nAWS_ACCESS_KEY_ID=%s\nAWS_REGION=ap-south-1\nSLACK_BOT_TOKEN=%s\n" % (DB_PW, AWS_KEY, SLACK))
    write("Engineering/payments-api/config/settings.yaml",
          "service: payments-api\nport: 8443\nnotifications:\n  slack_token: \"%s\"\nfraud_api:\n  url: https://fraud.vendor.example/v2\n"
          "  api_key: \"%s\"\n" % (SLACK, "fk_live_" + "".join(rng.choice("abcdef0123456789") for _ in range(32))))
    write("Engineering/scripts/sync_github_users.py",
          "import requests\n\n# TODO move to the vault before release\nGITHUB_TOKEN = \"%s\"\n"
          "password = \"%s\"\n\ndef members(org):\n    return requests.get(f\"https://api.github.com/orgs/{org}/members\",\n"
          "                        headers={\"Authorization\": f\"token {GITHUB_TOKEN}\"}).json()\n" % (GH_TOKEN, DB_PW))
    # A private key with no file extension, as SSH keys are stored.
    body = "".join(rng.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/") for _ in range(64 * 12))
    write("Engineering/keys/deploy_id_rsa",
          "-----BEGIN OPENSSH PRIVATE KEY-----\n" + "\n".join(body[i:i + 64] for i in range(0, len(body), 64)) + "\n-----END OPENSSH PRIVATE KEY-----\n")
    write("Engineering/db/customers_export.sql",
          "-- Export for the analytics migration, 2026-11-20\nINSERT INTO customers (id, name, email, mobile, pan, aadhaar) VALUES\n"
          + ",\n".join("  (%d, '%s', '%s', '%s', '%s', '%s')" % (i + 1, p["name"], p["personal_email"], p["phone"], p["pan"], p["aadhaar"])
                       for i, p in enumerate(person(600 + k) for k in range(10))) + ";\n")
    # A release bundle (.tar.gz) that shipped the production .env inside it.
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as t:
        for name, data in [("release/README.txt", b"payments-api release 4.18.2\n"),
                           ("release/.env.production", ("AWS_ACCESS_KEY_ID=%s\n" % AWS_KEY).encode()),
                           ("release/config/production.yaml", ("database:\n  host: db.internal\n  password: \"%s\"\n" % DB_PW).encode())]:
            info = tarfile.TarInfo(name); info.size = len(data); info.mtime = 1764300000
            t.addfile(info, io.BytesIO(data))
    write("Engineering/releases/payments-api-4.18.2.tar.gz", buf.getvalue())

# ---------- Shared, backups, clean files ----------
def shared():
    import docx
    d = docx.Document()
    d.add_heading("Handover notes - Jordan Lee", 1)
    d.add_paragraph("Open items: payroll reconciliation for October, vendor KYC for Lumen Data GmbH.")
    d.add_paragraph("Customer escalation contact: %s, %s" % (STAFF[5]["personal_email"], STAFF[5]["phone"]))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(zipfile.ZipInfo("handover/handover_notes.docx", FIXED_TIME), saved(d.save))
        z.writestr(zipfile.ZipInfo("handover/kyc_pending.csv", FIXED_TIME),
                   "customer,pan,aadhaar\n" + "".join("%s,%s,%s\n" % (p["name"], p["pan"], p["aadhaar"]) for p in STAFF[18:22]))
        z.writestr(zipfile.ZipInfo("handover/README.txt", FIXED_TIME), "Everything Jordan was working on.\n")
    write("Shared/jordan_lee_handover.zip", buf.getvalue())

    # An old copy in a backups folder: reported, kept out of the headline totals.
    rows = "emp_id,name,aadhaar,pan\n" + "".join("%s,%s,%s,%s\n" % (p["id"], p["name"], p["aadhaar"], p["pan"]) for p in STAFF[:12])
    write("Backups/employee_master_2025.csv.gz", gzip.compress(rows.encode(), mtime=0))

    # Clean files: nothing personal, nothing secret.
    write("Notes/q1_2027_roadmap.md", "# Q1 2027 roadmap\n\n- Launch the SME credit line in Pune and Hyderabad\n- Move the data warehouse to the new region\n- Finish SOC 2 Type II fieldwork by March\n")
    write("Notes/team_offsite_agenda.txt", "Team offsite, 12-13 December 2026\n\nDay 1: strategy review, customer panel\nDay 2: hackathon, awards dinner\n")
    import docx as _docx
    d = _docx.Document()
    d.add_heading("Information security policy (summary)", 1)
    for line in ["Access to customer data is limited to staff who need it for their role.",
                 "Access ends on an employee's last working day.", "Files with personal data are never shared by public link.",
                 "Laptops are encrypted and report to IT every day."]:
        d.add_paragraph(line, style="List Bullet")
    write("Policies/information_security_policy.docx", saved(d.save))
    write("Misc/brand_logo.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#32ba76"/>'
                                 '<text x="32" y="40" font-size="22" text-anchor="middle" fill="#fff">NF</text></svg>\n')
    # A binary file with no readable text: reported as "not inspected", never as clean.
    write("Misc/telemetry_cache.bin", bytes(rng.getrandbits(8) for _ in range(4096)))

# ---------- images ----------
def images():
    from PIL import Image, ImageDraw, ImageFont, PngImagePlugin
    def font(size):
        for f in ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/Library/Fonts/Arial.ttf", "C:/Windows/Fonts/arial.ttf"]:
            if os.path.exists(f): return ImageFont.truetype(f, size)
        return ImageFont.load_default()
    p = STAFF[3]
    img = Image.new("RGB", (1400, 820), "white")
    dr = ImageDraw.Draw(img)
    dr.rectangle([30, 30, 1370, 790], outline="black", width=4)
    dr.text((70, 70), "INCOME TAX DEPARTMENT  -  PERMANENT ACCOUNT NUMBER CARD", font=font(40), fill="black")
    for i, line in enumerate(["Name: %s" % p["name"].upper(), "Date of Birth: %s" % p["dob"], "PAN: %s" % p["pan"]]):
        dr.text((70, 260 + i * 110), line, font=font(64), fill="black")
    # The scanned KYC image: read with OCR when tesseract is installed. Its caption is stored in the
    # PNG text chunk too, so the scan finds it even without OCR.
    meta = PngImagePlugin.PngInfo()
    meta.add_text("Comment", "KYC scan for %s, PAN %s, mobile %s ." % (p["name"], p["pan"], p["phone"]))
    buf = io.BytesIO(); img.save(buf, "PNG", pnginfo=meta)
    write("HR/KYC/pan_card_scan.png", buf.getvalue())
    # A plain photo: nothing to read without OCR, so it is "not inspected".
    photo = Image.new("RGB", (800, 500), (40, 120, 90))
    ImageDraw.Draw(photo).ellipse([250, 100, 550, 400], fill=(240, 200, 80))
    buf = io.BytesIO(); photo.save(buf, "JPEG", quality=80)
    write("Misc/offsite_venue.jpg", buf.getvalue())

# ---------- legacy and OpenDocument formats (via LibreOffice) ----------
def legacy():
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if not soffice:
        print("LibreOffice not found: skipping the .doc, .xls and .odt files", file=sys.stderr)
        return
    import docx, openpyxl
    with tempfile.TemporaryDirectory() as tmp:
        tmp = pathlib.Path(tmp)
        d = docx.Document()
        a = person(700)
        d.add_heading("Home loan application", 1)
        for k, v in [("Applicant", a["name"]), ("Date of birth", a["dob"]), ("PAN", a["pan"]), ("Aadhaar", a["aadhaar"]),
                     ("Mobile", a["phone"]), ("Email", a["personal_email"]), ("Residential address", a["address"])]:
            d.add_paragraph("%s: %s" % (k, v))
        d.save(tmp / "home_loan_application_2019.docx")
        wb = openpyxl.Workbook(); ws = wb.active
        ws.append(["Name", "Card number", "Expiry", "Phone"])
        for i in range(6):
            p = person(800 + i)
            ws.append([p["name"], card(rng.choice(["4", "55"])), "%02d/29" % rng.randint(1, 12), p["phone"]])
        wb.save(tmp / "card_dispute_register.xlsx")
        d = docx.Document()
        d.add_heading("Branch visit report", 1)
        d.add_paragraph("Visited by %s (%s). Customer complaint logged by %s, mobile %s." % (STAFF[7]["name"], STAFF[7]["email"], person(900)["name"], person(901)["phone"]))
        d.save(tmp / "branch_visit_report.docx")
        for src, fmt, dest in [("home_loan_application_2019.docx", "doc:MS Word 97", "Finance/Loans/home_loan_application_2019.doc"),
                               ("card_dispute_register.xlsx", "xls:MS Excel 97", "Finance/Payments/card_dispute_register.xls"),
                               ("branch_visit_report.docx", "odt", "Operations/branch_visit_report.odt")]:
            subprocess.run([soffice, "--headless", "--convert-to", fmt, "--outdir", str(tmp), str(tmp / src)],
                           check=True, capture_output=True, timeout=180)
            out = tmp / (pathlib.Path(src).stem + "." + fmt.split(":")[0])
            write(dest, out.read_bytes())

# ---------- the policy to upload live (kept outside the scanned folder) ----------
POLICY_TITLE = "Northstar Finance - Data Handling Policy"
POLICY_META = "Version 3.2 - effective 1 October 2026 - owner: Chief Information Security Officer"
POLICY_RULES = [
    "Aadhaar and PAN numbers may only be stored on laptops of HR and Payroll staff.",
    "Bank account details, IFSC codes and IBANs may only be stored by Finance and Payroll staff.",
    "GSTIN records may only be stored by Finance staff.",
    "Customer contact details (email addresses and phone numbers) may only be stored by Sales, Support and HR staff.",
    "Dates of birth and home addresses may only be stored by HR staff.",
    "Payment card numbers must never be stored on laptops.",
    "API keys, passwords, tokens and private keys must never be stored on laptops; they belong in the secrets vault.",
    "Backups of personal data must not be kept on laptops.",
    "Employees may only keep files from systems they have been granted access to.",
    "Keep one copy of each file; duplicate copies of personal data must be deleted.",
]

def policy():
    out = ROOT / "demo_policy" if OUT == ROOT / "demo_folder" else OUT.parent / "demo_policy"
    out.mkdir(parents=True, exist_ok=True)
    name = "Northstar Data Handling Policy"
    md = "# %s\n\n%s\n\nThis policy applies to every company laptop.\n\n" % (POLICY_TITLE, POLICY_META)
    md += "".join("%d. %s\n" % (i + 1, r) for i, r in enumerate(POLICY_RULES))
    (out / (name + ".md")).write_text(md)
    import docx
    d = docx.Document()
    d.add_heading(POLICY_TITLE, 1)
    d.add_paragraph(POLICY_META)
    d.add_paragraph("This policy applies to every company laptop.")
    for r in POLICY_RULES:
        d.add_paragraph(r, style="List Number")
    (out / (name + ".docx")).write_bytes(saved(d.save))
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer
    st = getSampleStyleSheet()
    def pdf(buf):
        story = [Paragraph(POLICY_TITLE, st["Title"]), Paragraph(POLICY_META, st["Normal"]), Spacer(1, 10),
                 Paragraph("This policy applies to every company laptop.", st["Normal"]), Spacer(1, 10)]
        story += [Paragraph("%d. %s" % (i + 1, r), st["Normal"]) for i, r in enumerate(POLICY_RULES)]
        SimpleDocTemplate(buf, pagesize=A4).build(story)
    (out / (name + ".pdf")).write_bytes(saved(pdf))

def main():
    if OUT.exists():
        for child in OUT.iterdir():
            if child.name != ".gitkeep":
                shutil.rmtree(child) if child.is_dir() else child.unlink()
    OUT.mkdir(parents=True, exist_ok=True)
    for step in (hr, finance, sales, mail, engineering, shared, images, legacy, policy):
        step()
    files = sorted(p for p in OUT.rglob("*") if p.is_file() and p.name != ".gitkeep")
    print("%d files written to %s" % (len(files), OUT))

if __name__ == "__main__":
    main()
