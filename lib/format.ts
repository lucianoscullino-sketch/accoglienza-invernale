// Formattazione date e costanti di dominio, riprese dal prototipo.

export const DAY = 86400000;

export const ITEMS = [
  "Tè caldo",
  "Acqua",
  "Salato",
  "Dolce",
  "Kit viveri",
  "Kit igiene",
  "Coperta",
  "Sacco a pelo",
  "Indumenti",
  "Calze",
  "Guanti/cappello",
] as const;

export const ST_LABEL: Record<string, string> = {
  todo: "Da servire",
  done: "Servito",
  missing: "Non trovato",
  prop: "In attesa",
};

export const WD_IT = [
  "Domenica",
  "Lunedì",
  "Martedì",
  "Mercoledì",
  "Giovedì",
  "Venerdì",
  "Sabato",
];

export const WK_ORDER = [1, 2, 3, 4, 5, 6, 0];

const pad = (n: number) => String(n).padStart(2, "0");

const keyOf = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const TZ = "Europe/Rome";

// Data (YYYY-MM-DD) di un istante nel fuso di Roma, qualunque sia il fuso del dispositivo.
export const romeKey = (d: Date = new Date()): string =>
  d.toLocaleDateString("sv-SE", { timeZone: TZ });

// Ora (0-23) di un istante a Roma.
export const romeHour = (d: Date = new Date()): number =>
  Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }).format(d)) % 24;

export const today = () => romeKey();

// Somma giorni a una chiave data (di default oggi a Roma): aritmetica sul calendario, senza ora legale.
export const addDaysKey = (n: number, from: string = today()): string => {
  const d = new Date(from + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Giorno di servizio: dalle 20:00 alle 20:00 (ora di Roma). Coincide con il cambio
// dei diritti di scrittura: a quell'ora tutte le tappe tornano "da servire".
export const SHIFT_SWITCH_HOUR = 20;
export const serviceDayKey = (d: Date = new Date()): string =>
  romeHour(d) < SHIFT_SWITCH_HOUR ? addDaysKey(-1, romeKey(d)) : romeKey(d);

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const fmtDay = (k: string) =>
  cap(
    new Date(k + "T12:00:00").toLocaleDateString("it-IT", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    })
  );

export const fmtShort = (k: string) =>
  cap(
    new Date(k + "T12:00:00").toLocaleDateString("it-IT", {
      weekday: "short",
      day: "numeric",
      month: "short",
    })
  );

export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
export const fmtDM = (ms: number | string) =>
  new Date(ms).toLocaleDateString("it-IT", { day: "numeric", month: "long" });

export const orgName = (id: string | null | undefined, orgs: { id: string; name: string }[]) =>
  !id || id === "admin" ? "Coordinamento" : (orgs.find((o) => o.id === id) || {}).name || id;

// Parsing delle righe di un file/eccezioni calendario: "2026-11-03;Croce Rossa".
// Ritorna [data, idOrg] oppure [data, null] = torna alla regola fissa.
export function parseCal(
  text: string,
  orgs: { id: string; name: string }[]
): { ok: [string, string | null][]; bad: string[] } {
  const ok: [string, string | null][] = [];
  const bad: string[] = [];
  text.split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (!line || /^data\b/i.test(line)) return;
    const parts = line.split(/[;\t,]/).map((x) => x.trim());
    if (parts.length < 2 || !parts[1]) {
      bad.push(line);
      return;
    }
    let d = parts[0];
    let m: RegExpMatchArray | null;
    if ((m = d.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/)))
      d = `${m[3]}-${pad(+m[2])}-${pad(+m[1])}`;
    else if ((m = d.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)))
      d = `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
    else {
      bad.push(line);
      return;
    }
    const dt = new Date(d + "T12:00:00");
    if (isNaN(dt.getTime()) || keyOf(dt) !== d) {
      bad.push(line);
      return;
    }
    const org = orgs.find((o) => o.name.toLowerCase() === parts[1].toLowerCase());
    if (org) ok.push([d, org.id]);
    else if (/^(nessuna|nessuno|nessuna uscita|riposo|-)$/i.test(parts[1])) ok.push([d, ""]);
    else if (/^(regola|standard|come da calendario|fisso)$/i.test(parts[1])) ok.push([d, null]);
    else bad.push(line);
  });
  return { ok, bad };
}