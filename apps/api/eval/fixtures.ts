/**
 * Evaluation documents, generated so the eval runs anywhere. Built to be hard in the ways real
 * documents are: a long table that spans pages, running headers/footers, similar numbers in
 * different contexts, and a second document that uses the same words for different things.
 */
import { PDFDocument, StandardFonts } from "pdf-lib";

const money = (n: number) => `USD ${n.toLocaleString("en-US")}`;
export const grade = (i: number) => {
  const min = 30000 + i * 2150;
  return { name: `G${i}`, min, max: Math.round((min * 1.4) / 50) * 50, bonus: 5 + Math.floor(i / 5) };
};
const TITLES = ["Associate", "Analyst", "Specialist", "Senior Specialist", "Lead", "Manager", "Senior Manager", "Director", "Senior Director"];

export async function handbookPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([595, 842]);
  let y = 770;
  let n = 1;
  const chrome = () => {
    page.drawText("Northwind Ltd - Employee Handbook 2026", { x: 50, y: 810, size: 8, font });
    page.drawText(`Confidential - page ${n}`, { x: 250, y: 30, size: 8, font });
  };
  chrome();
  const ensure = (h: number) => { if (y - h < 60) { page = doc.addPage([595, 842]); y = 770; n++; chrome(); } };
  const h1 = (t: string) => { ensure(40); y -= 8; page.drawText(t, { x: 50, y, size: 14, font: bold }); y -= 24; };
  const para = (t: string) => {
    // simple word wrap at ~95 chars
    const words = t.split(" "); let line = "";
    for (const w of words) {
      if ((line + " " + w).length > 95) { ensure(14); page.drawText(line, { x: 50, y, size: 10, font }); y -= 14; line = w; }
      else line = line ? `${line} ${w}` : w;
    }
    if (line) { ensure(14); page.drawText(line, { x: 50, y, size: 10, font }); y -= 14; }
    y -= 6;
  };
  const row = (cells: string[], xs: number[], f = font) => {
    ensure(15);
    cells.forEach((c, i) => page.drawText(c, { x: xs[i]!, y, size: 9, font: f }));
    y -= 15;
  };

  page.drawText("Employee Handbook", { x: 50, y, size: 22, font: bold }); y -= 40;

  h1("1. Notice periods");
  para("Permanent employees must give 60 days' notice of resignation. Employees still on probation must give 14 days' notice. Contractors must give 30 days' notice unless their contract states otherwise.");

  h1("2. Working hours and remote work");
  para("Core hours are 10:00 to 16:00. Employees may work remotely up to 3 days per week. Employees in grades G1 to G10 need their manager's approval for each remote day; employees in grade G11 and above do not.");

  h1("3. Leave entitlements");
  const lx = [50, 190, 300, 400];
  row(["Leave type", "Days per year", "Carry over", "Proof required"], lx, bold);
  row(["Annual leave", "25", "Up to 5 days", "None"], lx);
  row(["Sick leave", "12", "No", "Medical certificate after 3 days"], lx);
  row(["Bereavement", "5", "No", "None"], lx);
  row(["Parental leave", "26 weeks", "No", "Birth or adoption certificate"], lx);
  row(["Study leave", "8", "No", "Enrolment letter"], lx);
  para("Unused sick leave is not paid out when employment ends.");

  h1("4. Salary bands");
  para("Salaries are reviewed every April. Each grade has a minimum and maximum annual salary and a bonus target as a percentage of salary.");
  const sx = [50, 110, 250, 350, 450];
  row(["Grade", "Title", "Minimum", "Maximum", "Bonus target"], sx, bold);
  for (let i = 1; i <= 45; i++) {
    const g = grade(i);
    row([g.name, TITLES[Math.floor((i - 1) / 5)]!, money(g.min), money(g.max), `${g.bonus}%`], sx);
  }

  h1("5. Equipment");
  para("Laptops are replaced every 4 years. Monitors are replaced every 6 years. Phones are provided only to employees in grade G20 and above.");

  h1("6. Expenses");
  para("Expense claims must be submitted within 21 days. Claims above USD 500 need a director's approval. Meals are reimbursed up to USD 60 per day.");
  return Buffer.from(await doc.save());
}

export const SECURITY_MD = `# IT Security Policy

## Passwords
Passwords must be at least 14 characters long and must be changed if you suspect they are known to anyone else.

## Devices
All laptops must use full-disk encryption. Report a lost or stolen device to the IT service desk within 24 hours.

## Servers
Give 7 days' notice before decommissioning a server. Production servers are patched every 30 days.
`;

export interface EvalQuestion {
  q: string;
  /** Any of these, case- and space-insensitive, must appear in the answer. Empty = must be "not found". */
  expect: string[];
  /** A distinctive piece of the source line, to check retrieval. */
  evidence?: string;
}

