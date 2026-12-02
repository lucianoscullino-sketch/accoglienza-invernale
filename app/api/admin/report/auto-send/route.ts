// Invio automatico del report a fine turno (job pg_cron su Supabase).
// Protetto da CRON_SECRET: solo chi conosce il segreto può attivarlo.
// - Giorno di servizio: dalle 20:00 alle 20:00 (ora di Roma), come nell'app.
// - Parte solo tra "autoReportHour" (impostata dal coordinamento) e le 20:00.
// - Se la serata risulta già inviata (tabella report_sends) non rimanda.

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase-admin";
import { emailOutingReport, loadOutingReport, outingIsEmpty } from "@/lib/report-send";
import { SHIFT_SWITCH_HOUR, romeHour, serviceDayKey } from "@/lib/format";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(req: Request) {
  // 1) Verifica segreto cron
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "");

  if (!cronSecret || token !== cronSecret) {
    return NextResponse.json({ error: "Non autorizzato." }, { status: 401 });
  }

  // 2) Variabili necessarie
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.SUPABASE_SERVICE_ROLE_KEY ||
    !process.env.APPS_SCRIPT_URL ||
    !process.env.APPS_SCRIPT_TOKEN
  ) {
    return NextResponse.json({ error: "Variabili d'ambiente non configurate." }, { status: 500 });
  }

  // 3) Client admin
  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "Client admin non disponibile." }, { status: 500 });
  }

  // 4) Data del report: ?date=YYYY-MM-DD (invio manuale/di recupero) oppure
  //    giorno di servizio corrente. Senza ?date= vale anche il controllo dell'orario.
  const { searchParams } = new URL(req.url);
  const dateParam = searchParams.get("date");
  const outingDate = dateParam || serviceDayKey();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(outingDate)) {
    return NextResponse.json({ error: "Data non valida." }, { status: 400 });
  }

  if (!dateParam) {
    const { data: st } = await admin.from("settings").select("*").eq("id", "main").maybeSingle();
    const autoHour = Number((st as { autoReportHour?: number } | null)?.autoReportHour ?? 16);
    const h = romeHour();
    if (h < autoHour || h >= SHIFT_SWITCH_HOUR) {
      return NextResponse.json({
        ok: true,
        sent: false,
        message: `Fuori dalla finestra di invio (${autoHour}:00-${SHIFT_SWITCH_HOUR}:00, ora di Roma).`,
        date: outingDate,
      });
    }
  }

  // 5) Già inviato (dall'associazione o da un giro precedente)?
  const { data: already } = await admin
    .from("report_sends")
    .select("outing_date")
    .eq("outing_date", outingDate)
    .maybeSingle();
  if (already) {
    return NextResponse.json({
      ok: true,
      sent: false,
      skipped: true,
      message: "Report già inviato per questa serata.",
      date: outingDate,
    });
  }

  // 6) Leggi i dati dal database
  const report = await loadOutingReport(admin, outingDate);
  if (!report) {
    return NextResponse.json({ error: "Errore nella lettura dei dati." }, { status: 500 });
  }
  if (outingIsEmpty(report)) {
    return NextResponse.json({
      ok: true,
      message: "Nessun dato per questa data.",
      sent: false,
      date: outingDate,
    });
  }

  // 7) "Prenota" l'invio: se un'altra esecuzione (o l'associazione) l'ha appena
  //    fatto, l'insert fallisce per chiave duplicata e non si manda due volte.
  const { error: claimErr } = await admin
    .from("report_sends")
    .insert({ outing_date: outingDate, sent_by: null, org_id: null, sent_at: new Date().toISOString() });
  if (claimErr) {
    if (claimErr.code === "23505") {
      return NextResponse.json({
        ok: true,
        sent: false,
        skipped: true,
        message: "Report già inviato per questa serata.",
        date: outingDate,
      });
    }
    console.error("report_sends", claimErr);
    return NextResponse.json({ error: "Impossibile registrare l'invio." }, { status: 500 });
  }

  // 8) Genera l'Excel e invia; se qualcosa fallisce si toglie la prenotazione,
  //    così il prossimo giro può riprovare.
  const sent = await emailOutingReport(report, {
    intro: `In allegato il report dell'uscita del ${outingDate}, inviato automaticamente.`,
  });
  if (!sent.ok) {
    await admin.from("report_sends").delete().eq("outing_date", outingDate);
    return NextResponse.json({ error: sent.error }, { status: 502 });
  }

  return NextResponse.json({
    ok: true,
    sent: true,
    message: "Report inviato automaticamente.",
    date: outingDate,
    rows: sent.rows,
    filename: sent.filename,
  });
}