// Costruzione e spedizione del report di una serata (solo lato server).
// Usato dall'invio automatico e da quello dell'associazione: il file Excel
// nasce sempre dai dati del database, mai da quelli del browser.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { DailyLog, Org, ServiceUser, Stop, StopLog } from "@/lib/types";
import { allRecs, type Rec } from "@/lib/report";
import { buildSummaryExcelBlob, blobToBase64, reportFileName } from "@/lib/excel";
import { orgName } from "@/lib/format";

export interface OutingReport {
  date: string;
  recs: Rec[];
  orgs: Org[];
  stops: Stop[];
  stopLogs: StopLog[];
}

export type MailResult = { ok: true; filename: string; rows: number } | { ok: false; error: string };

export const outingIsEmpty = (r: OutingReport) => summarizeOuting(r).stops === 0;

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

// Riepilogo dell'uscita per l'email: tappe servite, tappe trovate vuote, persone trovate
// e righe dell'allegato (tappa, utente trovato, note uscita).
export interface OutingSummary {
  orgs: string[]; // associazioni che hanno firmato le tappe servite
  stops: number; // tappe servite
  emptyStops: number; // tappe servite senza nessuna persona trovata
  users: number; // persone trovate
  rows: { stop: string; user: string; outcome: string }[];
}

export function summarizeOuting(r: OutingReport): OutingSummary {
  const served = r.stopLogs.filter((g) => g.served);
  const ordered = served
    .map((g) => ({ g, name: r.stops.find((s) => s.id === g.stop_id)?.name || "Tappa eliminata" }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const rows: OutingSummary["rows"] = [];
  let emptyStops = 0;
  let users = 0;
  for (const { g, name } of ordered) {
    const foundRecs = r.recs
      .filter((x) => x.stop === g.stop_id && x.found)
      .sort((a, b) => a.name.localeCompare(b.name));
    users += foundRecs.reduce((a, x) => a + (x.users_found ?? 1), 0);
    if (!foundRecs.length) {
      // tappa deserta (o senza utenti trovati): una riga con "-" nelle altre colonne
      emptyStops++;
      rows.push({ stop: name, user: "-", outcome: "-" });
      continue;
    }
    foundRecs.forEach((x) =>
      rows.push({
        stop: name,
        user: (x.users_found ?? 1) > 1 ? `${x.name} (${x.users_found})` : x.name,
        outcome: x.extra ?? "",
      })
    );
  }
  const orgIds = [
    ...new Set(served.map((g) => g.org_id).filter((id): id is string => !!id && id !== "admin")),
  ];
  return {
    orgs: orgIds.map((id) => orgName(id, r.orgs)),
    stops: served.length,
    emptyStops,
    users,
    rows,
  };
}

// Costruisce l'Excel e lo spedisce tramite lo script Apps Script.
// update = true: reinvio di una serata già inviata (compare "UPDATE" nell'oggetto).
export async function emailOutingReport(
  report: OutingReport,
  opts: { intro: string; update?: boolean }
): Promise<MailResult> {
  const scriptUrl = process.env.APPS_SCRIPT_URL;
  const scriptToken = process.env.APPS_SCRIPT_TOKEN;
  if (!scriptUrl || !scriptToken) return { ok: false, error: "Invio report non configurato sul server." };
  try {
    const summary = summarizeOuting(report);
    const blob = await buildSummaryExcelBlob(summary.rows, `Report ${report.date}`);
    const xlsxBase64 = await blobToBase64(blob);
    const filename = reportFileName("report_accoglienza", report.date);
    const r = await fetch(scriptUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      body: JSON.stringify({
        token: scriptToken,
        filename,
        xlsxBase64,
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
    return { ok: true, filename, rows: report.recs.length };
  } catch (e) {
    console.error("report-send", e);
    return { ok: false, error: "Invio non riuscito." };
  }
}