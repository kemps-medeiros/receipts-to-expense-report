// Fills the HTML templates in data/templates/ with a ground-truth document.
// Everything that is not one of the 8 fields (addresses, line items, times...) is
// derived from a fixed seed and the document id, so the same input always gives
// the same HTML. A duplicate uses its original's id, so both render identically.
import { readFileSync } from "node:fs";

export type Fields = {
  date: string;
  merchant: string;
  category: string;
  subtotal: string;
  tax: string | null;
  total: string;
  payment_method: string | null;
  document_number: string;
};
export type Doc = {
  id: string;
  file: string;
  trip: string;
  type: "receipt" | "invoice";
  format: "png" | "pdf";
  template: string;
  fields: Fields;
  hard_case: { kind: string; duplicate_of?: string } | null;
  render?: { faded_total?: boolean; legal_name?: string; show_tax_line?: boolean };
};
export type Trip = { trip_code: string; destination: string; start_date: string; end_date: string };
export type GroundTruth = { traveler: string; trips: Trip[]; documents: Doc[] };

export const TEMPLATES_DIR = new URL("../../data/templates/", import.meta.url);
export const SEED = 20270310;

// Synthetic place data (G-03): invented streets and a fictional home city.
const HOME_CITY = "Larkfield";
const STATES: Record<string, string> = { Chicago: "IL", Denver: "CO", Seattle: "WA" };
const AREA_CODES: Record<string, string> = { Chicago: "312", Denver: "303", Seattle: "206" };
const STREETS = ["Alder Row", "Quillfield Ave", "Marrowgate St", "Tamsin Way", "Hollis Bend Rd", "Corrow Lane", "Pellam Ave", "Sorrel Court"];
const NAMES = ["Avery", "Rosa", "Theo", "Mina", "Caleb", "Iris", "Nolan", "Pia"];
const ACCENTS = ["#2f5d8a", "#7a3e2b", "#2e6b52", "#5b3f7a", "#8a5a14", "#1f6f78"];
const MENUS: Record<string, string[]> = {
  "receipt-restaurant": ["House salad", "Grilled salmon", "Chicken sandwich", "Pasta primavera", "Fish tacos", "Steak frites", "Soup of the day", "Sparkling water", "Iced tea", "Garlic fries", "Roasted vegetables", "Lemon tart"],
  "receipt-coffee": ["Latte 12oz", "Americano", "Cappuccino", "Blueberry muffin", "Butter croissant", "Cold brew", "Bagel, cream cheese", "Chai latte"],
};

// FNV-1a + mulberry32: tiny, deterministic, no dependency.
function rngFor(key: string) {
  let h = 2166136261 ^ SEED;
  for (const ch of key) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  let a = h >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T,>(xs: T[]) => xs[int(0, xs.length - 1)];
  const sample = <T,>(xs: T[], n: number) => {
    const pool = [...xs];
    return Array.from({ length: n }, () => pool.splice(int(0, pool.length - 1), 1)[0]);
  };
  return { next, int, pick, sample };
}
type Rng = ReturnType<typeof rngFor>;

