// Invio del report di fine uscita (pulsante "Genera e invia report ed esci").
// Il file NON arriva dal client: lo costruisce il server dai dati del database, per il
// giorno di servizio aperto (ora di Roma). Il destinatario lo decide lo script Apps Script
// (proprietà REPORT_TO), non il codice. Una serata già inviata si può reinviare:
// la mail riporta "UPDATE" nell'oggetto.

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase-admin";
import { emailOutingReport, loadOutingReport, outingIsEmpty } from "@/lib/report-send";
import { serviceDayKey } from "@/lib/format";

export const runtime = "nodejs";
export const maxDuration = 30;

// Un secondo invio entro questo intervallo (doppio clic) viene ignorato.
const RESEND_GUARD_MS = 60_000;

export async function POST(req: Request) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return NextResponse.json({ error: "Non autenticato." }, { status: 401 });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon || !process.env.APPS_SCRIPT_URL || !process.env.APPS_SCRIPT_TOKEN) {
    return NextResponse.json({ error: "Invio report non configurato sul server." }, { status: 500 });
  }

  // Chi chiama deve essere un utente dell'app (admin o associazione).
  const sb = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: u, error: uErr } = await sb.auth.getUser(token);
  if (uErr || !u?.user) return NextResponse.json({ error: "Sessione non valida." }, { status: 401 });
  const { data: prof } = await sb
    .from("profiles")
    .select("id, role, org_id, display_name")
    .eq("id", u.user.id)
    .maybeSingle();
  if (!prof) return NextResponse.json({ error: "Utente non autorizzato." }, { status: 403 });

  const admin = createAdminClient();
  if (!admin) return NextResponse.json({ error: "Client admin non disponibile." }, { status: 500 });

  // La data la decide il server: sempre il giorno di servizio aperto.
  const outingDate = serviceDayKey();

  // Doppio clic: se la serata è stata inviata un attimo fa, non si rimanda.
  const { data: prev } = await admin
    .from("report_sends")
    .select("sent_at")
    .eq("outing_date", outingDate)
    .maybeSingle();
  if (prev && Date.now() - new Date(String(prev.sent_at)).getTime() < RESEND_GUARD_MS) {
    return NextResponse.json({ ok: true, skipped: true, message: "Report appena inviato." });
  }

  // Dati dal database, non dal browser: includono anche gli allineamenti fatti dal Coordinamento.
  const report = await loadOutingReport(admin, outingDate);
  if (!report) return NextResponse.json({ error: "Errore nella lettura dei dati." }, { status: 500 });
  if (outingIsEmpty(report)) {
    return NextResponse.json(
      { error: "Nessun esito registrato per questa serata: non c'è un report da inviare." },
      { status: 409 }
    );
  }

  // Prima volta: si "prenota" la serata (così il report automatico non parte).
  // Se esiste già, è un reinvio (UPDATE).
  let isUpdate = !!prev;
  let claimed = false;
  if (!prev) {
    const { error: claimErr } = await admin.from("report_sends").insert({
      outing_date: outingDate,
      sent_by: prof.id,
      org_id: null,
      sent_at: new Date().toISOString(),
    });
    if (claimErr) {
      if (claimErr.code === "23505") {
        isUpdate = true; // un altro invio l'ha appena registrata
      } else {
        console.error("report_sends", claimErr);
        return NextResponse.json({ error: "Impossibile registrare l'invio." }, { status: 500 });
      }
    } else {
      claimed = true;
    }
  }

  // Nome dell'associazione che invia (per il testo della mail).
  let who = prof.display_name || "coordinamento";
  if (prof.org_id) {
    const { data: o } = await admin.from("organizations").select("name").eq("id", prof.org_id).maybeSingle();
    if (o?.name) who = o.name;
  }

  let captain = "";
  try {
    const b = (await req.json()) as { captain?: unknown };
    if (typeof b.captain === "string") captain = b.captain.trim().slice(0, 80);
  } catch {
    /* nessun corpo */
  }

  const sent = await emailOutingReport(report, {
    captain,
    update: isUpdate,
    intro: isUpdate
      ? `In allegato il report aggiornato dell'uscita del ${outingDate}, inviato da ${who}. ` +
        `UPDATE: sostituisce il report già inviato per questa serata.`
      : `In allegato il report dell'uscita del ${outingDate}, inviato da ${who}.`,
  });

  if (!sent.ok) {
    // Se la prenotazione l'abbiamo fatta noi, la togliamo: il report automatico potrà riprovare.
    if (claimed) await admin.from("report_sends").delete().eq("outing_date", outingDate);
    return NextResponse.json({ error: sent.error }, { status: 502 });
  }

  // Reinvio: aggiorniamo autore e orario nel registro (un errore qui non fa fallire la risposta,
  // la mail è già partita).
  if (isUpdate) {
    const { error: rsErr } = await admin
      .from("report_sends")
      .upsert(
        { outing_date: outingDate, sent_by: prof.id, sent_at: new Date().toISOString() },
        { onConflict: "outing_date" }
      );
    if (rsErr) console.error("report_sends", rsErr);
  }

  return NextResponse.json({ ok: true, update: isUpdate });
}