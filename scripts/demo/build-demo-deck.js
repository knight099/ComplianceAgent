// Builds docs/expo/complyos-demo-5min.pptx: the five-minute demo deck, talk track in the speaker notes.
// npm install pptxgenjs react react-dom react-icons sharp; APPLY_THEME=<path to apply_theme.js> node scripts/demo/build-demo-deck.js OUT.pptx
const pptxgen = require("pptxgenjs");
const React = require("react");
const ReactDOMServer = require("react-dom/server");
const sharp = require("sharp");
const fi = require("react-icons/fi");
const { applyTheme } = require(process.env.APPLY_THEME || "./apply_theme.js");

const OUT = process.argv[2];
const THEME = {
  name: "ComplyOS Dark",
  headFontFace: "Arial",
  bodyFontFace: "Arial",
  colors: {
    dk1: "161616", lt1: "FAFAFA", dk2: "1F1F1F", lt2: "B4B4B4",
    accent1: "32BA76", accent2: "FF656B", accent3: "F39B41", accent4: "94A3B8", accent5: "2A2A2A", accent6: "3A3A3A",
    hlink: "32BA76", folHlink: "94A3B8",
  },
};
const HEX = { bg: "161616", card: "1F1F1F", raised: "2A2A2A", line: "3A3A3A", text: "FAFAFA", muted: "B4B4B4", green: "32BA76", red: "FF656B", orange: "F39B41" };

async function icon(Comp, color, size = 256) {
  const svg = ReactDOMServer.renderToStaticMarkup(React.createElement(Comp, { color: "#" + color, size: String(size) }));
  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  return "image/png;base64," + buf.toString("base64");
}