const toCents = (v: string) => Math.round(Number(v) * 100);
const money = (c: number) => (c / 100).toFixed(2);
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const [dateUs, dateLong] = [
  (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`,
  (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`,
];

// Splits `cents` into n positive parts, all multiples of 5 cents, that add up exactly.
function split(rng: Rng, cents: number, n: number): number[] {
  const w = Array.from({ length: n }, () => 0.6 + rng.next());
  const sum = w.reduce((a, b) => a + b, 0);
  const parts = w.slice(0, -1).map((x) => Math.max(5, Math.floor((cents * x) / sum / 25) * 25));
  const last = cents - parts.reduce((a, b) => a + b, 0);
  if (last <= 0) throw new Error(`cannot split ${cents} into ${n} parts`);
  return [...parts, last];
}
const receiptRow = (label: string, c: number) => `<div class="row"><span>${esc(label)}</span><span>${money(c)}</span></div>`;
const cells = (xs: string[]) => `<tr>${xs.map((x, i) => `<td${i && i === xs.length - 1 ? ' class="num"' : ""}>${esc(x)}</td>`).join("")}</tr>`;
const numCells = (label: string, ...nums: string[]) => `<tr><td>${esc(label)}</td>${nums.map((n) => `<td class="num">${esc(n)}</td>`).join("")}</tr>`;

const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

// Template-specific variables, besides the common ones built in varsFor().
function extras(doc: Doc, trip: Trip, rng: Rng): Record<string, string> {
  const sub = toCents(doc.fields.subtotal);
  switch (doc.template) {
    case "receipt-restaurant":
    case "receipt-coffee": {
      const coffee = doc.template === "receipt-coffee";
      const n = coffee ? rng.int(1, 3) : rng.int(2, 4);
      const names = rng.sample(MENUS[doc.template], n);
      const items = split(rng, sub, n).map((c, i) => receiptRow(`1 ${names[i]}`, c)).join("\n");
      return {
        items,
        table: String(rng.int(2, 24)),
        guests: String(rng.int(1, 3)),
        register: String(rng.int(1, 4)),
        time: clock(coffee ? rng.int(7 * 60, 10 * 60 + 30) : rng.int(18 * 60, 21 * 60 + 30)),
      };
    }
    case "receipt-taxi": {
      const base = 350;
      const [distance, wait] = split(rng, sub - base, 2).sort((a, b) => b - a);
      const miles = (distance / 245).toFixed(1);
      const places = ["Airport, terminal B", "Downtown, 4th & Pellam", "Convention center", "Hotel district", "Riverside offices"];
      const [pickup, dropoff] = rng.sample(places, 2);
      return {
        items: [receiptRow("Base fare", base), receiptRow(`Distance ${miles} mi`, distance), receiptRow("Time / wait", wait)].join("\n"),
        time: clock(rng.int(6 * 60, 22 * 60)),
        cab: String(rng.int(100, 989)),
        driver_id: `D-${rng.int(10000, 99999)}`,
        pickup,
        dropoff,
      };
    }
    case "receipt-parking": {
      const entry = rng.int(6 * 60, 11 * 60);
      return {
        items: receiptRow("Parking fee", sub),
        entry_time: clock(entry),
        time: clock(entry + rng.int(3 * 60, 10 * 60)),
        space: `P${rng.int(1, 5)} / ${rng.int(100, 480)}`,
        lane: `Exit ${rng.int(1, 4)}`,
      };
    }
    case "invoice-hotel": {
      const nights = Math.max(1, days(trip.start_date, doc.fields.date));
      if (sub % nights) throw new Error(`${doc.id}: subtotal not divisible by ${nights} nights`);
      const rate = sub / nights;
      const items = Array.from({ length: nights }, (_, i) => numCells(`Room charge, night ${i + 1}`, "1", money(rate))).join("\n");
      return { items, nights: String(nights), rate: money(rate), room: String(rng.int(204, 1180)), room_type: rng.pick(["King", "Queen", "Double queen"]) };
    }
    case "invoice-airfare": {
      const outbound = doc.fields.date === trip.start_date;
      const [from, to] = outbound ? [HOME_CITY, trip.destination] : [trip.destination, HOME_CITY];
      const code = doc.fields.merchant.split(/\s+/).map((w) => w[0]).join("").toUpperCase().padEnd(2, "X").slice(0, 2);
      const flight = `${code} ${rng.int(120, 2890)}`;
      const dep = rng.int(6 * 60, 19 * 60);
      return {
        items: cells([from, to, flight, money(sub)]),
        flight,
        seat: `${rng.int(8, 34)}${rng.pick(["A", "C", "D", "F"])}`,
        depart_time: clock(dep),
        arrive_time: clock(dep + rng.int(110, 260)),
      };
    }
    case "invoice-car-rental": {
      const d = [3, 2, 1].find((x) => sub % (x * 100) === 0) ?? 1;
      const rate = sub / d;
      return {
        items: numCells("Time & mileage", String(d), money(rate), money(sub)),
        days: String(d),
        time: clock(rng.int(8 * 60, 18 * 60)),
        vehicle: rng.pick(["Midsize sedan", "Compact SUV", "Standard sedan"]),
        plate: `${String.fromCharCode(65 + rng.int(0, 25))}${String.fromCharCode(65 + rng.int(0, 25))}${rng.int(1000, 9999)}`,
      };
    }
    default:
      throw new Error(`${doc.id}: unknown template ${doc.template}`);
  }
}

export function varsFor(doc: Doc, gt: GroundTruth): Record<string, string> {
  const trip = gt.trips.find((t) => t.trip_code === doc.trip);
  if (!trip) throw new Error(`${doc.id}: unknown trip ${doc.trip}`);
  const rng = rngFor(doc.hard_case?.duplicate_of ?? doc.id);
  const f = doc.fields;
  const r = doc.render ?? {};
  const flags = [
    (f.tax === null || r.show_tax_line === false) && "no-tax",
    f.payment_method === null && "no-payment",
    r.faded_total && "faded-total",
    r.legal_name && "has-legal",
  ].filter(Boolean);
  return {
    merchant: f.merchant,
    document_number: f.document_number,
    date_us: dateUs(f.date),
    date_long: dateLong(f.date),
    subtotal: f.subtotal,
    tax: f.tax ?? "",
    total: f.total,
    payment_method: f.payment_method ?? "",
    legal_name: r.legal_name ?? "",
    body_class: flags.join(" "),
    traveler: gt.traveler,
    traveler_upper: gt.traveler.toUpperCase(),
    destination: trip.destination,
    street: `${rng.int(12, 4800)} ${rng.pick(STREETS)}`,
    city_line: `${trip.destination}, ${STATES[trip.destination] ?? ""}`,
    // 555-0100 to 555-0199 is the range reserved for fictional numbers.
    phone: `(${AREA_CODES[trip.destination] ?? "555"}) 555-01${pad(rng.int(0, 99))}`,
    server: rng.pick(NAMES),
    accent: rng.pick(ACCENTS),
    initials: f.merchant.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase(),
    number_label: f.document_number.startsWith("FOLIO") ? "Folio" : "Invoice no.",
    confirmation: Array.from({ length: 6 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[rng.int(0, 31)]).join(""),
    ...extras(doc, trip, rng),
  };
}

// {{> file}} inlines a file from data/templates/, {{{key}}} inserts raw HTML,
// {{key}} inserts escaped text. An unknown key is an error, never a blank.
export function fill(template: string, vars: Record<string, string>): string {
  return template
    .replace(/\{\{>\s*([\w.-]+)\s*\}\}/g, (_, file: string) => readFileSync(new URL(file, TEMPLATES_DIR), "utf8"))
    .replace(/\{\{(\{)?\s*(\w+)\s*\}?\}\}/g, (_, raw: string | undefined, key: string) => {
      if (!(key in vars)) throw new Error(`template variable "${key}" has no value`);
      return raw ? vars[key] : esc(vars[key]);
    });
}

export function renderHtml(doc: Doc, gt: GroundTruth): string {
  const template = readFileSync(new URL(`${doc.template}.html`, TEMPLATES_DIR), "utf8");
  return fill(template, varsFor(doc, gt));
}
