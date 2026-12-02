// Costruzione e spedizione del report di una serata (solo lato server).
// Usato dall'invio automatico e da quello dell'associazione: il file Excel
// nasce sempre dai dati del database, mai da quelli del browser.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { DailyLog, Org, ServiceUser, Stop, StopLog } from "@/lib/types";
import { allRecs, type Rec } from "@/lib/report";
import { buildExcelBlob, blobToBase64, reportFileName } from "@/lib/excel";

export interface OutingReport {
  date: string;
  recs: Rec[];
  orgs: Org[];
  stops: Stop[];
  stopLogs: StopLog[];
}

export type MailResult = { ok: true; filename: string; rows: number } | { ok: false; error: string };

export const outingIsEmpty = (r: OutingReport) => r.recs.length === 0 && r.stopLogs.length === 0;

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
    const blob = await buildExcelBlob(report.recs, report.orgs, `Report ${report.date}`, report.stops, report.stopLogs, {
      extras: true,
    });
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
        subject: `Report uscita accoglienza invernale ${report.date}${opts.update ? " - UPDATE" : ""}`,
        body:
          `${opts.intro}\n\n` +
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