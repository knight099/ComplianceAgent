#!/usr/bin/env python3
"""Prints the text of one file, using the same readers as the endpoint scan (any file type).

    python3 collectors/extract_text.py FILE [NAME]

NAME is the original file name when FILE is a temporary copy. Used by the presentation to read an
uploaded policy document; nothing is sent anywhere.
"""
import os, pathlib, shutil, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import content_scan as c

def main():
    path = pathlib.Path(sys.argv[1])
    name = sys.argv[2] if len(sys.argv) > 2 else path.name
    limit = 5 * 1024 * 1024
    raw = path.read_bytes()[:20 * 1024 * 1024]
    tools = {"pdftotext": shutil.which("pdftotext"), "tesseract": shutil.which("tesseract")}
    text = None
    if name.lower().endswith(".pdf") and tools["pdftotext"]:
        out = subprocess.run([tools["pdftotext"], "-q", "-layout", str(path), "-"], capture_output=True, timeout=60)
        text = out.stdout.decode("utf-8", "replace") or None
    if text is None:
        text, reason = c.extract(name, raw, 0, tools, limit, [limit * 4])
        if text is None:
            print(reason or "unreadable", file=sys.stderr)
            sys.exit(2)
    sys.stdout.write(text)

if __name__ == "__main__":
    main()
