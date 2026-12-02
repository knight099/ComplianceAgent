#!/usr/bin/env python3
"""ComplyOS endpoint data discovery.

Scans the folders IT configures on a company laptop for personal data and secrets in every
file there: documents, spreadsheets, presentations (current and legacy Office), PDFs, email
(.eml, .mbox and their attachments), archives (.zip, .tar, .gz and the files inside them),
code and configuration, and (optionally) images. Files of any other type are identified from
their first bytes, and the readable text inside binary files is searched. Then it sends a
signed report.

Privacy rules, enforced here:
- Only folders listed in the enrollment file are scanned. Symlinks are not followed.
- File contents and matched values never leave the laptop. The report holds only the
  data categories found, how many matches, file type, size, modified time and a hash.
- Paths are reported relative to the configured folder, or as hashes when
  "paths": "hashed" is set.
- Images are read only when OCR is enabled and the tesseract program is installed; without it
  only the text stored in the image (EXIF, PNG text, XMP) is searched, and an image with
  nothing there is counted as "not inspected", never as clean. So is any file with no
  readable text.
- Archives and attachments are read in memory; nothing is unpacked to disk.
"""
import argparse, base64, datetime, fnmatch, hashlib, hmac, io, json, os, pathlib, re
import shutil, subprocess, sys, time, urllib.parse, urllib.request, zipfile

COLLECTOR = "content-scan/1"

# ---------- detectors ----------
VERHOEFF_D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],
              [4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],
              [8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]]
VERHOEFF_P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],
              [9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]]

def verhoeff_ok(num):
    c = 0
    for i, ch in enumerate(reversed(num)):
        c = VERHOEFF_D[c][VERHOEFF_P[i % 8][int(ch)]]
    return c == 0

def luhn_ok(num):
    total, alt = 0, False
    for ch in reversed(num):
        d = int(ch)
        if alt:
            d *= 2
            if d > 9: d -= 9
        total += d
        alt = not alt
    return total % 10 == 0

GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"

def gstin_ok(g):
    if not re.fullmatch(r"(0[1-9]|[1-3]\d|97|99)[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]", g):
        return False
    total = 0
    for i, ch in enumerate(g[:14]):
        p = GSTIN_CHARS.index(ch) * (2 if i % 2 else 1)
        total += p // 36 + p % 36
    return GSTIN_CHARS[(36 - total % 36) % 36] == g[14]

def iban_ok(m):
    v = re.sub(r"\s", "", m)
    if not 15 <= len(v) <= 34: return False
    moved = "".join(str(ord(c) - 55) if c.isalpha() else c for c in v[4:] + v[:4])
    return int(moved) % 97 == 1

MONTHS = {m: i + 1 for i, m in enumerate(["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"])}

def birth_date_ok(text):
    g = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})$", text)
    if g: y, mo, d = int(g[1]), int(g[2]), int(g[3])
    else:
        g = re.search(r"(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$", text)
        if g: d, mo, y = int(g[1]), int(g[2]), int(g[3])
        else:
            g = re.search(r"(\d{1,2})\s+([A-Za-z]{3})[a-z]*,?\s+(\d{4})$", text)
            if not g: return False
            d, mo, y = int(g[1]), MONTHS.get(g[2].lower()), int(g[3])
    try:
        datetime.date(y, mo or 0, d)
    except (ValueError, TypeError):
        return False
    return 1900 <= y <= datetime.date.today().year - 10

DATE = r"(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*,?\s+\d{4})"

def phone_shape(m):
    """Indian mobiles (6-9 then 9 digits, optional +91/0) and international numbers written with "+"."""
    t, d = m.strip(), digits(m)
    if t.startswith("+"):
        return 10 <= len(d) <= 13 and (not t.startswith("+91") or re.fullmatch(r"91[6-9]\d{9}", d) is not None)
    return any(re.fullmatch(p, d) for p in (r"[6-9]\d{9}", r"0[6-9]\d{9}", r"91[6-9]\d{9}"))

def digits(s):
    return re.sub(r"\D", "", s)