(async () => {
  const pres = new pptxgen();
  pres.layout = "LAYOUT_16x9"; // 10 x 5.625
  pres.title = "ComplyOS: live laptop audit";
  pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
  const C = pres.SchemeColor;

  pres.defineSlideMaster({
    title: "Title",
    background: { color: C.text1 },
    objects: [
      { placeholder: { options: { name: "kicker", type: "body", x: 0.6, y: 1.1, w: 6.2, h: 0.4, fontSize: 14, bold: true, color: C.accent1, charSpacing: 2, margin: 0 }, text: "" } },
      { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 1.55, w: 6.5, h: 2.0, fontSize: 36, bold: true, color: C.background1, valign: "top", align: "left", margin: 0 }, text: "" } },
      { placeholder: { options: { name: "body", type: "body", x: 0.6, y: 3.75, w: 6.4, h: 0.9, fontSize: 16, color: C.background2, valign: "top", margin: 0 }, text: "" } },
    ],
  });
  pres.defineSlideMaster({
    title: "Content",
    background: { color: C.text1 },
    objects: [
      { placeholder: { options: { name: "title", type: "title", x: 0.5, y: 0.35, w: 9, h: 0.75, fontSize: 30, bold: true, color: C.background1, valign: "middle", align: "left", margin: 0 }, text: "" } },
      { text: { text: "ComplyOS", options: { x: 0.5, y: 5.2, w: 2, h: 0.3, fontSize: 10, color: C.background2, margin: 0 } } },
    ],
    slideNumber: { x: 9.0, y: 5.2, w: 0.5, h: 0.3, fontSize: 10, color: C.background2, align: "right" },
  });

  const card = (slide, x, y, w, h, name, fill = C.text2) =>
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.12, fill: { color: fill }, line: { color: C.accent6, width: 0.75 }, objectName: name });
  const iconDot = async (slide, Comp, x, y, d, color, name) => {
    slide.addShape(pres.shapes.OVAL, { x, y, w: d, h: d, fill: { color: C.accent5 }, line: { type: "none" }, objectName: name + " circle" });
    slide.addImage({ data: await icon(Comp, color), x: x + d * 0.25, y: y + d * 0.25, w: d * 0.5, h: d * 0.5, objectName: name + " icon", altText: name });
  };

  // 1 · Title
  pres.addSection({ title: "Opening" });
  let s = pres.addSlide({ masterName: "Title", sectionTitle: "Opening" });
  s.addText("COMPLYOS · LIVE DEMO", { placeholder: "kicker" });
  s.addText("Can you prove you follow your own data rules?", { placeholder: "title" });
  s.addText("Your policy in. A real laptop scanned. Every finding quoted back to the rule it breaks.", { placeholder: "body" });
  s.addShape(pres.shapes.OVAL, { x: 7.35, y: 1.45, w: 2.2, h: 2.2, fill: { color: C.accent1, transparency: 82 }, line: { color: C.accent1, width: 1.5 }, objectName: "Shield halo" });
  s.addImage({ data: await icon(fi.FiShield, HEX.green, 512), x: 7.85, y: 1.95, w: 1.2, h: 1.2, objectName: "Shield", altText: "Shield" });
  s.addNotes(
    "0:00 to 0:30. Most companies can't show that they follow their own data rules. They find out once a year, from spreadsheets. " +
    "In the next five minutes we'll take a real policy document, scan a real laptop, and show every place the two disagree."
  );

  // 2 · Problem
  pres.addSection({ title: "Problem" });
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Problem" });
  s.addText("Personal data leaks onto laptops", { placeholder: "title" });
  const problems = [
    [fi.FiDownload, "Exports pile up", "Payroll sheets, customer lists and KYC scans get downloaded and forgotten."],
    [fi.FiUserX, "Access ends, files don't", "People keep files from systems they were never allowed, or no longer allowed, to open."],
    [fi.FiCalendar, "Audits run once a year", "Evidence comes from spreadsheets and self-declarations, not from the laptops."],
  ];
  for (let i = 0; i < 3; i++) {
    const x = 0.5 + i * 3.05;
    card(s, x, 1.45, 2.85, 3.35, "Problem card " + (i + 1));
    await iconDot(s, problems[i][0], x + 0.3, 1.75, 0.75, HEX.red, problems[i][1]);
    s.addText(problems[i][1], { x: x + 0.3, y: 2.7, w: 2.3, h: 0.65, fontSize: 18, bold: true, color: C.background1, margin: 0, valign: "top", isTextBox: true, objectName: "Problem title " + (i + 1) });
    s.addText(problems[i][2], { x: x + 0.3, y: 3.45, w: 2.3, h: 1.2, fontSize: 14, color: C.background2, margin: 0, valign: "top", isTextBox: true, objectName: "Problem text " + (i + 1) });
  }
  s.addNotes(
    "0:30 to 1:00. Data doesn't stay in the systems that protect it. People export it, download it, attach it to emails. " +
    "When someone moves team or leaves, their access is removed, but the files on their laptop stay. And the yearly audit never looks there."
  );

  // 3 · How it works
  pres.addSection({ title: "How it works" });
  s = pres.addSlide({ masterName: "Content", sectionTitle: "How it works" });
  s.addText("From policy to proof in four steps", { placeholder: "title" });
  const steps = [
    [fi.FiFileText, "Read the policy", "Rules extracted, each quoted with its line"],
    [fi.FiMonitor, "Scan the laptop", "Every file type, read-only, on the device"],
    [fi.FiSearch, "Audit each file", "Against the policy and the person's access"],
    [fi.FiCheckCircle, "Fix and prove", "Two-person approval, re-check, signed report"],
  ];
  for (let i = 0; i < 4; i++) {
    const x = 0.5 + i * 2.3;
    await iconDot(s, steps[i][0], x + 0.55, 1.6, 1.0, HEX.green, steps[i][1]);
    s.addText(String(i + 1), { x: x + 0.45, y: 1.5, w: 0.36, h: 0.36, shape: pres.shapes.OVAL, fill: { color: C.accent1 }, color: C.text1, fontSize: 12, bold: true, align: "center", valign: "middle", margin: 0, isTextBox: true, objectName: "Step number " + (i + 1) });
    if (i < 3) s.addImage({ data: await icon(fi.FiArrowRight, HEX.muted), x: x + 1.85, y: 1.92, w: 0.36, h: 0.36, objectName: "Arrow " + (i + 1), altText: "then" });
    s.addText(steps[i][1], { x, y: 2.85, w: 2.1, h: 0.45, fontSize: 18, bold: true, color: C.background1, align: "center", margin: 0, isTextBox: true, objectName: "Step title " + (i + 1) });
    s.addText(steps[i][2], { x: x + 0.05, y: 3.3, w: 2.0, h: 0.9, fontSize: 14, color: C.background2, align: "center", margin: 0, valign: "top", isTextBox: true, objectName: "Step text " + (i + 1) });
  }
  s.addText("The AI never acts alone: a person approves every change.", { x: 0.5, y: 4.5, w: 9, h: 0.4, fontSize: 14, italic: true, color: C.accent1, align: "center", margin: 0, isTextBox: true, objectName: "Tagline" });
  s.addNotes(
    "1:00 to 1:30. Four steps. ComplyOS reads the policy and turns it into rules, each one quoting the sentence it came from. " +
    "An agent on the laptop reads every file. Each file is judged against the policy and against what that person is allowed to access. " +
    "Then problems are fixed with two-person approval and checked again before anything is closed. Now let me show you."
  );

  // 4 · Live demo
  pres.addSection({ title: "Live demo" });
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Live demo" });
  s.addText("Live: Sam's laptop, a Sales Manager", { placeholder: "title" });
  const demo = [
    ["Upload the data-handling policy", "A Word document becomes 10 quoted rules"],
    ["Approve the plan for Sam", "Sam: CRM yes; HR, payroll, finance no"],
    ["Scan the demo folder", "35 files of every type, read live"],
    ["Quarantine, then re-check", "Two approvals, then a second scan proves it"],
  ];
  for (let i = 0; i < 4; i++) {
    const y = 1.35 + i * 0.92;
    s.addText(String(i + 1), { x: 0.5, y: y + 0.05, w: 0.45, h: 0.45, shape: pres.shapes.OVAL, fill: { color: C.accent1 }, color: C.text1, fontSize: 14, bold: true, align: "center", valign: "middle", margin: 0, isTextBox: true, objectName: "Demo step " + (i + 1) });
    s.addText(demo[i][0], { x: 1.15, y, w: 3.9, h: 0.38, fontSize: 16, bold: true, color: C.background1, margin: 0, valign: "top", isTextBox: true, objectName: "Demo step title " + (i + 1) });
    s.addText(demo[i][1], { x: 1.15, y: y + 0.38, w: 3.9, h: 0.38, fontSize: 14, color: C.background2, margin: 0, valign: "top", isTextBox: true, objectName: "Demo step text " + (i + 1) });
  }
  const stats = [["27", "files with personal data or secrets", C.accent2], ["26", "break the policy", C.accent2], ["21", "from systems Sam cannot access", C.accent2], ["0", "file contents leave the laptop", C.accent1]];
  for (let i = 0; i < 4; i++) {
    const x = 5.35 + (i % 2) * 2.1, y = 1.35 + Math.floor(i / 2) * 1.85;
    card(s, x, y, 1.95, 1.7, "Stat card " + (i + 1));
    s.addText(stats[i][0], { x: x + 0.2, y: y + 0.15, w: 1.6, h: 0.8, fontSize: 44, bold: true, color: stats[i][2], margin: 0, valign: "middle", isTextBox: true, objectName: "Stat value " + (i + 1) });
    s.addText(stats[i][1], { x: x + 0.2, y: y + 0.95, w: 1.6, h: 0.6, fontSize: 12, color: C.background2, margin: 0, valign: "top", isTextBox: true, objectName: "Stat label " + (i + 1) });
  }
  s.addNotes(
    "1:30 to 3:45. Switch to the browser at /audits and click Start the audit. " +
    "Step 1: Upload the policy, demo_policy / Northstar Data Handling Policy.docx. Say: an ordinary Word document; 10 rules, each quoting its sentence. " +
    "Step 2: keep Sam Mehta, Sales Manager, and click Approve the plan. Say: Sam can open the CRM and the support desk, nothing in HR, payroll or finance; a person approves the plan before anything is looked at. " +
    "Step 3: click Scan this folder. Say: it reads Word, Excel, PDFs, old .doc and .xls, emails, zips, code and images; only names, types and counts leave the laptop. Point at the counters: 35 files, 27 with personal data or secrets, 26 break the policy, 21 from systems Sam cannot open. Click See the findings. " +
    "Step 4: point at the employee master backup: no access to the HR share, Aadhaar and PAN only for HR and Payroll, a backup copy, each with the policy line. Click Fix them. " +
    "Step 5: on the first file, Request quarantine as Alex, Approve as Priya, Quarantine the file. Say: two people, every time; the file is gone from the folder. Then Request quarantine for all critical, Approve all, Carry out, and Re-check the folder. Say: we don't trust the change, we check it. " +
    "Step 6: scroll the report: checks, failing files, who asked, who approved, the fingerprint. Switch back to the slides."
  );

  // 5 · Privacy
  pres.addSection({ title: "Trust" });
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Trust" });
  s.addText("Only counts leave the laptop", { placeholder: "title" });
  const cols = [
    [fi.FiLock, "Stays on the laptop", HEX.green, ["File contents", "The actual Aadhaar, PAN and card numbers", "Passwords, keys and tokens", "Archives and attachments, read in memory"]],
    [fi.FiUploadCloud, "Sent to ComplyOS", HEX.orange, ["File name and type", "Kinds of data found, with counts", "Policy and access verdict per file", "Signed, so tampering is detected"]],
  ];
  for (let i = 0; i < 2; i++) {
    const x = 0.5 + i * 4.6;
    card(s, x, 1.4, 4.4, 3.5, cols[i][1] + " card");
    await iconDot(s, cols[i][0], x + 0.3, 1.65, 0.7, cols[i][2], cols[i][1]);
    s.addText(cols[i][1], { x: x + 1.2, y: 1.75, w: 3.0, h: 0.5, fontSize: 20, bold: true, color: C.background1, margin: 0, valign: "middle", isTextBox: true, objectName: cols[i][1] + " heading" });
    s.addText(cols[i][3].map((t, j) => ({ text: t, options: { bullet: true, breakLine: j < cols[i][3].length - 1 } })),
      { x: x + 0.3, y: 2.6, w: 3.85, h: 2.1, fontSize: 15, color: C.background2, paraSpaceAfter: 8, valign: "top", margin: 0, isTextBox: true, objectName: cols[i][1] + " list" });
  }
  s.addNotes(
    "3:30 to 4:00. The first question is always: do you upload our files? No. The contents and the actual numbers never leave the laptop. " +
    "ComplyOS gets the file name, the kind of data and how many. The report is signed, so if anyone changes it, it shows."
  );

  // 6 · Accuracy and coverage
  s = pres.addSlide({ masterName: "Content", sectionTitle: "Trust" });
  s.addText("Reads every file, proves every finding", { placeholder: "title" });
  const types = ["Word, Excel, PowerPoint", "Old .doc and .xls", "PDF", "Email and attachments", "ZIP, TAR, GZ", "CSV, JSON, logs", "Code and .env", "Images (with OCR)"];
  types.forEach((t, i) => {
    const x = 0.5 + (i % 2) * 2.3, y = 1.4 + Math.floor(i / 2) * 0.62;
    s.addText(t, { x, y, w: 2.15, h: 0.48, shape: pres.shapes.ROUNDED_RECTANGLE, rectRadius: 0.24, fill: { color: C.accent5 }, line: { color: C.accent6, width: 0.75 }, fontSize: 12, color: C.background1, align: "center", valign: "middle", margin: 0, isTextBox: true, objectName: "File type " + (i + 1) });
  });
  s.addText("Files it cannot read are \"not inspected\", never \"clean\".", { x: 0.5, y: 3.95, w: 4.45, h: 0.6, fontSize: 14, italic: true, color: C.accent3, margin: 0, valign: "top", isTextBox: true, objectName: "Not inspected note" });
  card(s, 5.35, 1.4, 4.15, 3.5, "Proof card");
  await iconDot(s, fi.FiAward, 5.65, 1.65, 0.7, HEX.green, "Checksums");
  s.addText("Checksums, not guesses", { x: 6.55, y: 1.75, w: 2.8, h: 0.5, fontSize: 18, bold: true, color: C.background1, margin: 0, valign: "middle", isTextBox: true, objectName: "Proof heading" });
  s.addText([
    { text: "Aadhaar, card, GSTIN and IBAN numbers pass their check digits", options: { bullet: true, breakLine: true } },
    { text: "Nearby words like a \"PAN\" column raise confidence", options: { bullet: true, breakLine: true } },
    { text: "Mapped to SOC 2, ISO 27001, PCI DSS and DPDP", options: { bullet: true } },
  ], { x: 5.65, y: 2.6, w: 3.6, h: 2.1, fontSize: 14, color: C.background2, paraSpaceAfter: 8, valign: "top", margin: 0, isTextBox: true, objectName: "Proof list" });
  s.addNotes(
    "4:00 to 4:30. It reads what people actually keep: Office files, old formats, PDFs, emails, archives, code. " +
    "A number is only reported when it passes its checksum, the same check digits banks and the tax system use. " +
    "And if a file can't be read, the report says so. It never calls it clean."
  );

  // 7 · Close
  pres.addSection({ title: "Close" });
  s = pres.addSlide({ masterName: "Title", sectionTitle: "Close" });
  s.addText("NEXT STEP", { placeholder: "kicker" });
  s.addText("Run it on your policy and one team's laptops", { placeholder: "title" });
  s.addText("Share your data-handling policy and pick one team. The pilot ends with findings, fixes and a signed report.", { placeholder: "body" });
  const nexts = [["1", "Your policy"], ["2", "One team"], ["3", "Signed report"]];
  nexts.forEach(([n, t], i) => {
    const y = 1.35 + i * 1.05;
    s.addText(n, { x: 7.4, y, w: 0.6, h: 0.6, shape: pres.shapes.OVAL, fill: { color: C.accent1 }, color: C.text1, fontSize: 18, bold: true, align: "center", valign: "middle", margin: 0, isTextBox: true, objectName: "Next number " + n });
    s.addText(t, { x: 8.15, y, w: 1.5, h: 0.6, fontSize: 16, bold: true, color: C.background1, valign: "middle", margin: 0, isTextBox: true, objectName: "Next label " + n });
  });
  s.addNotes(
    "4:30 to 5:00. This is how you find out whether your policy is actually followed, on every laptop, all the time, not once a year. " +
    "The next step is simple: send us your data-handling policy, pick one team, and the pilot ends with findings, fixes and a signed report. Questions?"
  );

  await pres.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  console.log("wrote", OUT);
})();
