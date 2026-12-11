/**
 * Builds eval/fixtures/annual-report-2025.pdf: a long PDF with real tables (text placed in
 * columns, as an exported report has), for `pnpm run eval`. The PDF is committed so it can
 * be opened and read; run this again only after changing the content below.
 *
 *   pnpm --filter @docsays/api run eval:fixtures
 *
 * Every figure appears once. Facts the questions ask about only from a table are not
 * repeated in the prose.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildPdf, type PdfText } from '../test/fixtures/pdf.js';

type Block =
  | { h: string }
  | { p: string }
  | { table: { caption: string; columns: number[]; rows: string[][] } }
  | { pageBreak: true };

const REPORT: Block[] = [
  { h: 'Harbour & Finch Logistics plc' },
  { p: 'Annual Report and Accounts 2025. For the year ended 31 December 2025.' },
  { p: 'Harbour & Finch moves freight by road and runs contract warehouses for retailers, manufacturers and food producers in the United Kingdom, Ireland and northern Europe. This report sets out how the business performed in 2025, how it is governed and how it manages its risks.' },
  { h: 'Contents' },
  { p: 'Chair\'s statement. Chief executive\'s review. Our network. Financial review. Our people. Fleet and operations. Sustainability. Principal risks. Governance. Five-year summary.' },
  { pageBreak: true },

  { h: 'Chair\'s statement' },
  { p: '2025 was a year of change at the top of the company and of steady progress underneath it. Mara Ellison became chief executive on 3 March 2025, succeeding Tom Reddy, who retired after eleven years in the role. On behalf of the board I thank Tom for building the network we have today, and I welcome Mara, who joined us from a career in European rail freight.' },
  { p: 'Trading was resilient despite weak consumer demand in the first half. Revenue grew 6.1% to £602.7m and operating profit rose to £43.6m. The board proposes a final dividend of 14.2p per share, to be paid in May 2026 to shareholders on the register in April.' },
  { p: 'The board met eleven times during the year. We spent most of our time on safety, on the succession of the chief executive and on the plan to bring our emissions down while the fleet keeps growing. I am grateful to every colleague for their work in a demanding year.' },
  { p: 'Helen Achebe, Chair' },
  { pageBreak: true },

  { h: 'Chief executive\'s review' },
  { p: 'We now serve more than 3,400 business customers, from national retailers to small food producers who send a single pallet a week. What they ask of us has not changed: collect on time, deliver on time, and tell them early when something goes wrong.' },
  { p: 'Our first months focused on reliability. The second half of the year was our best for on-time delivery since records began, helped by new route planning software and by keeping more spare tractors at the busiest depots. The quarterly figures are set out in the fleet and operations section.' },
  { p: 'We closed the Dunmore cross-dock in September 2025 after flood damage in July made the building unsafe to repair. Its work moved to Leeds and Daventry, and every colleague at Dunmore was offered a role at another site.' },
  { p: 'Our priorities for 2026 are to finish the warehouse management system roll-out, to recruit and train more drivers through our own academy, and to decide, on the evidence of the Leeds trial, how quickly to bring electric vans into the delivery fleet.' },
  { pageBreak: true },

  { h: 'Our network' },
  { p: 'We run five warehouse and cross-dock sites and twenty-two depots. The warehouse sites are listed below with their floor area and the year each opened. Floor area is the usable area inside the building, excluding offices and yards.' },
  {
    table: {
      caption: 'Table 1: Warehouse sites',
      columns: [72, 210, 340, 430],
      rows: [
        ['Site', 'Floor area (m2)', 'Opened', 'Status'],
        ['Felixstowe', '42,000', '2009', 'Open'],
        ['Daventry', '61,500', '2014', 'Open'],
        ['Leeds', '28,750', '2018', 'Open'],
        ['Dunmore', '12,300', '2006', 'Closed Sept 2025'],
        ['Rotterdam', '35,200', '2021', 'Open'],
      ],
    },
  },
  { p: 'The Rotterdam site serves customers shipping between the United Kingdom and the Benelux and Nordic countries. Volumes through Rotterdam grew strongly in 2025, mainly from two new food-service contracts.' },
  { pageBreak: true },

  { h: 'Financial review' },
  { p: 'Revenue grew in every region. Pricing kept pace with wage and fuel costs, and new contracts in Ireland and northern Europe added volume. Revenue by region for the last two years is shown below, in millions of pounds.' },
  {
    table: {
      caption: 'Table 2: Revenue by region (GBP m)',
      columns: [72, 250, 340, 430],
      rows: [
        ['Region', '2024', '2025', 'Change'],
        ['UK North', '212.4', '225.9', '6.4%'],
        ['UK South', '198.7', '204.1', '2.7%'],
        ['Ireland', '61.2', '66.8', '9.2%'],
        ['Benelux', '54.0', '57.3', '6.1%'],
        ['Nordics', '41.9', '48.6', '16.0%'],
        ['Total', '568.2', '602.7', '6.1%'],
      ],
    },
  },
  { p: 'Operating costs rose 5.6%, mostly from driver pay and the cost of agency staff during the summer. Fuel costs fell slightly as diesel prices eased and more of the fleet ran on renewable diesel. Net debt at the year end was £118.4m, a little under one times earnings before interest, tax, depreciation and amortisation.' },
  { p: 'Capital expenditure was £52.1m, of which £31.0m went on new tractors and trailers and the remainder on warehouse equipment and software.' },
  { pageBreak: true },

  { h: 'Our people' },
  { p: 'At the end of 2025 we employed 4,314 people. Driver numbers grew for the third year running, as more trainees completed our driver academy. Staff turnover fell to 14% from 17% in 2024.' },
  {
    table: {
      caption: 'Table 3: Headcount by department at 31 December',
      columns: [72, 280, 380],
      rows: [
        ['Department', '2024', '2025'],
        ['Drivers', '1,840', '1,905'],
        ['Warehouse', '1,210', '1,262'],
        ['Customer Operations', '588', '612'],
        ['Fleet maintenance', '214', '226'],
        ['Central functions', '301', '309'],
      ],
    },
  },
  { p: 'Our driver academy trained 168 new drivers in 2025. Each trainee is paid while training and is matched with a mentor for their first six months on the road. We also ran our first warehouse apprenticeship, with twenty-four apprentices across three sites.' },
  { pageBreak: true },

  { h: 'Fleet and operations' },
  { p: 'Our fleet is owned rather than leased, which lets us choose when to replace vehicles and how to specify them. The table below shows the fleet at the end of the year and the average age of each type of vehicle.' },
  {
    table: {
      caption: 'Table 4: Fleet at 31 December 2025',
      columns: [72, 250, 330, 450],
      rows: [
        ['Vehicle type', 'Units', 'Average age (years)', 'Fuel'],
        ['HGV tractors', '486', '5.1', 'Diesel or HVO'],
        ['Rigid trucks', '312', '6.4', 'Diesel'],
        ['Refrigerated trailers', '138', '7.2', 'None'],
        ['Curtain-side trailers', '905', '8.0', 'None'],
        ['Vans', '264', '3.3', 'Diesel'],
        ['Electric vans', '40', '0.6', 'Electric'],
      ],
    },
  },
  { p: 'On-time delivery is measured against the time slot agreed with the customer. The quarterly results for the last two years are shown below as the share of deliveries made within the slot.' },
  {
    table: {
      caption: 'Table 5: On-time delivery by quarter (%)',
      columns: [72, 250, 340],
      rows: [
        ['Quarter', '2024', '2025'],
        ['Q1', '94.8', '95.1'],
        ['Q2', '95.6', '95.9'],
        ['Q3', '93.9', '96.4'],
        ['Q4', '92.7', '94.2'],
      ],
    },
  },
  { pageBreak: true },

  { h: 'Sustainability' },
  { p: 'Road freight is hard to decarbonise, and we do not pretend otherwise. Our commitment is to reach net zero for scope 1 and 2 emissions by 2032, and to report scope 3 emissions in more categories each year. Most of our scope 1 emissions come from diesel burned by the tractor fleet.' },
  { p: 'In 2025 we began a pilot of 40 electric vans in Leeds, used for city-centre deliveries of up to 120 miles a day. Early results show lower running costs and good reliability; range in cold weather is the main limitation. We will decide on a wider roll-out after the pilot\'s first full winter.' },
  { p: 'We also switched a third of the tractor fleet to hydrotreated vegetable oil (HVO), which cuts life-cycle emissions sharply but costs more per litre than diesel.' },
  {
    table: {
      caption: 'Table 6: Greenhouse gas emissions (tonnes CO2e)',
      columns: [72, 300, 400],
      rows: [
        ['Scope', '2024', '2025'],
        ['Scope 1', '148,200', '141,050'],
        ['Scope 2', '4,480', '3,910'],
        ['Scope 3 (reported categories)', '61,900', '63,400'],
      ],
    },
  },
  { pageBreak: true },

  { h: 'Principal risks' },
  { p: 'The principal risk remains a shortage of qualified HGV drivers. If we cannot recruit and keep enough drivers, we cannot run the network, however good our planning. Our response is the driver academy, better pay for night and weekend work, and newer, more comfortable cabs.' },
  { p: 'Other principal risks are: a serious road accident involving one of our vehicles; a cyber attack that stops our planning or warehouse systems; the loss of a major customer; flooding or other damage to a key site, as happened at Dunmore; and rising fuel and energy costs.' },
  { p: 'For each risk the board sets how much risk it is willing to accept, and the executive team reports on it every quarter. Safety risks are reviewed at every board meeting.' },
  { pageBreak: true },

  { h: 'Governance' },
  { p: 'The board has eight directors: the chair, the chief executive, the chief financial officer and five independent non-executive directors. The board has three committees: audit, remuneration and nominations. Each committee publishes its own report, which is available separately on request.' },
  { p: 'Directors are elected by shareholders every year. The board reviewed its own effectiveness in 2025 with the help of an external facilitator and agreed to spend more time on technology and on the company\'s culture.' },
  { pageBreak: true },

  { h: 'Five-year summary' },
  { p: 'The table below summarises the last five years. Figures before 2021 are not shown because the group was reorganised that year and earlier figures are not comparable.' },
  {
    table: {
      caption: 'Table 7: Five-year summary',
      columns: [72, 180, 320, 440],
      rows: [
        ['Year', 'Revenue (GBP m)', 'Operating profit (GBP m)', 'Employees'],
        ['2021', '489.3', '31.2', '3,890'],
        ['2022', '521.7', '35.8', '4,020'],
        ['2023', '547.0', '37.1', '4,110'],
        ['2024', '568.2', '39.9', '4,153'],
        ['2025', '602.7', '43.6', '4,314'],
      ],
    },
  },
];

const TOP = 740;
const BOTTOM = 80;
const WRAP = 92;

function wrap(text: string, width = WRAP): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function layout(blocks: Block[]): PdfText[][] {
  const pages: PdfText[][] = [[]];
  let y = TOP;
  const page = () => pages[pages.length - 1]!;
  const newPage = () => {
    pages.push([]);
    y = TOP;
  };
  for (const block of blocks) {
    if ('pageBreak' in block) {
      newPage();
    } else if ('h' in block) {
      if (y - 30 < BOTTOM) newPage();
      page().push({ x: 72, y, text: block.h, size: 16 });
      y -= 28;
    } else if ('p' in block) {
      const lines = wrap(block.p);
      if (y - lines.length * 14 < BOTTOM) newPage();
      for (const text of lines) {
        page().push({ x: 72, y, text, size: 10.5 });
        y -= 14;
      }
      y -= 10;
    } else {
      const { caption, columns, rows } = block.table;
      if (y - 20 - rows.length * 16 < BOTTOM) newPage();
      page().push({ x: 72, y, text: caption, size: 11 });
      y -= 22;
      for (const row of rows) {
        row.forEach((cell, c) => page().push({ x: columns[c]!, y, text: cell, size: 10.5 }));
        y -= 16;
      }
      y -= 14;
    }
  }
  // Running footer with page numbers, as a printed report has.
  return pages
    .filter((texts) => texts.length > 0)
    .map((texts, i) => [...texts, { x: 72, y: 40, text: `Harbour & Finch Logistics plc  Annual Report 2025  Page ${i + 1}`, size: 8 }]);
}

const out = fileURLToPath(new URL('../../eval/fixtures/annual-report-2025.pdf', import.meta.url));
const pages = layout(REPORT);
writeFileSync(out, buildPdf(pages.map((texts) => ({ texts }))));
console.log(`wrote ${out} (${pages.length} pages)`);