DETECTORS = [
    # (category, regex, validator or None)
    ("email address", re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b"), None),
    ("phone number", re.compile(r"(?<![\w+])\+?\d[\d\s().-]{8,16}\d(?![\w])"), lambda m: phone_shape(m)),
    # Not part of a longer grouped number (the last 12 digits of "4111 1111 1111 1111" are not an Aadhaar).
    ("Aadhaar number", re.compile(r"(?<!\d)(?<!\d[\s-])[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?![\s-]?\d)"), lambda m: verhoeff_ok(digits(m))),
    ("PAN", re.compile(r"\b[A-Z]{3}[PCHFATBLJG][A-Z]\d{4}[A-Z]\b"), None),
    ("GSTIN", re.compile(r"\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b"), gstin_ok),
    ("payment card number", re.compile(r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)"), lambda m: luhn_ok(digits(m)) and 13 <= len(digits(m)) <= 19),
    ("US SSN", re.compile(r"(?<!\d)(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?!\d)"), None),
    ("IBAN", re.compile(r"\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,3})?\b"), iban_ok),
    ("IFSC code", re.compile(r"\b[A-Z]{4}0[A-Z0-9]{6}\b"), None),
    ("date of birth", re.compile(r"(?i)\b(?:d\.?o\.?b\.?|date of birth|birth ?date|born on)\b[\s:=,-]{0,4}" + DATE), birth_date_ok),
    ("address", re.compile(r"(?i)\b(?:address|addr|residing at|residence|permanent address)\b[^\n]{3,100}?(?<!\d)[1-9]\d{5}(?!\d)"), None),
    ("private key", re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----"), None),
    ("AWS access key", re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"), None),
    ("GitHub token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{36,}\b"), None),
    ("Slack token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b"), None),
    ("API key or password in code", re.compile(
        r"(?i)\b(?:api[_-]?key|secret|passw(?:or)?d|access[_-]?token|client[_-]?secret)\b[\"']?\s*[:=]\s*[\"'][^\"'\s]{8,}[\"']"), None),
]


# Detection ruleset version (same as RULESET_VERSION in lib/agent/privacy-guard.mjs).
RULESET_VERSION = "2026.12.3"
# Validated: checksum or strict structure. Self-evident: the pattern names what it is.
VALIDATED = {"Aadhaar number", "PAN", "GSTIN", "payment card number", "US SSN", "email address", "IBAN", "IFSC code", "date of birth"}
NAMED_BY_MATCH = {"address", "date of birth"}
NEEDS_ANCHOR = {"address"}  # counted only next to a strong identifier in the same text
ANCHORS = {"Aadhaar number", "PAN", "payment card number", "GSTIN", "US SSN", "IBAN", "IFSC code", "email address"}
SELF_EVIDENT = {"private key", "AWS access key", "GitHub token", "Slack token", "API key or password in code"}
CONTEXT = {
    "Aadhaar number": re.compile(r"aadhaa?r|uidai|\buid\b|\baadhar", re.I),
    "PAN": re.compile(r"\bpan\b|permanent account|income ?tax", re.I),
    "GSTIN": re.compile(r"gstin|\bgst\b|goods and services", re.I),
    "payment card number": re.compile(r"\bcard|credit|debit|\bcc\b|visa|master ?card|rupay|amex", re.I),
    "IBAN": re.compile(r"\biban\b|swift|\bbic\b", re.I),
    "US SSN": re.compile(r"\bssn\b|social security", re.I),
    "email address": re.compile(r"e-?mail|\bmail", re.I),
    "IFSC code": re.compile(r"\bifsc|bank|branch|neft|rtgs|imps", re.I),
    "phone number": re.compile(r"phone|mobile|\bmob\b|contact|whats ?app|\btel\b|\bcall\b", re.I),
}
WINDOW = 60

def tier_of(name, text, start, end):
    # Field names use separators ("pan_no", "aadhaar-number"): split them into words.
    near = re.sub(r"[_\-.]+", " ", text[max(0, start - WINDOW):start] + " " + text[end:end + WINDOW])
    self_evident = name in SELF_EVIDENT
    ctx = self_evident or name in NAMED_BY_MATCH or bool(CONTEXT.get(name) and CONTEXT[name].search(near))
    valid = self_evident or name in VALIDATED
    return "high" if valid and ctx else "medium" if valid or ctx else "low"

# Same order as the JavaScript rules: secrets first, then the most specific identifiers. A match
# that overlaps one already counted is skipped, so the digits inside an IBAN or a card are not
# counted again as something else (JavaScript masks each match before the next rule runs).
ORDER = ["private key", "AWS access key", "GitHub token", "Slack token", "API key or password in code", "email address",
         "GSTIN", "IBAN", "IFSC code", "date of birth", "payment card number", "Aadhaar number", "PAN", "US SSN",
         "phone number", "address"]

def detect(text, tiers=None, values=None):
    """Counts per category. If `tiers` is a dict, it also receives {category: {high, medium, low}}:
    high = validated and confirmed by nearby words, medium = one of the two, low = pattern only."""
    found, taken = {}, []
    rank = {n: i for i, n in enumerate(ORDER)}
    for name, rx, check in sorted(DETECTORS, key=lambda d: rank.get(d[0], len(ORDER))):
        n = 0
        for m in rx.finditer(text):
            if check is not None and not check(m.group(0)):
                continue
            if name != "address" and any(a < m.end() and m.start() < b for a, b in taken):
                continue
            if name != "address":
                taken.append(m.span())
            n += 1
            if values is not None:
                values.setdefault(name, set()).add(m.group(0))
            if tiers is not None:
                t = tiers.setdefault(name, {"high": 0, "medium": 0, "low": 0})
                t[tier_of(name, text, m.start(), m.end())] += 1
        if n:
            found[name] = n
    if not ANCHORS & found.keys():
        for name in NEEDS_ANCHOR:
            found.pop(name, None)
            if tiers is not None: tiers.pop(name, None)
            if values is not None: values.pop(name, None)
    return found

# ---------- environments and keyed fingerprints (twin of lib/environment.mjs) ----------
def _word(w): return r"(?:^|[^a-z0-9])(?:" + w + r")(?:[^a-z0-9]|$)"
ENVIRONMENT_RULES = [
    ("test", _word(r"tests?|testing|fixtures?|samples?|dummy|mocks?|fake|seeds?|staging|stage|dev|develop|qa|uat|sandbox|demo")),
    ("backup", _word(r"backups?|bak|bkp|dumps?|snapshots?|copy of|.*_bak|.*_backup|.*\.bak")),
    ("archive", _word(r"archives?|archived|old|history|historical|legacy|retired|deprecated")),
]
_ENV = [(e, re.compile(rx, re.I)) for e, rx in ENVIRONMENT_RULES]

def environment_of(location):
    text = re.sub(r"([a-z])([A-Z])", r"\1 \2", str(location or ""))
    text = re.sub(r"[_\-./\\]+", " ", text).lower()
    for env, rx in _ENV:
        if rx.search(text): return env
    return "production"

def normalize_value(v):
    return re.sub(r"[^a-z0-9@.]", "", str(v).lower())

def value_fingerprint(key, category, value):
    """HMAC-SHA256 with a secret kept in the customer network; a plain hash of an identifier can be reversed."""
    return hmac.new(key, (category + ":" + normalize_value(value)).encode(), hashlib.sha256).hexdigest()[:32]

# ---------- file types ----------
# Every regular file in an approved folder is looked at. Known extensions pick the reader; anything
# else is identified from its first bytes (zip, PDF, OLE, gzip, text), and binary files nobody has a
# reader for are searched for the readable text inside them. A file with no readable text is counted
# as "not inspected", never as clean.
CODE = {".py",".js",".mjs",".cjs",".ts",".tsx",".jsx",".java",".kt",".go",".rb",".php",".cs",".c",".cc",".cpp",".h",
        ".rs",".swift",".scala",".sh",".ps1",".sql",".tf",".yaml",".yml",".toml",".ini",".cfg",".conf",".properties",".env",".ipynb",
        ".bat",".cmd",".pl",".r",".lua",".gradle",".pem",".key",".crt",".pub",".tfvars"}
TEXT = {".txt",".csv",".tsv",".md",".json",".xml",".log",".html",".htm",".rtf",".vcf",".ics",".jsonl",".ndjson",".srt",
        ".tex",".rst",".text",".svg",".markdown",".mhtml",".eml.txt"}
OFFICE = {".docx",".xlsx",".pptx",".odt",".ods",".odp",".docm",".xlsm",".pptm",".dotx",".xltx",".potx",".ott",".ots"}
LEGACY = {".doc",".xls",".ppt",".msg",".pps",".dot",".xlt",".pub",".vsd",".wps",".xlsb"}
EMAIL = {".eml",".mbox",".emlx"}
ARCHIVE = {".zip",".jar",".tar",".tgz",".gz",".bz2",".xz",".tbz2",".txz"}
IMAGES = {".png",".jpg",".jpeg",".tif",".tiff",".bmp",".gif",".webp",".heic"}
PDF = {".pdf"}

DEFAULT_EXCLUDES = ["*/.git/*", "*/node_modules/*", "*/.venv/*", "*/venv/*", "*/__pycache__/*", "*/.cache/*",
                    "*/Library/*", "*/AppData/*", "*/.Trash/*", "*/$RECYCLE.BIN/*",
                    "*/.DS_Store", "*/Thumbs.db", "*/desktop.ini", "*/~$*", "*/.gitkeep", "*/._*"]

OLE_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"

def kind_from_name(name):
    lower = name.lower()
    ext = os.path.splitext(lower)[1]
    if os.path.basename(lower).startswith(".env"): return "code"
    if lower.endswith((".tar.gz", ".tar.bz2", ".tar.xz")): return "archive"
    for kind, exts in (("code", CODE), ("document", TEXT), ("office", OFFICE), ("legacy office", LEGACY),
                       ("email", EMAIL), ("archive", ARCHIVE), ("pdf", PDF), ("image", IMAGES)):
        if ext in exts: return kind
    return None

def kind_from_bytes(head):
    """Identifies a file without a known extension from its first bytes."""
    if head.startswith(b"%PDF"): return "pdf"
    if head.startswith(OLE_MAGIC): return "legacy office"
    if head.startswith(b"PK\x03\x04"): return "zip"
    if head.startswith((b"\x1f\x8b", b"BZh", b"\xfd7zXZ")) or head[257:262] == b"ustar": return "archive"
    if head.startswith((b"\x89PNG", b"\xff\xd8\xff", b"GIF8", b"II*\x00", b"MM\x00*")): return "image"
    if re.match(rb"(?i)(from |return-path:|received:|delivered-to:|message-id:|mime-version:)", head[:200]) and b"\n" in head: return "email"
    if head.startswith((b"\xff\xfe", b"\xfe\xff", b"\xef\xbb\xbf")): return "document"
    if not head or b"\0" not in head[:4096]:
        sample = head[:4096]
        printable = sum(32 <= b < 127 or b in (9, 10, 13) or b >= 128 for b in sample)
        if not sample or printable / len(sample) > 0.9: return "document"
    return "other"

def kind_of(path):
    """Every file gets a kind. Known extensions first, then the file's own first bytes."""
    kind = kind_from_name(path.name)
    if kind in ("office", "legacy office", "archive", "pdf", "image", "email", None):
        try:
            with open(path, "rb") as f: head = f.read(4096)
        except Exception:
            return kind or "other"
        sniffed = kind_from_bytes(head)
        # A ".docx" that is really an OLE file is an encrypted Office file: keep "office" for that check.
        if kind == "office" and sniffed == "legacy office": return "office"
        if kind is None or (kind not in ("image", "archive") and sniffed in ("pdf", "legacy office", "zip", "archive")):
            kind = sniffed
    if kind == "zip":
        try:
            with zipfile.ZipFile(path) as z:
                office = any(n.startswith(("word/", "xl/", "ppt/")) or n == "content.xml" for n in z.namelist())
        except Exception:
            office = False
        kind = "office" if office else "archive"
    return kind

def protection_of(path, kind):
    """Whether an Office or PDF file is password-protected. An encrypted .docx/.xlsx/.pptx is an OLE
    compound file (not a zip) holding an EncryptionInfo stream; an encrypted PDF has an /Encrypt
    entry in its trailer. Returns "password" or None."""
    try:
        with open(path, "rb") as f:
            head = f.read(4096)
            if kind == "office":
                if head[:8] == OLE_MAGIC:
                    f.seek(0)
                    data = f.read(1024 * 1024)
                    return "password" if "EncryptionInfo".encode("utf-16-le") in data or b"EncryptedPackage" in data or "EncryptedPackage".encode("utf-16-le") in data else None
                return None
            if kind == "pdf":
                f.seek(0, 2)
                size = f.tell()
                f.seek(max(0, size - 65536))
                tail = f.read()
                return "password" if b"/Encrypt" in tail or b"/Encrypt" in head else None
    except Exception:
        return None
    return None

# ---------- readers (all work on bytes, so archives and email attachments reuse them) ----------
def decode_text(raw):
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")): return raw.decode("utf-16", "replace")
    if raw[:4096].count(b"\0") > len(raw[:4096]) // 4 and len(raw) > 1:
        # UTF-16 without a byte-order mark (Windows exports).
        return raw.decode("utf-16-le" if raw[1:2] == b"\0" else "utf-16-be", "replace")
    return raw.decode("utf-8-sig", "replace")

def printable_strings(raw, minimum=4):
    """The readable runs inside a binary file: 8-bit text and UTF-16 text (legacy Word, Excel, Outlook)."""
    out = [m.group(0).decode("latin-1") for m in re.finditer(rb"[\x20-\x7e\t]{%d,}" % minimum, raw)]
    out += [m.group(0).decode("utf-16-le", "replace") for m in re.finditer(rb"(?:[\x20-\x7e\t]\x00){%d,}" % minimum, raw)]
    return "\n".join(out)

def office_text(z, limit):
    parts = []
    for info in z.infolist():
        n = info.filename
        if n.endswith(".xml") and (n.startswith(("word/", "xl/sharedStrings", "xl/worksheets/", "ppt/slides/", "ppt/notesSlides/",
                                                  "ppt/comments", "docProps/")) or n == "content.xml"):
            if info.file_size > limit: continue
            xml = z.read(info).decode("utf-8", "replace")
            # Keep the layout readable: a table cell is followed by " : " (so "Date of birth" in one cell and
            # the date in the next read as a label and its value), and paragraphs and rows end with " .",
            # so a number at the end of one cell never runs into the number that starts the next.
            xml = re.sub(r"</(?:w:p|a:p|text:p)>\s*(?=</(?:w:tc|table:table-cell)>)", " ", xml)
            xml = re.sub(r"</(?:w:tc|table:table-cell|c)>", " : ", xml)
            xml = re.sub(r"</(?:w:p|a:p|text:p|w:tr|table:table-row|row|si)>", " .\n", xml)
            xml = re.sub(r"<[^>]+>", " ", xml)
            xml = xml.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"').replace("&apos;", "'")
            parts.append(re.sub(r"[ \t]+", " ", xml))
    return " ".join(parts)

def _pdf_unescape(s):
    out, i = bytearray(), 0
    esc = {b"n": b"\n", b"r": b"\r", b"t": b"\t", b"b": b"\b", b"f": b"\f", b"(": b"(", b")": b")", b"\\": b"\\"}
    while i < len(s):
        c = s[i:i + 1]
        if c == b"\\" and i + 1 < len(s):
            nxt = s[i + 1:i + 2]
            if nxt in esc: out += esc[nxt]; i += 2; continue
            m = re.match(rb"[0-7]{1,3}", s[i + 1:i + 4])
            if m: out.append(int(m.group(0), 8) & 255); i += 1 + len(m.group(0)); continue
            i += 2; continue
        out += c; i += 1
    return bytes(out)

def pdf_text(raw):
    """Text from a PDF without external programs: inflates content streams, maps glyph codes through
    ToUnicode tables where fonts have them, and reads the strings drawn by text operators."""
    import zlib
    streams = []
    for m in re.finditer(rb"(?<!end)stream\r?\n", raw):
        end = raw.find(b"endstream", m.end())
        if end < 0: break
        data = raw[m.end():end]
        header = raw[max(0, m.start() - 600):m.start()]
        header = header[header.rfind(b"<<"):] if b"<<" in header else b""
        filters = re.findall(rb"/(FlateDecode|Fl|ASCII85Decode|A85|ASCIIHexDecode|AHx|[A-Za-z0-9]+Decode)", header)
        try:
            for f in filters:
                if f in (b"FlateDecode", b"Fl"): data = zlib.decompressobj().decompress(data)
                elif f in (b"ASCII85Decode", b"A85"):
                    data = data.strip()
                    if data.startswith(b"<~"): data = data[2:]
                    data = base64.a85decode(data.split(b"~>")[0], ignorechars=b" \t\r\n")
                elif f in (b"ASCIIHexDecode", b"AHx"): data = bytes.fromhex(re.sub(rb"[^0-9A-Fa-f]", b"", data.split(b">")[0]).decode())
                else: break  # image codecs (DCT, JPX, CCITT): no text inside
        except Exception:
            pass
        streams.append(data)
    cmap = {}
    for s in streams:
        if b"begincmap" not in s: continue
        for block in re.findall(rb"beginbfchar(.*?)endbfchar", s, re.S):
            for a, b in re.findall(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", block):
                try: cmap[a.upper()] = bytes.fromhex(b.decode()).decode("utf-16-be", "replace")
                except Exception: pass
        for block in re.findall(rb"beginbfrange(.*?)endbfrange", s, re.S):
            for a, b, c in re.findall(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", block):
                lo, hi, start, width = int(a, 16), int(b, 16), int(c, 16), len(a)
                for k in range(lo, min(hi, lo + 4096) + 1):
                    cmap[("%0*X" % (width, k)).encode()] = chr(start + k - lo) if start + k - lo < 0x110000 else ""
    width = len(next(iter(cmap))) if cmap else 4

    def hexstr(h):
        h = re.sub(rb"\s", b"", h).upper()
        if cmap:
            return "".join(cmap.get(h[i:i + width], "") for i in range(0, len(h), width))
        try: return bytes.fromhex((h + b"0" * (len(h) % 2)).decode()).decode("latin-1")
        except Exception: return ""

    out = []
    token = re.compile(rb"\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)|<[0-9A-Fa-f\s]*>(?!>)|\]\s*TJ|T\*|Tj|'|\"|Td|TD|Tm|ET", re.S)
    for s in streams:
        if b"BT" not in s: continue
        line = []
        for t in token.finditer(s):
            v = t.group(0)
            if v.startswith(b"("): line.append(_pdf_unescape(v[1:-1]).decode("latin-1"))
            elif v.startswith(b"<"): line.append(hexstr(v[1:-1]))
            elif v in (b"Td", b"TD", b"Tm", b"T*", b"'", b"\"", b"ET") or v.endswith(b"TJ") or v == b"Tj":
                if v in (b"Td", b"TD", b"Tm", b"T*", b"ET", b"'", b"\""): line.append("\n")
                else: line.append(" ")
        out.append("".join(line))
    return "\n".join(out)

def email_text(raw, depth, tools, limit, budget):
    import email, email.policy
    messages = [raw]
    if raw.startswith(b"From ") or b"\nFrom " in raw[:limit]:
        messages = [m for m in re.split(rb"(?m)^From .*\r?\n", raw) if m.strip()]
    parts = []
    for one in messages[:500]:
        msg = email.message_from_bytes(one, policy=email.policy.default)
        for h in ("From", "To", "Cc", "Reply-To", "Subject"):
            if msg.get(h): parts.append("%s: %s" % (h, msg.get(h)))
        for part in msg.walk():
            if part.is_multipart(): continue
            payload = part.get_payload(decode=True) or b""
            name = part.get_filename()
            if name or part.get_content_maintype() not in ("text",):
                text, _ = extract(name or "attachment", payload[:limit], depth + 1, tools, limit, budget)
                if text: parts.append(text)
            else:
                parts.append(decode_text(payload[:limit]))
    return "\n".join(parts)

def archive_text(raw, name, depth, tools, limit, budget):
    import tarfile, gzip, bz2, lzma
    parts = []
    def member(mname, data):
        if budget[0] <= 0: return
        budget[0] -= len(data)
        text, _ = extract(mname, data, depth + 1, tools, limit, budget)
        if text: parts.append(text)
    if raw.startswith(b"PK\x03\x04"):
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            for info in z.infolist()[:2000]:
                if info.is_dir() or info.flag_bits & 0x1: continue  # encrypted member: cannot be read
                with z.open(info) as f: member(info.filename, f.read(limit))
        return "\n".join(parts)
    try:
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:*") as t:
            for info in t.getmembers()[:2000]:
                if not info.isfile(): continue
                f = t.extractfile(info)
                if f: member(info.name, f.read(limit))
        return "\n".join(parts)
    except tarfile.TarError:
        pass
    for opener in (gzip.GzipFile, bz2.BZ2File, lzma.LZMAFile):
        try:
            with opener(fileobj=io.BytesIO(raw)) as f: data = f.read(limit)
        except Exception:
            continue
        inner = re.sub(r"\.(gz|bz2|xz|tgz|tbz2|txz)$", "", name, flags=re.I) or "inner"
        member(inner, data)
        return "\n".join(parts)
    return None

def extract(name, raw, depth, tools, limit, budget):
    """Text of one file given its name and bytes. Returns (text, None) or (None, reason)."""
    kind = kind_from_name(name) or kind_from_bytes(raw[:4096])
    if kind in ("office", "archive") or kind is None:
        sniffed = kind_from_bytes(raw[:4096])
        if sniffed in ("zip", "pdf", "legacy office", "archive"): kind = sniffed
    try:
        if kind in ("code", "document"):
            return decode_text(raw[:limit]), None
        if kind in ("office", "zip"):
            with zipfile.ZipFile(io.BytesIO(raw)) as z:
                names = z.namelist()
                if any(n.startswith(("word/", "xl/", "ppt/")) or n == "content.xml" for n in names):
                    return office_text(z, limit), None
            if depth >= 3: return None, "nested too deep"
            return archive_text(raw, name, depth, tools, limit, budget), None
        if kind == "archive":
            if depth >= 3: return None, "nested too deep"
            text = archive_text(raw, name, depth, tools, limit, budget)
            return (text, None) if text is not None else (None, "unreadable archive")
        if kind == "email":
            return email_text(raw, depth, tools, limit, budget), None
        if kind == "pdf":
            return pdf_text(raw), None
        if kind == "legacy office":
            return printable_strings(raw[:limit]), None
        if kind == "image":
            if tools.get("tesseract"):
                out = subprocess.run([tools["tesseract"], "stdin", "-", "--psm", "3"], input=raw, capture_output=True, timeout=60)
                return out.stdout[:limit].decode("utf-8", "replace"), None
            return None, "OCR not enabled"
        text = printable_strings(raw[:limit], 8)
        return (text, None) if len(text) >= 32 else (None, "no readable text")
    except Exception:
        return None, "unreadable"

def read_text(path, kind, limit, tools, max_bytes=None):
    """Returns text, or None with a reason when the file cannot be inspected."""
    if kind in ("code", "document"):
        with open(path, "rb") as f:
            raw = f.read(limit)
        return decode_text(raw), None
    if kind == "pdf" and tools.get("pdftotext"):
        out = subprocess.run([tools["pdftotext"], "-q", "-l", "50", str(path), "-"], capture_output=True, timeout=60)
        text = out.stdout[:limit].decode("utf-8", "replace")
        if text.strip(): return text, None
    if kind == "image":
        if tools.get("tesseract"):
            out = subprocess.run([tools["tesseract"], str(path), "-", "--psm", "3"], capture_output=True, timeout=60)
            return out.stdout[:limit].decode("utf-8", "replace"), None
        # Without OCR only the text stored in the image (EXIF, PNG text chunks, XMP) can be read.
        with open(path, "rb") as f:
            meta = printable_strings(f.read(limit), 8)
        found = detect(meta)
        return (meta, None) if found else (None, "OCR not enabled")
    with open(path, "rb") as f:
        raw = f.read(max_bytes or limit)
    return extract(path.name, raw, 0, tools, limit, [limit * 4])

# ---------- live reporting (presentations) ----------
class Live:
    """Streams what the scan is doing to a dashboard as it happens, for demonstrations.

    Sends the same privacy-limited facts as the final report: the file's path relative to the scanned
    folder, its type and size, and the data categories with counts. Matched values and file contents
    are never sent. Plain HTTP is accepted only for this computer (localhost); anything else needs HTTPS.
    A dashboard that is not running never stops the scan.
    """
    def __init__(self, url, device, pace=0.0):
        host = urllib.parse.urlparse(url).hostname or ""
        if not (url.startswith("https://") or (url.startswith("http://") and host in ("localhost", "127.0.0.1", "::1"))):
            raise ValueError("--live needs an HTTPS address, or http://localhost for a demonstration on this computer")
        self.url, self.device, self.pace = url, device, pace
        self.queue, self.snapshot, self.last, self.warned = [], None, 0.0, False

    def add(self, event, stats=None, totals=None):
        self.queue.append(event)
        if stats is not None: self.snapshot = {"stats": dict(stats), "totals": dict(totals or {})}
        if self.pace: time.sleep(self.pace)
        if time.monotonic() - self.last > 0.3 or event.get("type") in ("start", "done"): self.flush()

    def flush(self):
        while self.queue or self.snapshot:
            body = json.dumps({"device": self.device, "events": self.queue[:200], "progress": self.snapshot}).encode()
            try:
                urllib.request.urlopen(urllib.request.Request(self.url, body, {"Content-Type": "application/json"}), timeout=5).read()
                del self.queue[:200]
                self.snapshot = None if not self.queue else self.snapshot
            except Exception as e:
                self.queue = self.queue[-500:]
                if not self.warned:
                    self.warned = True
                    print("live dashboard not reachable (%s); the scan continues" % type(e).__name__, file=sys.stderr)
                break
        self.last = time.monotonic()

# ---------- scan ----------
def scan(cfg, salt=b"", live=None):
    opts = cfg.get("content_scan") or {}
    # Fingerprints use the installation's value key when IT distributes one (the same key on every
    # laptop and relay, never sent to ComplyOS), so duplicates are recognised across machines;
    # otherwise the laptop's own key.
    value_key = bytes.fromhex(cfg["value_key"]) if cfg.get("value_key") else (salt or b"complyos")
    roots = opts.get("roots") or []
    if not roots: raise ValueError("content_scan.roots must list the folders IT approved for scanning")
    excludes = DEFAULT_EXCLUDES + list(opts.get("exclude") or [])
    max_bytes = int(opts.get("max_file_mb", 20)) * 1024 * 1024
    read_limit = int(opts.get("read_limit_mb", 5)) * 1024 * 1024
    max_files = int(opts.get("max_files", 200000))
    deadline = time.monotonic() + int(opts.get("time_limit_s", 1800))
    path_mode = opts.get("paths", "relative")
    max_findings = int(opts.get("max_findings", 1500))
    tools = {"pdftotext": shutil.which("pdftotext")}
    if opts.get("ocr"): tools["tesseract"] = shutil.which("tesseract")

    stats = {"files_seen": 0, "inspected": 0, "with_findings": 0, "skipped_large": 0, "unreadable": 0,
             "not_inspected": {}, "by_kind": {}, "password_protected": 0, "duplicates": 0, "by_environment": {}, "clean": 0}
    totals, findings, confidence = {}, [], {}
    # Headline totals count production files only, each distinct file once. Test, backup and
    # archive locations are reported beside them in other_totals.
    other_totals, seen_files, distinct = {}, set(), {}
    partial = False
    if live: live.add({"type": "start", "roots": len(roots), "started": datetime.datetime.now(datetime.timezone.utc).isoformat()}, stats, totals)
    for root_label, root in enumerate(roots):
        base = pathlib.Path(os.path.expandvars(os.path.expanduser(root)))
        if not base.is_dir():
            stats["not_inspected"]["missing folder"] = stats["not_inspected"].get("missing folder", 0) + 1
            continue
        for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
            dirnames[:] = [d for d in dirnames if not any(fnmatch.fnmatch(os.path.join(dirpath, d) + "/", p) for p in excludes)]
            for name in filenames:
                if time.monotonic() > deadline or stats["files_seen"] >= max_files:
                    partial = True
                    break
                path = pathlib.Path(dirpath, name)
                if path.is_symlink() or any(fnmatch.fnmatch(str(path), p) for p in excludes): continue
                kind = kind_of(path)
                label = ("folder-%d/" % (root_label + 1)) + str(path.relative_to(base)).replace("\\", "/")
                def tell(status, categories=None, **more):
                    if live: live.add(dict(type="file", file=label, kind=kind, status=status, categories=categories or {}, **more), stats, totals)
                stats["files_seen"] += 1
                stats["by_kind"][kind] = stats["by_kind"].get(kind, 0) + 1
                protected = protection_of(path, kind) if kind in ("office", "pdf") else None
                if protected: stats["password_protected"] += 1
                try:
                    st = path.stat()
                    if st.st_size > max_bytes:
                        stats["skipped_large"] += 1
                        tell("not inspected", reason="too large")
                        continue
                    if protected and kind == "office":
                        # Encrypted Office content cannot be read without the password: counted, not guessed.
                        stats["not_inspected"]["password-protected"] = stats["not_inspected"].get("password-protected", 0) + 1
                        tell("not inspected", reason="password-protected")
                        continue
                    text, reason = read_text(path, kind, read_limit, tools, max_bytes)
                except Exception:
                    stats["unreadable"] += 1
                    tell("not inspected", reason="unreadable")
                    continue
                if text is None:
                    stats["not_inspected"][reason] = stats["not_inspected"].get(reason, 0) + 1
                    tell("not inspected", reason=reason)
                    continue
                stats["inspected"] += 1
                tiers, values = {}, {}
                found = detect(text, tiers, values)
                del text
                if not found:
                    stats["clean"] += 1
                    tell("clean")
                    continue
                with open(path, "rb") as f:
                    digest = hmac.new(value_key, f.read(max_bytes), hashlib.sha256).hexdigest()[:32]
                rel = str(path.relative_to(base)).replace("\\", "/")
                env = environment_of(rel)
                duplicate = digest in seen_files
                seen_files.add(digest)
                stats["by_environment"][env] = stats["by_environment"].get(env, 0) + 1
                if duplicate:
                    stats["duplicates"] += 1
                elif env == "production":
                    stats["with_findings"] += 1
                    for k, v in found.items(): totals[k] = totals.get(k, 0) + v
                    for k, t in tiers.items():
                        agg = confidence.setdefault(k, {"high": 0, "medium": 0, "low": 0})
                        for level, n in t.items(): agg[level] += n
                    for k, vs in values.items():
                        distinct.setdefault(k, set()).update(value_fingerprint(value_key, k, v) for v in vs)
                else:
                    bucket = other_totals.setdefault(env, {})
                    for k, v in found.items(): bucket[k] = bucket.get(k, 0) + v
                del values
                tell("duplicate" if duplicate else "findings", found, confidence=tiers, environment=env)
                if len(findings) >= max_findings:
                    partial = True
                    continue
                shown = ("folder-%d/" % (root_label + 1)) + rel if path_mode == "relative" else \
                    hmac.new(salt, str(path).encode(), hashlib.sha256).hexdigest()[:24]
                findings.append({
                    "file": shown, "kind": kind, "size": st.st_size,
                    "modified": datetime.datetime.fromtimestamp(st.st_mtime, datetime.timezone.utc).isoformat(),
                    "fingerprint": digest, "categories": found, "confidence": tiers,
                    "protection": protected or "none", "environment": env, "duplicate": duplicate,
                })
            else:
                continue
            break
    findings.sort(key=lambda f: -sum(f["categories"].values()))
    if live: live.add({"type": "done", "partial": partial}, stats, totals)
    return {"roots": len(roots), "partial": partial, "ocr": bool(tools.get("tesseract")),
            "stats": stats, "totals": totals, "confidence": confidence, "ruleset": RULESET_VERSION, "findings": findings,
            "other_totals": other_totals,
            # Distinct identifiers in production files on this laptop (counted with keyed fingerprints, which stay here).
            "distinct": {k: len(v) for k, v in distinct.items()}}

def main():
    p = argparse.ArgumentParser(description="Scan approved folders for personal data and secrets")
    p.add_argument("config", help="enrollment JSON with device, key, optional url and content_scan settings")
    p.add_argument("output", help="where to write the signed bundle")
    p.add_argument("--print", action="store_true", help="also print the unsigned report (for IT testing)")
    p.add_argument("--live", metavar="URL", help="also stream progress to a demonstration dashboard, e.g. http://localhost:3100/api/demo/laptop")
    p.add_argument("--pace", type=float, default=0.0, metavar="SECONDS", help="with --live, wait this long after each file so a small folder is easy to watch")
    args = p.parse_args()
    try: os.nice(10)
    except Exception: pass
    cfg = json.loads(pathlib.Path(args.config).read_text())
    key = bytes.fromhex(cfg["key"])
    live = Live(args.live, cfg["device"], args.pace) if args.live else None
    result = scan(cfg, salt=key, live=live)
    if live: live.flush()
    report = dict(source=cfg["device"], owner=cfg.get("owner"), mode="Imported", status="Observed", collector=COLLECTOR,
                  observed=datetime.datetime.now(datetime.timezone.utc).isoformat(), facts=[result])
    payload = json.dumps(report).encode()
    if args.print: print(json.dumps(report, indent=2))
    bundle = json.dumps(dict(device=cfg["device"], payload=base64.b64encode(payload).decode(),
                             mac=hmac.new(key, payload, hashlib.sha256).hexdigest())).encode()
    out = pathlib.Path(args.output)
    out.write_bytes(bundle)
    try: os.chmod(out, 0o600)
    except Exception: pass
    if cfg.get("url"):
        if not cfg["url"].startswith("https://"): raise ValueError("HTTPS required")
        urllib.request.urlopen(urllib.request.Request(cfg["url"], bundle, {"Content-Type": "application/json"}), timeout=30).read()

if __name__ == "__main__":
    main()
