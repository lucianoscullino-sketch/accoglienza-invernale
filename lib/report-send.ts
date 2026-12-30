// Costruzione e spedizione del report di una serata (solo lato server).
// Usato dall'invio automatico e da quello dell'associazione: il PDF allegato
// nasce sempre dai dati del database, mai da quelli del browser.

import type { SupabaseClient } from "@supabase/supabase-js";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { DailyLog, Org, ServiceUser, Stop, StopLog } from "@/lib/types";
import { allRecs, type Rec } from "@/lib/report";
import { orgName } from "@/lib/format";

export interface OutingReport {
  date: string;
  recs: Rec[];
  orgs: Org[];
  stops: Stop[];
  stopLogs: StopLog[];
}

export type MailResult = { ok: true; filename: string; rows: number } | { ok: false; error: string };

// Nelle note del PDF, accanto al nickname, si può aggiungere anche "cosa è stato fornito".
const INCLUDE_PROVIDED = false;

// Legge dal database (service role) tutto ciò che serve al report di una serata.
// Ritorna null se una lettura fallisce.
export async function loadOutingReport(admin: SupabaseClient, date: string): Promise<OutingReport | null> {
  const [usersRes, logsRes, stopsRes, stopLogsRes, orgsRes] = await Promise.all([
    admin.from("service_users").select("*"),
    admin.from("daily_logs").select("*").eq("date", date),
    admin.from("stops").select("*"),
    admin.from("stop_logs").select("*").eq("date", date),
    admin.from("organizations").select("*"),
  ]);
  if (usersRes.error || logsRes.error || stopsRes.error || stopLogsRes.error || orgsRes.error) {
    console.error("loadOutingReport", usersRes.error || logsRes.error || stopsRes.error || stopLogsRes.error || orgsRes.error);
    return null;
  }
  return {
    date,
    recs: allRecs((usersRes.data || []) as ServiceUser[], (logsRes.data || []) as DailyLog[]),
    orgs: (orgsRes.data || []) as Org[],
    stops: (stopsRes.data || []) as Stop[],
    stopLogs: (stopLogsRes.data || []) as StopLog[],
  };
}

// Riepilogo dell'uscita per mail e PDF.
export interface OutingSummary {
  orgs: string[]; // associazioni che hanno firmato le tappe servite
  stops: number; // tappe servite
  emptyStops: number; // tappe servite senza nessuna persona trovata
  users: number; // persone trovate
  rows: { stop: string; notes: string }[]; // una riga per tappa (attive o servite)
}

// Ordine delle tappe nel report: colonna facoltativa stops.sort_order, poi nome.
const orderOf = (s: Stop) => (s as Stop & { sort_order?: number | null }).sort_order ?? Number.MAX_SAFE_INTEGER;

export function summarizeOuting(r: OutingReport): OutingSummary {
  const served = r.stopLogs.filter((g) => g.served);
  const servedIds = new Set(served.map((g) => g.stop_id));
  const listed = r.stops
    .filter((s) => s.status === "active" || servedIds.has(s.id))
    .sort((a, b) => orderOf(a) - orderOf(b) || a.name.localeCompare(b.name, "it"));

  let stopsServed = 0;
  let emptyStops = 0;
  let users = 0;
  const rows = listed.map((s) => {
    if (!servedIds.has(s.id)) return { stop: s.name, notes: "Non passati" };
    stopsServed++;
    const found = r.recs
      .filter((x) => x.stop === s.id && x.found)
      .sort((a, b) => a.name.localeCompare(b.name, "it"));
    users += found.reduce((a, x) => a + (x.users_found ?? 1), 0);
    if (!found.length) {
      emptyStops++;
      return { stop: s.name, notes: "Nessuno" };
    }
    const lines = found.map((x) => {
      const n = x.users_found ?? 1;
      const head = n > 1 ? `${x.name} (${n})` : x.name;
      const given = INCLUDE_PROVIDED && x.provided.length ? ` [${x.provided.join(", ")}]` : "";
      const note = (x.extra ?? "").trim();
      return note ? `${head}${given}: ${note}` : `${head}${given}`;
    });
    return { stop: s.name, notes: lines.join("\n") };
  });

  const orgIds = [
    ...new Set(served.map((g) => g.org_id).filter((id): id is string => !!id && id !== "admin")),
  ];
  return {
    orgs: orgIds.map((id) => orgName(id, r.orgs)),
    stops: stopsServed,
    emptyStops,
    users,
    rows,
  };
}

// Il report non si genera se nessuna tappa risulta servita.
export const outingIsEmpty = (r: OutingReport) => summarizeOuting(r).stops === 0;

const fmtDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