const g37 = grade(37), g12 = grade(12), g23 = grade(23);
export const QUESTIONS: EvalQuestion[] = [
  { q: "What is the notice period for contractors?", expect: ["30 days"], evidence: "Contractors must give 30 days" },
  { q: "How much notice do I give if I'm still on probation?", expect: ["14 days"], evidence: "on probation must give 14" },
  { q: "What is the maximum salary for grade G37?", expect: [g37.max.toLocaleString("en-US")], evidence: `G37 |` },
  { q: "What is the bonus target for G12?", expect: [`${g12.bonus}%`, `${g12.bonus} %`, `${g12.bonus} percent`], evidence: `G12 |` },
  { q: `Which grade has a minimum salary of ${money(g23.min)}?`, expect: ["G23"], evidence: `G23 |` },
  { q: "How many days of sick leave do I get per year?", expect: ["12"], evidence: "Sick leave | 12" },
  { q: "When do I need a medical certificate for sick leave?", expect: ["3 days", "three days"], evidence: "certificate after 3 days" },
  { q: "How many days of annual leave can I carry over?", expect: ["5 days", "five days"], evidence: "Up to 5 days" },
  { q: "How many days a week can I work from home?", expect: ["3 days", "three days"], evidence: "up to 3 days per week" },
  { q: "I'm in grade G8. Do I need approval to work remotely?", expect: ["approval"], evidence: "G1 to G10 need their manager" },
  { q: "How often are monitors replaced?", expect: ["6 years", "six years"], evidence: "Monitors are replaced every 6" },
  { q: "Who gets a company phone?", expect: ["G20"], evidence: "grade G20 and above" },
  { q: "What is the daily meal allowance?", expect: ["60"], evidence: "up to USD 60 per day" },
  { q: "What is the minimum password length?", expect: ["14"], evidence: "at least 14 characters" },
  { q: "How quickly must I report a lost laptop?", expect: ["24 hours"], evidence: "within 24 hours" },
  { q: "How long is parental leave?", expect: ["26 weeks"], evidence: "Parental leave | 26 weeks" },
  { q: "Who is our dental insurance provider?", expect: [] },
  { q: "What is the capital of Australia?", expect: [] },
  { q: "How many days' notice before decommissioning a server?", expect: ["7 days", "seven days"], evidence: "7 days' notice before decommissioning" },
];

// ---------------------------------------------------------------- distractors
// Documents that use the same words for different things, so retrieval has to be precise.

export function salesPlanMd(): string {
  const rows = Array.from({ length: 30 }, (_, k) => {
    const i = k + 1;
    return `| S${i} | ${["Account Executive", "Senior AE", "Sales Manager"][k % 3]} | USD ${(50000 + i * 1800).toLocaleString("en-US")} | ${8 + (i % 7)}% | ${i % 4 === 0 ? "Quarterly" : "Annual"} |`;
  });
  return `# Sales Compensation Plan 2026

## Bonus targets by sales grade
Sales grades (S1-S30) are separate from the company grades in the Employee Handbook.

| Sales grade | Role | Base salary | Bonus target | Paid |
|---|---|---|---|---|
${rows.join("\n")}

## Notice
Sales staff on commission must give 45 days' notice so that open deals can be handed over.
`;
}

export const TRAVEL_MD = `# Travel Policy

## Meals while travelling
When travelling abroad, meals are reimbursed up to USD 85 per day. Domestic travel follows the standard meal allowance.

## Booking
Flights over 6 hours may be booked in premium economy. Hotels must be booked through the travel portal.

## Lost items
Report lost company property while travelling to the travel desk within 48 hours.
`;

export const CONTRACTOR_MD = `# Contractor Agreement (template)

## Termination
Either party may end this agreement with 15 business days' written notice, unless a statement of work says otherwise.

## Equipment
Contractors use their own laptops, which must meet the IT Security Policy.

## Invoices
Invoices are paid within 30 days of receipt.
`;

/** A long manual of procedures full of numbers, to make the corpus realistically large. */
export function operationsManualMd(): string {
  const areas = ["Warehouse", "Shipping", "Returns", "Facilities", "Fleet", "Procurement", "Customer support", "Quality control", "Data retention", "Incident response"];
  const verbs = ["inspected", "reviewed", "audited", "cleaned", "tested", "rotated", "archived", "calibrated"];
  let out = "# Operations Manual\n";
  let seed = 7;
  const rnd = (m: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return 1 + (seed % m); };
  for (const area of areas) {
    out += `\n## ${area}\n`;
    for (let k = 1; k <= 6; k++) {
      out += `\n### ${area} procedure ${k}\n`;
      out += `Equipment in the ${area.toLowerCase()} area must be ${verbs[rnd(verbs.length) - 1]} every ${rnd(12)} months. `;
      out += `Requests are answered within ${rnd(10)} working days, and anything above USD ${rnd(20) * 100} needs sign-off from the ${area.toLowerCase()} lead. `;
      out += `Staff must complete ${rnd(8)} hours of training each year before working unsupervised. Records are kept for ${rnd(9)} years.\n`;
    }
  }
  return out;
}