// I font standard del PDF coprono solo il Latin-1: apostrofi e trattini tipografici
// si riportano in ASCII, i caratteri non supportati diventano "?".
function clean(s: string): string {
  return s
    .replace(/\r/g, "")
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u2033]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[^\n\x20-\x7E\u00A0-\u00FF]/g, "?");
}

function pdfFileName(date: string, orgs: string[]): string {
  const d = `${date.slice(8, 10)}-${date.slice(5, 7)}-${date.slice(0, 4)}`;
  const o = orgs
    .join("_")
    .replace(/[^A-Za-z0-9\u00C0-\u00FF]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `Report_${d}${o ? "_" + o : ""}.pdf`;
}

// PDF: titolo, riga associazione/caposquadra, tabella TAPPA | NOTE.
export function buildOutingPdf(report: OutingReport, summary: OutingSummary, captain?: string): ArrayBuffer {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  const M = 14;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(16);
  doc.text(clean(`REPORT ACCOGLIENZA INVERNALE DEL ${fmtDate(report.date)}`), W / 2, 20, { align: "center" });

  doc.setFontSize(10);
  let x = M;
  const y = 29;
  const part = (label: string, value: string) => {
    doc.setFont("helvetica", "bold");
    doc.text(label, x, y);
    x += doc.getTextWidth(label) + 1.5;
    doc.setFont("helvetica", "normal");
    const v = clean(value);
    doc.text(v, x, y);
    x += doc.getTextWidth(v) + 8;
  };
  part("ASSOCIAZIONE:", summary.orgs.join(", ") || "-");
  if (captain && captain.trim()) part("CAPOSQUADRA:", captain.trim());

  autoTable(doc, {
    startY: 35,
    head: [["TAPPA", "NOTE"]],
    body: summary.rows.map((r) => [clean(r.stop).toUpperCase(), clean(r.notes)]),
    theme: "grid",
    margin: { left: M, right: M },
    styles: {
      font: "helvetica",
      fontSize: 10,
      cellPadding: 2.5,
      lineColor: [160, 160, 160],
      lineWidth: 0.2,
      textColor: [0, 0, 0],
      valign: "top",
    },
    headStyles: { fillColor: [221, 227, 238], textColor: [0, 0, 0], fontStyle: "bold" },
    columnStyles: { 0: { cellWidth: 55, fontStyle: "bold" } },
  });
  return doc.output("arraybuffer");
}

// Costruisce il PDF e lo spedisce tramite lo script Apps Script.
// update = true: reinvio di una serata già inviata (compare "UPDATE" nell'oggetto).
// captain: nome del caposquadra (facoltativo, solo invio dell'associazione).
export async function emailOutingReport(
  report: OutingReport,
  opts: { intro: string; update?: boolean; captain?: string }
): Promise<MailResult> {
  const scriptUrl = process.env.APPS_SCRIPT_URL;
  const scriptToken = process.env.APPS_SCRIPT_TOKEN;
  if (!scriptUrl || !scriptToken) return { ok: false, error: "Invio report non configurato sul server." };
  try {
    const summary = summarizeOuting(report);
    const pdf = buildOutingPdf(report, summary, opts.captain);
    const fileBase64 = Buffer.from(pdf).toString("base64");
    const filename = pdfFileName(report.date, summary.orgs);
    const r = await fetch(scriptUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      body: JSON.stringify({
        token: scriptToken,
        filename,
        mimeType: "application/pdf",
        fileBase64,
        subject:
          `Report uscita accoglienza invernale ${report.date}` +
          (summary.orgs.length ? ` - ${summary.orgs.join(", ")}` : "") +
          (opts.update ? " - UPDATE" : ""),
        body:
          `${opts.intro}\n\n` +
          `Riepilogo dell'uscita:\n` +
          `${summary.stops === 1 ? "Visitata 1 tappa" : `Visitate ${summary.stops} tappe`} ` +
          `(di cui ${summary.emptyStops === 1 ? "1 trovata vuota" : `${summary.emptyStops} trovate vuote`}), ` +
          `${summary.users === 1 ? "servito 1 utente" : `serviti ${summary.users} utenti`}.\n\n` +
          `Il file contiene dati riservati: non inoltrarlo e cancellalo dopo l'uso.`,
      }),
    });
    const text = await r.text();
    let out: { ok?: boolean; error?: string } = {};
    try {
      out = JSON.parse(text);
    } catch {
      /* risposta non JSON */
    }
    if (!r.ok || !out.ok) {
      console.error("report-send", r.status, out.error || text.slice(0, 200));
      return { ok: false, error: "Invio al servizio email non riuscito." };
    }
    return { ok: true, filename, rows: summary.rows.length };
  } catch (e) {
    console.error("report-send", e);
    return { ok: false, error: "Invio non riuscito." };
  }
}
