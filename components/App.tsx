"use client";

// Applicazione principale: mappa, elenco tappe, schede, esiti firmati, tappe
// proposte da validare, calendario delle uscite e report. Dati letti/scritti
// su Supabase (RLS).

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { useRouter } from "next/navigation";
import MapView, { type MapItem, type Selection } from "@/components/MapView";
import type { EntryValues } from "@/components/EntryFields";
import ProposeStopForm from "@/components/ProposeStopForm";
import UserDetail from "@/components/UserDetail";
import StopDetail from "@/components/StopDetail";
import Popup from "@/components/Popup";
import CalendarView from "@/components/CalendarView";
import ReportView from "@/components/ReportView";
import OrgReport from "@/components/OrgReport";
import AdminPanel from "@/components/AdminPanel";
import ServedBadge from "@/components/ServedBadge";
import { supabase } from "@/lib/supabase";
import type {
  CalendarOverride,
  DailyLog,
  Notice,
  Org,
  Profile,
  ServiceUser,
  Settings,
  Status,
  Stop,
  StopLog,
} from "@/lib/types";
import { effDutyId } from "@/lib/duty";
import {
  SHIFT_SWITCH_HOUR,
  ST_LABEL,
  addDaysKey,
  fmtDay,
  fmtShort,
  orgName,
  parseCal,
  romeHour,
  serviceDayKey,
  today,
} from "@/lib/format";
import { openGoogleMaps } from "@/lib/maps";
import { allRecs } from "@/lib/report";
import { downloadExcel, reportFileName } from "@/lib/excel";

// Fine stagione: cancellazione dei dati personali degli utenti (solo coordinamento).
// Le uscite terminano il 30 marzo 2027: da quel giorno compare il popup per il
// coordinamento e si può eseguire la cancellazione (purge_season_data lo ricontrolla).
const SEASON = "2026-27";
const SEASON_END = "2027-03-30";
const PURGE_NOTICE_FROM = "2027-03-30";
const PURGE_AUTO_DATE = "2027-04-30"; // cancellazione automatica (pg_cron su Supabase)

interface PurgeLog {
  season: string;
  executed_at: string;
  deleted_users: number;
  deleted_logs: number;
  deleted_proposals: number;
  deleted_verifications: number;
}

type Tab =
  | "utenti"
  | "validare"
  | "pulizia"
  | "proposte"
  | "associazioni"
  | "calendario"
  | "report"
  | "mine";

// --- stato "letto" del popup di briefing, in localStorage (nessuna migrazione) ---
// LS_AVVISI: ids degli avvisi già letti su questo dispositivo (il popup torna
// solo per i nuovi). Il riepilogo di uscita invece si ripresenta a ogni refresh
// finché è il turno dell'associazione.
const LS_AVVISI = "accoglienza:avvisi-letti";
const lsGet = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* storage non disponibile (private mode): il banner resta la fonte */
  }
};
const seenNoticeIds = (): string[] => {
  try {
    return JSON.parse(lsGet(LS_AVVISI) || "[]") as string[];
  } catch {
    return [];
  }
};

// Testo di un avviso: le righe con tabulazioni (incollate da Excel) diventano
// una tabella, il resto resta testo. Nessun HTML salvato: niente rischi di sicurezza.
function NoticeText({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: ({ t: "p"; s: string } | { t: "tb"; rows: string[][] })[] = [];
  for (const ln of lines) {
    if (ln.includes("\t")) {
      const row = ln.split("\t").map((c) => c.trim());
      const last = blocks[blocks.length - 1];
      if (last && last.t === "tb") last.rows.push(row);
      else blocks.push({ t: "tb", rows: [row] });
    } else if (ln.trim()) blocks.push({ t: "p", s: ln });
  }
  return (
    <div>
      {blocks.map((b, i) =>
        b.t === "p" ? (
          <p key={i} style={{ margin: "0 0 4px" }}>
            {b.s}
          </p>
        ) : (
          <div key={i} style={{ overflowX: "auto", margin: "4px 0" }}>
            <table style={{ borderCollapse: "collapse", fontSize: "0.85em" }}>
              <tbody>
                {b.rows.map((r, ri) => (
                  <tr key={ri}>
                    {r.map((c, ci) => {
                      return (
                        <td
                          key={ci}
                          style={{
                            border: "1px solid #cbd5e1",
                            padding: "2px 6px",
                            textAlign: "left",
                            whiteSpace: "nowrap",
                            fontWeight: 400,
                          }}
                        >
                          {c}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </div>
  );
}

// Mini segnaposto per la legenda: stessa forma e stessi colori dei pin sulla mappa
function LegendPin({
  color,
  glyph,
  badge,
}: {
  color: string;
  glyph: "slash" | "cross" | "prop" | "plain";
  badge?: "todo" | "done" | "missing";
}) {
  const prop = glyph === "prop";
  const badgeBg = badge === "done" ? "#10b981" : badge === "missing" ? "#6b7280" : "#ef4444";
  return (
    <svg width="17" height="20" viewBox="0 0 34 42" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path
        d="M15 41C15 41 1 24 1 14.5C1 6.5 7.3 1 15 1s14 5.5 14 13.5C29 24 15 41 15 41z"
        fill={prop ? "#fff" : color}
        stroke={prop ? color : "#fff"}
        strokeWidth={prop ? 3 : 2}
        strokeDasharray={prop ? "5 3" : undefined}
      />
      {glyph === "slash" ? (
        <path d="M10 20L20 9" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" fill="none" />
      ) : glyph === "cross" ? (
        <path
          d="M10.5 9.5L19.5 18.5M19.5 9.5L10.5 18.5"
          stroke="#fff"
          strokeWidth="2.5"
          strokeLinecap="round"
          fill="none"
        />
      ) : glyph === "plain" ? null : (
        <text x="15" y="21" textAnchor="middle" fontSize="16" fontWeight="bold" fill={color} fontFamily="sans-serif">
          ?
        </text>
      )}
      {badge && (
        <>
          <circle cx="26" cy="8" r="8" fill={badgeBg} stroke="#fff" strokeWidth="1.5" />
          {badge === "done" ? (
            <path d="M22 8l3 3 5-6" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          ) : badge === "missing" ? (
            <path d="M22 8H30" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" fill="none" />
          ) : (
            <>
              <path d="M26 4V8.5" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" fill="none" />
              <circle cx="26" cy="11.5" r="1.3" fill="#fff" />
            </>
          )}
        </>
      )}
    </svg>
  );
}

// Legge tutte le righe a blocchi da 1000 (Supabase ne restituisce al massimo 1000 per richiesta).
async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<{ data: T[] | null; error: { message: string } | null }> {
  const all: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) return { data: null, error };
    all.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return { data: all, error: null };
}

export default function App({ profile }: { profile: Profile }) {
  const router = useRouter();

  // --- dati condivisi ---
  const [orgs, setOrgs] = useState<Org[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [users, setUsers] = useState<ServiceUser[]>([]);
  const [suspendedUsers, setSuspendedUsers] = useState<ServiceUser[]>([]);
  const [deletedUsers, setDeletedUsers] = useState<ServiceUser[]>([]);
  const [showSuspended, setShowSuspended] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [stops, setStops] = useState<Stop[]>([]);
  const [stopLogs, setStopLogs] = useState<StopLog[]>([]);
  // Bandierina "Tappe proposte" sulla mappa (spenta di default): mostra i pin piccoli a bordo viola.
  const [showStopProps, setShowStopProps] = useState(false);
  const [logs, setLogs] = useState<DailyLog[]>([]);
  const [overrides, setOverrides] = useState<CalendarOverride[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  // Avvisi del coordinamento a TUTTE le associazioni (migrazione 0013):
  // restano in testata al pannello di ogni account finché non vengono rimossi.
  const [notices, setNotices] = useState<Notice[]>([]);
  const [noticesErr, setNoticesErr] = useState("");
  // Stato servita/da servire delle tappe: letto da served_at (Supabase),
  // non più in client-side state. Reset automatico alle 20:00 del giorno successivo.
  // Composizione dell'avviso (solo coordinamento), aperta dal tab Comunicazioni.
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [noticeDraft, setNoticeDraft] = useState("");
  const [noticeBusy, setNoticeBusy] = useState(false);
  // Modifica di un avviso già pubblicato (solo coordinamento), direttamente nel banner.
  const [editNoticeId, setEditNoticeId] = useState<string | null>(null);
  const [editNoticeText, setEditNoticeText] = useState("");
  // Popup di "briefing" all'accesso (solo associazioni): avvisi non ancora letti
  // e, il giorno della propria uscita, sommario dell'uscita della sera prima.
  // Visto/letto è derivato da questi stati (localStorage in lazy-init, null con
  // SSR): senza effect, per non innescare render a cascata.
  const [seenIds, setSeenIds] = useState<string[]>(() => seenNoticeIds());
  const [loading, setLoading] = useState(true);
  // Errori bloccanti (dati essenziali) e avvisi non bloccanti (dati secondari).
  const [loadErr, setLoadErr] = useState("");
  const [loadWarn, setLoadWarn] = useState<string[]>([]);
  // Incrementato da "Riprova" per rieseguire il caricamento.
  const [loadTick, setLoadTick] = useState(0);
  // Generazione scaricabile del report del giorno precedente (popup briefing).
  const [busyBriefXlsx, setBusyBriefXlsx] = useState(false);
  // Chiusura temporanea del popup per questa sessione (si resetta al refresh).
  const [briefClosed, setBriefClosed] = useState(false);


  // Limite massimo (ora definita da coordinamento) entro cui il report della serata va inviato; oltre, il
  // sistema lo invia in automatico (anche parziale). Mostrato nel popup di uscita.
  const autoReportHour = settings?.autoReportHour ?? 16;

  // --- stato interfaccia ---
  const [tab, setTab] = useState<Tab>("utenti");
  const [selected, setSelected] = useState<Selection | null>(null);
  // Tappa da riaprire alla chiusura di una scheda utente aperta da dentro la scheda tappa.
  const [returnStopId, setReturnStopId] = useState<string | null>(null);
  // Id della tappa attualmente in modifica: solo il suo pin è trascinabile sulla mappa.
  const [editingStopId, setEditingStopId] = useState<string | null>(null);
  const [placing, setPlacing] = useState(false);
  const [draftPos, setDraftPos] = useState<{ lat: number; lng: number } | null>(null);
  const [focus, setFocus] = useState<{ lat: number; lng: number; n: number } | null>(null);
  // Tappa scelta dall'elenco: resta evidenziata sulla mappa anche a popup chiuso.
  const [hlStop, setHlStop] = useState<string | null>(null);
  const [creatingStop, setCreatingStop] = useState(false);
    // Chiusura della scheda tappa con utenti senza esito: richiesta di conferma.
  const [closeStopAsk, setCloseStopAsk] = useState<{ sid: string; n: number } | null>(null);
  // Uscita dell'associazione in turno: popup con tre scelte (invia il report ed
  // esci / esci senza inviare / resta).
  const [exitOpen, setExitOpen] = useState(false);
  const [exitBusy, setExitBusy] = useState(false);
  // Avviso e cancellazione di fine stagione (solo coordinamento).
  const [purgeLogs, setPurgeLogs] = useState<PurgeLog[]>([]);
  const [purgeClosed, setPurgeClosed] = useState(false);
  const [purgeStep, setPurgeStep] = useState<"info" | "confirm">("info");
  const [purgeText, setPurgeText] = useState("");
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [purgeErr, setPurgeErr] = useState("");
  const [exitError, setExitError] = useState("");
  const [captain, setCaptain] = useState(""); // caposquadra indicato nel report inviato per email
  // Esiti registrati nella serata corrente (calcolati all'apertura del popup di uscita).
  const [exitCount, setExitCount] = useState(0);
  const [stopName, setStopName] = useState("");
  const [calAll, setCalAll] = useState(false);
  const [calMsg, setCalMsg] = useState("");
  const [cleanN, setCleanN] = useState(7); // soglia del tab "Pulizia utenti"
  const [showOldNotes, setShowOldNotes] = useState(false); // note importanti più vecchie di una settimana
  const [rep, setRep] = useState({ from: addDaysKey(-6), to: today() });
  const [toastMsg, setToastMsg] = useState("");
  const toastT = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userDirtyRef = useRef(false);
  // --- Ridisegna l’app ogni minuto, quindi il cambio turno compare entro 60 secondi.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  // Tasto Indietro (mobile): non si esce dall'app senza una conferma.
  // Al primo tocco si aggiunge alla cronologia una voce "sentinella": Indietro
  // la consuma e resta sulla pagina, aprendo il popup di conferma. (Chrome salta
  // le voci aggiunte prima di una interazione dell'utente, per questo non la
  // aggiungiamo all'avvio.) "Esci" nel popup torna indietro di due voci.
  const [backOpen, setBackOpen] = useState(false);
  const leavingRef = useRef(false);

  useEffect(() => {
    let guarded = false;
    const pushGuard = () => window.history.pushState(window.history.state, "", window.location.href);
    const armGuard = () => {
      if (guarded) return;
      guarded = true;
      pushGuard();
    };

    const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (ua?.hasBeenActive) armGuard();
    else {
      window.addEventListener("pointerdown", armGuard, { once: true, capture: true });
      window.addEventListener("keydown", armGuard, { once: true, capture: true });
    }

    const handlePopState = () => {
      if (leavingRef.current || !guarded) return;
      pushGuard(); // rimette la sentinella: si resta nell'app
      setBackOpen(true);
    };
    // Chiusura/ricarica della scheda (soprattutto desktop): richiesta nativa del browser.
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (leavingRef.current) return;
      e.preventDefault();
      e.returnValue = "";
    };

    window.addEventListener("popstate", handlePopState);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("pointerdown", armGuard, { capture: true });
      window.removeEventListener("keydown", armGuard, { capture: true });
      window.removeEventListener("popstate", handlePopState);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, []);

  function confirmBackLeave() {
    leavingRef.current = true;
    setBackOpen(false);
    window.history.go(-2);
    // Se non c'era una pagina precedente la pagina resta: si riarma il controllo.
    setTimeout(() => {
      leavingRef.current = false;
    }, 600);
  }

  const isAdmin = profile.role === "admin";
  const myOrg = profile.org_id;


  // Cambio di account in un'altra scheda dello stesso browser: la sessione è condivisa,
  // quindi questa scheda si ricarica per mostrare il ruolo corretto (o torna al login).
  useEffect(() => {
    const sb = supabase();
    const reload = (toLogin: boolean) => {
      if (leavingRef.current) return;
      leavingRef.current = true; // uscita voluta: niente avviso beforeunload
      if (toLogin) router.push("/login");
      else window.location.reload();
    };
    const { data: sub } = sb.auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (event === "SIGNED_OUT") {
        reload(true);
        return;
      }
      const uid = session?.user?.id;
      if ((event === "SIGNED_IN" || event === "USER_UPDATED") && uid && uid !== profile.id) reload(false);
    });
    // Rete di sicurezza: al ritorno sulla scheda si controlla che l'account sia ancora lo stesso.
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      const { data } = await sb.auth.getSession();
      const uid = data.session?.user?.id;
      if (uid && uid !== profile.id) reload(false);
    };
    document.addEventListener("visibilitychange", check);
    return () => {
      sub.subscription.unsubscribe();
      document.removeEventListener("visibilitychange", check);
    };
  }, [profile.id, router]);

  useEffect(() => {
    let dead = false;
    (async () => {
      const problems: string[] = []; // essenziali: bloccano il pannello
      const warnings: string[] = []; // secondari: banner non bloccante
      try {
        const sb = supabase();
        const prPromise = sb.from("profiles").select("*").order("created_at", { ascending: true });
        const [o, pr, u, l, c, s, su, st, nt, sl, pl] = await Promise.all([
          sb.from("organizations").select("id, name").order("name"),
          prPromise,
          sb.from("service_users").select("*").eq("active", true),
          fetchAll<DailyLog>((a, b) =>
            sb.from("daily_logs").select("*").order("date", { ascending: false }).order("id").range(a, b)
          ),
          sb.from("calendar_overrides").select("*"),
          sb.from("settings").select("*").eq("id", "main").maybeSingle(),
          sb.from("stops").select("*").order("name"),
          // Le utenze non attive (sospese o eliminate): servono al coordinamento
          // per riattivarle/ripristinarle e, per tutti i ruoli, per poterle
          // mostrare su mappa con i flag "Sospesi"/"Eliminati" (off di default).
          sb.from("service_users").select("*").eq("active", false),
          // Avvisi del coordinamento (tabella della migrazione 0013): se manca,
          // l'errore è gestito sotto in modo NON bloccante.
          sb.from("notices").select("*").order("created_at", { ascending: false }),
          // Log su base tappa (beni forniti, esito tappa): non bloccante come gli avvisi.
          fetchAll<StopLog>((a, b) =>
            sb.from("stop_logs").select("*").order("date", { ascending: false }).order("id").range(a, b)
          ),
          // Registro cancellazioni di fine stagione (solo il coordinamento lo legge): non bloccante.
          sb.from("purge_log").select("*"),
        ]);
        // Carichiamo ogni tabella in modo indipendente: un errore su una query
        // non deve più impedire il caricamento di tutte le altre (prima bastava
        // una tabella in errore per svuotare l'intera app).
        const msg = (e: unknown): string => {
          if (!e) return "errore sconosciuto";
          if (typeof e === "string") return e;
          const m = (e as { message?: string }).message;
          return m || JSON.stringify(e);
        };
        if (o.error) problems.push(`associazioni: ${msg(o.error)}`);
        else setOrgs((o.data || []) as Org[]);
        if (pr.error) warnings.push(`profili: ${msg(pr.error)}`);
        else setProfiles((pr.data || []) as Profile[]);
        if (u.error) problems.push(`utenti: ${msg(u.error)}`);
        else setUsers((u.data || []) as ServiceUser[]);
        if (st.error) warnings.push(`utenze sospese: ${msg(st.error)}`);
        else {
          // Separiamo le sospese (reversibili) dalle eliminate (soft-delete).
          const inactive = (st.data || []) as ServiceUser[];
          setSuspendedUsers(inactive.filter((x) => !x.deleted));
          setDeletedUsers(inactive.filter((x) => !!x.deleted));
        }
        if (l.error) problems.push(`registri: ${msg(l.error)}`);
        else setLogs((l.data || []) as DailyLog[]);
        if (c.error) problems.push(`calendario: ${msg(c.error)}`);
        else setOverrides((c.data || []) as CalendarOverride[]);
        if (s.error) problems.push(`impostazioni: ${msg(s.error)}`);
        else if (s.data) setSettings(s.data as Settings);
        if (su.error) problems.push(`tappe: ${msg(su.error)}`);
        else setStops((su.data || []) as Stop[]);
        // Avvisi: errore NON bloccante. La tabella arriva con la migrazione
        // 0013; se non è ancora applicata l'app resta pienamente funzionante
        // e l'errore viene mostrato al solo coordinamento nel tab Comunicazioni.
        if (nt.error) setNoticesErr(msg(nt.error));
        else setNotices((nt.data || []) as Notice[]);
        if (sl.error) {
          console.error("stop_logs", sl.error);
          warnings.push(`log di tappa: ${msg(sl.error)}`);
        }
        else setStopLogs((sl.data || []) as StopLog[]);
        if (pl.error) console.error("purge_log", pl.error);
        else setPurgeLogs((pl.data || []) as PurgeLog[]);
      } catch (e) {
        // Errore di rete/client (env mancanti, fetch fallito, ecc.)
        problems.push(e instanceof Error ? e.message : String(e));
      } finally {
        if (dead) return;
        if (problems.length) setLoadErr(problems.join(" · "));
        if (warnings.length) setLoadWarn(warnings);
        setLoading(false);
      }
    })();
    return () => {
      dead = true;
    };
  }, [loadTick]);

  // Rilancia il caricamento (pulsante "Riprova"). Lo stato si azzera qui e non nell'effect.
  function retryLoad() {
    setLoading(true);
    setLoadErr("");
    setLoadWarn([]);
    setLoadTick((n) => n + 1);
  }

  function toast(msg: string) {
    setToastMsg(msg);
    if (toastT.current) clearTimeout(toastT.current);
    toastT.current = setTimeout(() => setToastMsg(""), 3600);
  }


  // --- derivazioni (come nel prototipo) ---
  const dutyOrg = (k: string): Org | null => {
    if (!settings) return null;
    const id = effDutyId(settings, overrides, k);
    if (!id) return null;
    return orgs.find((o) => o.id === id) || null;
  };
  const duty = dutyOrg(today());
  const dutyName = duty ? duty.name : "Nessuna uscita in calendario";

  // --- briefing all'accesso (solo associazioni) ---
  // Dati del riepilogo: ieri (la sera prima) e i suoi esiti registrati.
  const yKey = addDaysKey(-1);
  const dutyYesterday = dutyOrg(yKey);
  const yLogs = logs.filter((l) => l.date === yKey);
  const yFound = yLogs
  .filter((l) => l.found)
  .reduce((acc, l) => acc + (l.users_found ?? (l.found ? 1 : 0)), 0);
  const yWithNotes = yLogs.filter((l) => (l.note || "").trim()).length;
  const myTurnToday = !!duty && duty.id === myOrg;
  
  // Giorno di servizio (20:00-20:00, ora di Roma): vedi serviceDayKey in lib/format.
  // Data dell'uscita "aperta" ora: con questa si leggono e si salvano esiti
  const serviceKey = serviceDayKey();

  // Fino alle 20:00 scrive l'associazione uscita ieri, dopo quella di stasera.
  // Il coordinamento non fa uscite: non registra esiti serali.
  const activeDuty = dutyOrg(serviceKey);
  const isActiveOrg = !isAdmin && !!myOrg && activeDuty?.id === myOrg;
  // Esiti utente: l'associazione in turno e il Coordinamento (per allineare ciò che manca).
  const canWriteOutings = isAdmin || isActiveOrg;

  // Popup di briefing: si ripresenta a ogni refresh finché l'associazione ha
  // il turno stasera (riepilogo della sera prima), più eventuali avvisi del
  // coordinamento non ancora letti (una volta per dispositivo, per avviso).
  const briefUnseen = isAdmin || !myOrg ? [] : notices.filter((n) => !seenIds.includes(n.id));
  const briefOpen = !briefClosed && (briefUnseen.length > 0 || myTurnToday);

  // Avviso di fine stagione: solo coordinamento, da PURGE_NOTICE_FROM finché la
  // cancellazione non risulta eseguita. Il pulsante di cancellazione c'è da SEASON_END.
  const purgeDone = purgeLogs.some((p) => p.season === SEASON);
  const purgeNoticeOpen = isAdmin && !purgeClosed && !purgeDone && today() >= PURGE_NOTICE_FROM;
  const purgeAllowed = today() >= SEASON_END;
  const purgeDaysLeft = Math.max(
    0,
    Math.ceil((new Date(SEASON_END).getTime() - new Date(today()).getTime()) / 86400000)
  );

  const tonightLog = (uid: string) => logs.find((l) => l.user_id === uid && l.date === serviceKey);
  const statusOf = (u: ServiceUser): Status => {
    const l = tonightLog(u.id);
    return !l ? "missing" : l.found ? "done" : "missing";
  };

  const sameServiceDay = (iso?: string | null) =>
    !!iso && serviceDayKey(new Date(iso)) === serviceDayKey();

  const stopServed = (s: Stop): boolean => {
  const resetToday = sameServiceDay(s.reset_at);
  const servedAfterReset =
    !!s.served_at && (!s.reset_at || new Date(s.served_at) > new Date(s.reset_at));
    if (resetToday && !servedAfterReset) return false;
  // Basta un esito registrato stasera (trovato o no) per un utente della tappa
  // Gli esiti firmati dal coordinamento ("admin") non cambiano lo stato della tappa
  const someLogged = users.some((u) => {
    const l = u.stop_id === s.id ? tonightLog(u.id) : undefined;
    return !!l && l.org_id !== "admin";
  });
    return sameServiceDay(s.served_at) || someLogged;
  };

  // Servita e deserta: ha utenti attivi, tutti con un esito di stasera e nessuno trovato
  const stopDeserted = (s: Stop): boolean => {
    const us = users.filter((u) => u.stop_id === s.id);
    if (!us.length || !stopServed(s)) return false;
    return us.every((u) => {
      const l = tonightLog(u.id);
      return !!l && !l.found;
    });
  };

  // Solo l'associazione in uscita nel giorno di servizio può modificare lo stato
  const canResetServed = isActiveOrg;
  // Tappe proposte dalle associazioni (stops con status "pending") da validare
  const pendingStops = stops.filter((st) => st.status === "pending");

  // Promemoria per il coordinamento: tappe attive con utenti, senza nessun utente trovato
  // nelle ultime NO_FIND_ALERT sere visitate consecutive. Le sere senza esiti non contano
  // e la serata aperta non viene considerata (gli esiti arrivano ancora).
  const NO_FIND_ALERT = 7;
  const noFindCount = (() => {
    const out = new Map<string, number>();
    if (!isAdmin) return out;
    const userStop = new Map<string, string | null>(
      [...users, ...suspendedUsers, ...deletedUsers].map((u) => [u.id, u.stop_id] as [string, string | null])
    );
    const perStop = new Map<string, Map<string, boolean>>();
    for (const l of logs) {
      if (l.date >= serviceKey) continue;
      const sid = l.stop_id ?? userStop.get(l.user_id);
      if (!sid) continue;
      const days = perStop.get(sid) ?? new Map<string, boolean>();
      days.set(l.date, (days.get(l.date) ?? false) || l.found);
      perStop.set(sid, days);
    }
    for (const s of stops) {
      if (s.status !== "active" || !users.some((u) => u.stop_id === s.id)) continue;
      const days = perStop.get(s.id);
      if (!days) continue;
      let n = 0;
      for (const d of [...days.keys()].sort().reverse()) {
        if (days.get(d)) break;
        n++;
      }
      if (n >= NO_FIND_ALERT) out.set(s.id, n);
    }
    return out;
  })();

  // Pulizia utenti (solo coordinamento): utenti attivi non trovati nelle ultime cleanN uscite
  // consecutive. Contano le sere con un esito dell'utente; la serata aperta è esclusa.
  const absentUsers = (() => {
    const out: { user: ServiceUser; n: number; lastFound: string | null }[] = [];
    if (!isAdmin) return out;
    const byUser = new Map<string, DailyLog[]>();
    for (const l of logs) {
      if (l.date >= serviceKey) continue;
      const arr = byUser.get(l.user_id) ?? [];
      arr.push(l);
      byUser.set(l.user_id, arr);
    }
    for (const u of users) {
      if (stops.find((s) => s.id === u.stop_id)?.status !== "active") continue;
      // Dopo un ripristino il conteggio riparte dalla serata del ripristino
      const from = u.restored_at ? serviceDayKey(new Date(u.restored_at)) : "";
      const ls = (byUser.get(u.id) ?? [])
        .filter((l) => l.date >= from)
        .sort((a, b) => b.date.localeCompare(a.date));      let n = 0;
      for (const l of ls) {
        if (l.found) break;
        n++;
      }
      if (n >= cleanN) {
        const lf = ls.find((l) => l.found);
        out.push({ user: u, n, lastFound: lf ? lf.date : null });
      }
    }
    return out.sort((a, b) => b.n - a.n || a.user.name.localeCompare(b.user.name));
  })();

  // Selezione evidenziata sulla mappa: la scheda aperta oppure la tappa evidenziata.
  const mapSelected: Selection | null = selected ?? (hlStop ? { kind: "stop", id: hlStop } : null);

  const mapItems: MapItem[] = [
    // Le tappe sono sempre mostrate (anche se vuote); sospese/eliminate solo
    // con i relativi flag attivi.
    ...stops.filter((s) => s.status === "active").map((s) => {
      // Lo stato "servita" è calcolato da stopServed (stessa logica del badge)
      const usersInStop = users.filter((u) => u.stop_id === s.id);
      // "done" se servita, "missing" se vuota, "todo" (da servire) negli altri casi
      const st: Status = stopServed(s)
        ? "done"
        : usersInStop.length === 0
          ? "missing"
          : "todo";
      return {
        kind: "stop" as const,
        id: s.id,
        lat: s.lat,
        lng: s.lng,
        st,
        name: s.name,
      };
    }),
    ...(showSuspended
      ? stops
          .filter((s) => s.status === "suspended")
          .map((s) => ({
            kind: "stop" as const,
            id: s.id,
            lat: s.lat,
            lng: s.lng,
            st: "missing" as Status,
            name: s.name,
            tip: "sospeso",
            inactive: "susp" as const,
          }))
      : []),
    ...(showDeleted
      ? stops
          .filter((s) => s.status === "deleted")
          .map((s) => ({
            kind: "stop" as const,
            id: s.id,
            lat: s.lat,
            lng: s.lng,
            st: "missing" as Status,
            name: s.name,
            tip: "eliminato",
            inactive: "del" as const,
          }))
      : []),
    // Tappe proposte in attesa di validazione: pin sulla mappa
    // visibili solo con il flag "Tappe proposte" attivo.
    ...(showStopProps
      ? stops
          .filter((s) => s.status === "pending")
          .map((s) => ({
            kind: "stop" as const,
            id: s.id,
            lat: s.lat,
            lng: s.lng,
            st: stopServed(s) ? ("done" as Status) : ("todo" as Status),
            name: s.name,
            tip: "tappa da validare",
            isPending: true,
         }))
      : []),
    // Pin provvisorio durante il posizionamento (nuova tappa o proposta dell'associazione).
    ...(placing && draftPos
      ? [{ kind: "draft" as const, id: "draft", lat: draftPos.lat, lng: draftPos.lng, st: "todo" as const, name: creatingStop ? "Nuova tappa" : "Nuova proposta" }]
      : []),
  ];

  // --- selezione e creazione ---
  function select(kind: Selection["kind"], id: string, fromMap: boolean) {
    userDirtyRef.current = false;
    if (fromMap) setHlStop(kind === "stop" ? id : null);
    setReturnStopId(null);
    setSelected({ kind, id });
    setPlacing(false);
    if (fromMap) {
      const o = kind === "stop" ? stops.find((s) => s.id === id) : users.find((u) => u.id === id);
      if (o) setFocus({ lat: o.lat, lng: o.lng, n: Date.now() });
    } else {
      if (typeof window !== "undefined" && window.matchMedia("(max-width:899px)").matches) {
        document.getElementById("panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  }
  function back() {
    userDirtyRef.current = false;
    setReturnStopId(null);
    setSelected(null);
    setFocus(null);
  }
  // Chiude la scheda utente: se era stata aperta dalla scheda tappa, torna a quella.
  function backToStopOrClose() {
    userDirtyRef.current = false;
    if (returnStopId && stops.some((x) => x.id === returnStopId)) {
      setSelected({ kind: "stop", id: returnStopId });
      setReturnStopId(null);
    } else {
      back();
    }
  }
  function closeUserCard() {
    if (
      userDirtyRef.current &&
      !window.confirm("Hai modifiche non salvate. Vuoi chiudere la scheda senza salvare?")
    ) {
      return;
    }
    backToStopOrClose();
  }
  // Chiude la scheda tappa; se l'associazione in turno ha già servito la tappa ma restano
  // utenti senza esito, chiede se registrarli come non trovati.
  function requestCloseStop(sid: string) {
    const s = stops.find((x) => x.id === sid);
    if (s && isActiveOrg && (s.status === "active" || s.status === "pending") && stopServed(s)) {
      const missing = users.filter((u) => u.stop_id === sid && !tonightLog(u.id)).length;
      if (missing > 0) {
        setCloseStopAsk({ sid, n: missing });
        return;
      }
    }
    back();
  }
  // "Proponi utente": solo l'associazione in turno (crea una tappa in attesa di validazione).
  function startPropose() {
    if (!isActiveOrg) return;
    setPlacing(true);
    setSelected(null);
    setDraftPos(null);
    setTab("proposte");
  }
  function cancelPropose() {
    setPlacing(false);
    setDraftPos(null);
  }
  function startCreateStop() {
    setCreatingStop(true);
    setPlacing(true);
    setSelected(null);
    setDraftPos(null);
    setStopName("");
  }
  function cancelCreateStop() {
    setCreatingStop(false);
    setPlacing(false);
    setDraftPos(null);
    setStopName("");
  }
  async function doCreateStop() {
    if (!draftPos || !stopName.trim()) return;
    try {
      const { data, error } = await supabase()
        .from("stops")
        .insert({
          name: stopName.trim(),
          lat: draftPos.lat,
          lng: draftPos.lng,
          status: "active",
        })
        .select()
        .single();
      if (error) throw error;
      setStops((prev) => [data as Stop, ...prev]);
      cancelCreateStop();
      toast("Tappa creata");
    } catch (err) {
      toast("Errore: " + errMsg(err));
    }
  }

  // --- azioni sulle tappe (solo coordinamento) ---

  async function saveStop(sid: string, patch: { name: string; lat: number; lng: number; note: string }) {
    try {
      const { error } = await supabase().from("stops").update({ name: patch.name, lat: patch.lat, lng: patch.lng, note: patch.note ?? "" }).eq("id", sid);
      if (error) throw error;
      setStops((prev) => prev.map((s) => (s.id === sid ? { ...s, ...patch } : s)));
      toast("Tappa salvata");
    } catch (err) {
      toast("Errore: " + (err instanceof Error ? err.message : String(err)));
    }
  }

  // Sposta una tappa o un utente trascinando il pin sulla mappa principale.
  async function onMapMove(kind: Selection["kind"], id: string, lat: number, lng: number) {
    if (kind === "stop") {
      const s = stops.find((x) => x.id === id);
      if (s) await saveStop(s.id, { name: s.name, lat, lng, note: s.note || "" });
    } else if (kind === "user") {
      const u = [...users, ...suspendedUsers, ...deletedUsers].find((x) => x.id === id);
      if (u) await saveUserData(u.id, { name: u.name, description: u.description || "", lat, lng, note: u.note || "" });
    }
  }

  function onStopEditChange(editing: boolean) {
    if (editing && selected?.kind === "stop") setEditingStopId(selected.id);
    else setEditingStopId(null);
  }

  async function suspendStop(sid: string) {
    try {
      const { error } = await supabase().from("stops").update({ status: "suspended" }).eq("id", sid);
      if (error) throw error;
      setStops((prev) => prev.map((s) => (s.id === sid ? { ...s, status: "suspended" as const } : s)));
      setSelected(null);
      toast("Tappa sospesa");
    } catch (err) {
      toast("Errore: " + (err instanceof Error ? err.message : String(err)));
    }
  }

  async function restoreStop(sid: string) {
    try {
      const { data, error } = await supabase()
        .from("stops")
        .update({ status: "active" })
        .eq("id", sid)
        .select("id");
      if (error) throw error;
      if (!data || data.length === 0) {
        toast("Impossibile riattivare la tappa: permessi insufficienti.");
        return;
      }
      setStops((prev) => prev.map((s) => (s.id === sid ? { ...s, status: "active" as const } : s)));
      setSelected(null);
      toast("Tappa riattivata");
    } catch (err) {
      toast("Errore: " + (err instanceof Error ? err.message : String(err)));
    }
  }

  async function deleteStop(sid: string) {
    try {
      const { error } = await supabase()
        .from("stops")
        .update({ status: "deleted" })   // <-- aggiorna lo status invece di cancellare
        .eq("id", sid);
      if (error) throw error;
      setStops((prev) => prev.map((s) => (s.id === sid ? { ...s, status: "deleted" as const } : s)));
      setSelected(null);
      toast("Tappa eliminata");
    } catch (err) {
      toast("Errore: " + (err instanceof Error ? err.message : String(err)));
    }
  }

  // Beni forniti alla tappa (da consuntivare): salvati nel log tappa del giorno.
  async function saveStopGoods(sid: string, v: { sacchi_a_pelo: number; coperte: number }) {
    if (!isAdmin && !isActiveOrg) {
      toast("Non hai diritti di scrittura in questo momento.");
      return;
    }
    try {
      // Una sola chiamata: beni e, se l'associazione ha consegnato qualcosa di nuovo,
      // stato "servita" si salvano in una transazione (funzione SQL save_stop_goods).
      const { data, error } = await supabase().rpc("save_stop_goods", {
        p_stop: sid,
        p_sacchi: v.sacchi_a_pelo,
        p_coperte: v.coperte,
      });
      if (error) throw error;
      const res = data as { stop_log: StopLog; served_at: string | null };
      const sl = res.stop_log;
      setStopLogs((prev) => [...prev.filter((x) => !(x.stop_id === sl.stop_id && x.date === sl.date)), sl]);
      setStops((prev) => prev.map((s) => (s.id === sl.stop_id ? { ...s, served_at: res.served_at } : s)));
      toast("Beni della tappa registrati");
    } catch (e) {
      toast("Errore nel salvataggio dei beni della tappa: " + errMsg(e));
    }
  }

  // Tappa riportata da "Servito" a "Da servire" dall'associazione in uscita
  async function resetStopServed(sid: string) {
    if (!canResetServed) {
      toast("Solo l'associazione in uscita può modificare lo stato della tappa.");
      return;
    }
    // Riportare la tappa a "da servire" annulla la visita di stasera: esiti utente e beni cancellati
    const n = users.filter((u) => u.stop_id === sid && !!tonightLog(u.id)).length;
    const g = stopLogs.find((x) => x.stop_id === sid && x.date === serviceKey);
    const hasGoods = (g?.sacchi_a_pelo ?? 0) + (g?.coperte ?? 0) > 0;
    if (
      (n > 0 || hasGoods) &&
      !window.confirm(
        `Riportando la tappa a "da servire" verranno cancellati gli esiti registrati stasera per ${n} ${n === 1 ? "utente" : "utenti"} e i beni della tappa. Continuare?`
      )
    )
      return;
    try {
      const { data, error } = await supabase().rpc("reset_stop_outing", { p_stop: sid });
      if (error) throw error;
      const res = data as { stop_log: StopLog; reset_at: string; deleted_users: string[] };
      const sl = res.stop_log;
      setLogs((prev) => prev.filter((l) => !(l.date === sl.date && res.deleted_users.includes(l.user_id))));
      setStops((prev) =>
        prev.map((s) => (s.id === sid ? { ...s, served_at: null, reset_at: res.reset_at } : s))
      );
      setStopLogs((prev) => [...prev.filter((x) => !(x.stop_id === sl.stop_id && x.date === sl.date)), sl]);
      toast("Tappa segnata come da servire");
    } catch (err) {
      toast("Errore: " + (err instanceof Error ? err.message : JSON.stringify(err)));
    }
  }

  // "Trovata deserta": esiti "non trovato" per gli utenti della tappa e tappa servita
  // (funzione SQL mark_stop_deserted: una sola transazione).
  async function markStopDeserted(sid: string) {
    if (!isActiveOrg) {
      toast("Solo l'associazione in uscita può segnare la tappa come deserta.");
      return;
    }
    try {
      const { data, error } = await supabase().rpc("mark_stop_deserted", { p_stop: sid });
      if (error) throw error;
      const res = data as { logs: DailyLog[]; stop_log: StopLog; served_at: string | null };
      const sl = res.stop_log;
      setLogs((prev) => [
        ...prev.filter((l) => !res.logs.some((r) => r.user_id === l.user_id && r.date === l.date)),
        ...res.logs,
      ]);
      setStopLogs((prev) => [...prev.filter((x) => !(x.stop_id === sl.stop_id && x.date === sl.date)), sl]);
      setStops((prev) => prev.map((s) => (s.id === sid ? { ...s, served_at: res.served_at } : s)));
      toast("Tappa segnata come servita e deserta");
    } catch (e) {
      toast("Errore: " + errMsg(e));
    }
  }

  // --- azioni: scritture su Supabase ---
  const myOrgId = () => myOrg;

  // Modifica dei dati anagrafici di un utente (nome, descrizione, posizione e
  // nota stabile). Consentita al coordinamento su tutte le utenze e alle
  // associazioni solo su quelle create da loro (RLS "users owner update").
  // La nota stabile resta competenza del coordinamento, quindi per le
  // associazioni la salviamo solo se l'utente è admin.
  async function saveUserData(
    uid: string,
    patch: {
      name: string;
      description: string;
      lat: number;
      lng: number;
      note: string;
      multiple?: boolean;
    }
  ) {
    try {
      const payload: Record<string, unknown> = {
        name: patch.name,
        description: patch.description,
        lat: patch.lat,
        lng: patch.lng,
      };
      if (isAdmin) payload.note = patch.note;
      if (patch.multiple !== undefined) payload.multiple = patch.multiple;
      const { error } = await supabase().from("service_users").update(payload).eq("id", uid);
      if (error) throw error;
      setUsers((prev) =>
        prev.map((x) =>
          x.id === uid
            ? {
                ...x,
                name: patch.name,
                description: patch.description,
                lat: patch.lat,
                lng: patch.lng,
                note: isAdmin ? patch.note : x.note,
                multiple: patch.multiple ?? x.multiple,
              }
            : x
        )
      );
      toast("Dati utente aggiornati");
    } catch (e) {
      toast("Errore nel salvataggio: " + (e instanceof Error ? e.message : "riprova"));
      throw e;
    }
  }

  // Sospendere nasconde da mappa ed elenchi ma tiene il record (reversibile).
  async function suspendUser(u: ServiceUser, note: string) {
    try {
      const { error } = await supabase()
        .from("service_users")
        .update({ active: false, suspension_note: note })
        .eq("id", u.id);
      if (error) throw error;
      setUsers((prev) => prev.filter((x) => x.id !== u.id));
      setSuspendedUsers((prev) => [{ ...u, active: false, suspension_note: note }, ...prev]);
      toast(`Utenza "${u.name}" sospesa: non sarà più visualizzata su mappa ed elenchi.`);
    } catch (e) {
      toast("Errore nella sospensione: " + errMsg(e));
    }
  }

  // Eliminazione sempre soft (deleted=true, active=false): reversibile.
  async function deleteUser(u: ServiceUser, note: string) {
    try {
      // .select("id") è indispensabile: con RLS un update a vuoto non dà errore
      // ma 0 righe, quindi senza sarebbe un falso successo.
      const { data, error } = await supabase()
        .from("service_users")
        .update({ active: false, deleted: true, suspension_note: note })
        .eq("id", u.id)
        .select("id");
      if (error) throw error;
      if (!data || data.length === 0) {
        toast("Impossibile eliminare l'utenza: permessi insufficienti.");
        return;
      }
      setUsers((prev) => prev.filter((x) => x.id !== u.id));
      setSuspendedUsers((prev) => prev.filter((x) => x.id !== u.id));
      setDeletedUsers((prev) => [{ ...u, active: false, deleted: true, suspension_note: note }, ...prev]);
      toast(`Utenza "${u.name}" eliminata: non sarà più visibile (la ritrovi col flag "Eliminati" su mappa).`);
      setSelected(null);
    } catch (e) {
      toast("Errore nell'eliminazione: " + errMsg(e));
    }
  }

  // Ripristino di un utente rimosso o sospeso (funzione SQL restore_service_user:
  // coordinamento e associazioni). Il conteggio delle assenze riparte da qui.
  async function restoreUserById(u: ServiceUser) {
    try {
      const { data, error } = await supabase().rpc("restore_service_user", { p_user: u.id });
      if (error) throw error;
      const row = data as ServiceUser;
      setDeletedUsers((prev) => prev.filter((x) => x.id !== u.id));
      setSuspendedUsers((prev) => prev.filter((x) => x.id !== u.id));
      setUsers((prev) => [...prev.filter((x) => x.id !== u.id), row]);
      const st = stops.find((s) => s.id === u.stop_id);
      toast(
        st && st.status !== "active"
          ? `Utenza "${u.name}" ripristinata, ma la sua tappa non è attiva: riattivala per vederla.`
          : `Utenza "${u.name}" ripristinata: torna su mappa ed elenchi.`
      );
    } catch (e) {
      toast("Errore nel ripristino: " + errMsg(e));
    }
  }

  // Report del giorno precedente (scaricabile), offerto nel popup di briefing
  // quando l'associazione ha il turno stasera: righe di ieri, stesso formato
  // del report di coordinamento.
  async function downloadBriefXlsx(): Promise<void> {
    if (!yLogs.length) {
      toast("Nessun esito registrato ieri da scaricare");
      return;
    }
    setBusyBriefXlsx(true);
    try {
      const rows = allRecs([...users, ...suspendedUsers, ...deletedUsers], logs).filter((r) => r.date === yKey);
      await downloadExcel(
        rows,
        orgs,
        `Report ${fmtDay(yKey)}`,
        reportFileName("report_accoglienza", yKey),
        stops,
        stopLogs.filter((g) => g.date === yKey),
        { extras: true }
      );
    } finally {
      setBusyBriefXlsx(false);
    }
  }

  // Esito di stasera di un utente REGOLARE: upsert su daily_logs (unique su
  // user_id,date), firmato dall'organizzazione che registra. È ciò che fa
  // accendere il pin verde/grigio sulla mappa (statusOf legge proprio questi log).
  // Restituisce true se salvato: in quel caso la scheda si chiude da sola per
  // tornare all'elenco/mappa. In caso di errore resta aperta, così si può riprovare.

  async function saveUserLog(uid: string, v: EntryValues): Promise<boolean> {
    if (!canWriteOutings) {
      toast("Non hai diritti di scrittura in questo momento.");
      return false;
    }
    try {
      // Una sola chiamata: esito, log di tappa e stato "servita" si salvano in una
      // transazione (funzione SQL save_outing). Data e firma le decide il database.
      const { data, error } = await supabase().rpc("save_outing", {
        p_user: uid,
        p_found: v.found,
        p_users_found: v.found ? (v.users_found ?? 1) : 0,
        p_provided: v.provided,
        p_requested: v.requested,
        p_note: v.note,
        p_extra: v.extra,
      });
      if (error) throw error;
      const res = data as { log: DailyLog; stop_log: StopLog | null; served_at: string | null };
      const rec = res.log;
      setLogs((prev) => [...prev.filter((l) => !(l.user_id === uid && l.date === rec.date)), rec]);
      const sl = res.stop_log;
      if (sl) {
        setStopLogs((prev) => [...prev.filter((x) => !(x.stop_id === sl.stop_id && x.date === sl.date)), sl]);
        if (res.served_at) {
          setStops((prev) => prev.map((s) => (s.id === sl.stop_id ? { ...s, served_at: res.served_at } : s)));
        }
      }
      toast("Esito registrato, firmato " + orgName(rec.org_id, orgs));
      return true;
    } catch (e) {
      toast("Errore nel salvataggio: " + errMsg(e));
      return false;
    }
  }

  // Estrae il messaggio da un errore Supabase (postgrestError non è sempre
  // un'istanza di Error): serve per i toast senza perdere il testo reale.
  const errMsg = (e: unknown): string => {
    if (e instanceof Error) return e.message;
    if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
    return "riprova";
  };

  // Pubblica un avviso a TUTTE le associazioni (solo coordinamento). A differenza
  // del toast (effimero), l'avviso compare nel banner in testata al pannello di
  // ogni account e ci resta finché il coordinamento non lo rimuove.
  async function publishNotice() {
    const message = noticeDraft.trim();
    if (!message || noticeBusy) return;
    setNoticeBusy(true);
    try {
      const { data, error } = await supabase()
        .from("notices")
        .insert({ message, created_by: profile.id })
        .select()
        .single();
      if (error) throw error;
      setNotices((prev) => [data as Notice, ...prev]);
      setNoticeDraft("");
      setNoticeOpen(false);
      toast("Avviso pubblicato: resta visibile a tutte le associazioni finché non lo rimuovi.");
    } catch (e) {
      const m = errMsg(e);
      toast(
        "Errore nella pubblicazione dell'avviso: " +
          m +
          (/notices|relation|does not exist/i.test(m) ? " · esegui la migrazione 0013_notices.sql" : "")
      );
    } finally {
      setNoticeBusy(false);
    }
  }

  // Modifica del testo di un avviso (solo coordinamento): si aggiorna nel banner di tutti.
  async function saveNoticeEdit() {
    const message = editNoticeText.trim();
    if (!editNoticeId || !message || noticeBusy) return;
    setNoticeBusy(true);
    try {
      const { error } = await supabase().from("notices").update({ message }).eq("id", editNoticeId);
      if (error) throw error;
      setNotices((prev) => prev.map((n) => (n.id === editNoticeId ? { ...n, message } : n)));
      setEditNoticeId(null);
      setEditNoticeText("");
      toast("Avviso aggiornato.");
    } catch (e) {
      toast("Errore nella modifica dell'avviso: " + errMsg(e));
    } finally {
      setNoticeBusy(false);
    }
  }

  async function removeNotice(id: string) {
    try {
      const { error } = await supabase().from("notices").delete().eq("id", id);
      if (error) throw error;
      setNotices((prev) => prev.filter((n) => n.id !== id));
      toast("Avviso rimosso: non è più visibile alle associazioni.");
    } catch (e) {
      toast("Errore nella rimozione dell'avviso: " + errMsg(e));
    }
  }

  // Chiusura del popup di briefing: segna gli avvisi mostrati come letti e nasconde
  // il popup per il resto della sessione (si ripresenta al refresh successivo).
  function closeBrief() {
    setBriefClosed(true);
    if (briefUnseen.length) {
      const merged = Array.from(new Set([...seenIds, ...briefUnseen.map((n) => n.id)]));
      lsSet(LS_AVVISI, JSON.stringify(merged.slice(-100)));
      setSeenIds(merged);
    }
  }

  // Validazione di una tappa proposta (solo coordinamento): diventa attiva e
  // gli utenti già collegati restano nell'elenco regolare.
  async function validateStop(st: Stop) {
    try {
      const { data, error } = await supabase()
        .from("stops")
        .update({ status: "active" })
        .eq("id", st.id)
        .select("id");
      if (error) throw error;
      if (!data || data.length === 0) {
        toast("Impossibile validare la tappa: permessi insufficienti.");
        return;
      }
      setStops((prev) => prev.map((x) => (x.id === st.id ? { ...x, status: "active" as const } : x)));
      setSelected({ kind: "stop", id: st.id });
      setFocus({ lat: st.lat, lng: st.lng, n: Date.now() });
      toast("Tappa validata");
    } catch (e) {
      toast("Errore nella validazione: " + errMsg(e));
    }
  }

  async function rejectStop(st: Stop) {
    try {
      const { data, error } = await supabase()
        .from("stops")
        .update({ status: "deleted" })
        .eq("id", st.id)
        .select("id");
      if (error) throw error;
      if (!data || data.length === 0) {
        toast("Impossibile rifiutare la tappa: permessi insufficienti.");
        return;
      }
      setStops((prev) => prev.map((x) => (x.id === st.id ? { ...x, status: "deleted" as const } : x)));
      setSelected(null);
      toast("Tappa proposta rifiutata");
    } catch (e) {
      toast("Errore: " + errMsg(e));
    }
  }

  // val: id associazione, "" = nessuna uscita, undefined = torna alla regola fissa
  async function setOverride(dateKey: string, val: string | null | undefined) {
    try {
      const sb = supabase();
      if (val === undefined) {
        const { error } = await sb.from("calendar_overrides").delete().eq("date", dateKey);
        if (error) throw error;
        setOverrides((prev) => prev.filter((o) => o.date !== dateKey));
      } else {
        const { data, error } = await sb
          .from("calendar_overrides")
          .upsert({ date: dateKey, org_id: val === "" ? null : val }, { onConflict: "date" })
          .select()
          .single();
        if (error) throw error;
        setOverrides((prev) => [...prev.filter((o) => o.date !== dateKey), data as CalendarOverride]);
      }
      toast("Calendario aggiornato");
    } catch (e) {
      toast("Errore nel calendario: " + (e instanceof Error ? e.message : "riprova"));
    }
  }

  async function saveSettings(patch: Partial<Pick<Settings, "weekly" | "sat" | "autoReportHour">>) {
    if (!settings) return;
    try {
      const { error } = await supabase().from("settings").update(patch).eq("id", "main");
      if (error) throw error;
      setSettings({ ...settings, ...patch });
      toast("Calendario aggiornato");
    } catch (e) {
      toast("Errore nel calendario: " + (e instanceof Error ? e.message : "riprova"));
    }
  }

  async function applyCalText(text: string) {
    if (!isAdmin) return;
    const r = parseCal(text, orgs);
    for (const [d, v] of r.ok) {
      try {
        const sb = supabase();
        if (v === null) {
          const { error } = await sb.from("calendar_overrides").delete().eq("date", d);
          if (error) throw error;
          setOverrides((prev) => prev.filter((o) => o.date !== d));
        } else {
          const { data, error } = await sb
            .from("calendar_overrides")
            .upsert({ date: d, org_id: v === "" ? null : v }, { onConflict: "date" })
            .select()
            .single();
          if (error) throw error;
          setOverrides((prev) => [...prev.filter((o) => o.date !== d), data as CalendarOverride]);
        }
      } catch {
        r.bad.push(d);
      }
    }
    setCalMsg(
      (r.ok.length ? `Caricate ${r.ok.length} ${r.ok.length === 1 ? "sera" : "sere"}.` : "Nessuna riga valida.") +
        (r.bad.length
          ? ` ${r.bad.length} ${r.bad.length === 1 ? "riga non riconosciuta" : "righe non riconosciute"}: ${r.bad.slice(0, 3).join(" / ")}${r.bad.length > 3 ? " ..." : ""}.`
          : "")
    );
    toast(r.ok.length ? "Calendario aggiornato" : "Calendario non modificato");
  }

  // Uscita dell'associazione in turno: apre il popup con le tre scelte.
  function openExit() {
    const n = allRecs(users, logs).filter((r) => r.date === serviceKey).length;
    setExitCount(n);
    setExitError("");
    try {
      setCaptain(localStorage.getItem("accoglienza:caposquadra") || "");
    } catch {
      /* ignora */
    }
    setExitOpen(true);
  }

  // Righe del report della serata corrente (esiti utenti + log di tappa).
  function outingReportInput() {
    return {
      rows: allRecs([...users, ...suspendedUsers, ...deletedUsers], logs).filter((r) => r.date === serviceKey),
      stopLogsDay: stopLogs.filter((g) => g.date === serviceKey),
    };
  }

  // "Invia report ed esci": costruisce l'Excel, lo manda alla API
  // /api/admin/account/send_report (che lo spedisce via Google Apps Script) ed esce.
  async function sendReportAndExit() {
    setExitBusy(true);
    setExitError("");
    try {
      const { data: sess } = await supabase().auth.getSession();
      const jwt = sess.session?.access_token;
      if (!jwt) throw new Error("Sessione scaduta: rientra nell'app.");
      const res = await fetch("/api/admin/account/send_report", {
        method: "POST",
        headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ captain: captain.trim() }),
      });
      try {
        localStorage.setItem("accoglienza:caposquadra", captain.trim());
      } catch {
        /* ignora */
      }
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || "Invio non riuscito.");
      }
      setExitOpen(false);
      await signOut();
    } catch (e) {
      console.error("invio report", e);
      setExitError(e instanceof Error ? e.message : "Invio non riuscito.");
    } finally {
      setExitBusy(false);
    }
  }

  // Scarica il report della serata sul dispositivo (alternativa all'invio).
  async function downloadOutingReport() {
    try {
      const { rows, stopLogsDay } = outingReportInput();
      await downloadExcel(
        rows,
        orgs,
        `Report ${fmtDay(serviceKey)}`,
        reportFileName("report_accoglienza", serviceKey),
        stops,
        stopLogsDay,
        { extras: true }
      );
    } catch (e) {
      console.error("download report", e);
      setExitError("Non sono riuscito a generare il file.");
    }
  }

  // Cancellazione definitiva dei dati personali della stagione (funzione SQL
  // purge_season_data, riservata al coordinamento).
  async function runPurge() {
    setPurgeBusy(true);
    setPurgeErr("");
    try {
      const { error } = await supabase().rpc("purge_season_data", {
        p_season: SEASON,
        p_confirm: purgeText.trim(),
        p_not_before: SEASON_END,
      });
      if (error) throw error;
      setUsers([]);
      setSuspendedUsers([]);
      setDeletedUsers([]);
      setLogs([]);
      setPurgeLogs((prev) => [
        ...prev,
        {
          season: SEASON,
          executed_at: new Date().toISOString(),
          deleted_users: 0,
          deleted_logs: 0,
          deleted_proposals: 0,
          deleted_verifications: 0,
        },
      ]);
      setSelected(null);
      toast("Dati della stagione cancellati.");
    } catch (e) {
      setPurgeErr(
        (e as { message?: string })?.message || "Cancellazione non riuscita."
      );
    } finally {
      setPurgeBusy(false);
    }
  }

  async function signOut() {
    try {
      await supabase().auth.signOut();
    } catch {
      /* ignora */
    }
    router.push("/login");
    router.refresh();
  }

  // --- render: pannello ---
    function headHTML() {
    const beforeSwitch = romeHour() < SHIFT_SWITCH_HOUR;
    const writerName = activeDuty ? `${activeDuty.name} e Coordinamento` : "Solo Coordinamento";
    const tag = isActiveOrg ? (
      <span className="tag tag-me">Tocca a voi</span>
    ) : isAdmin ? (
      <span className="tag">Vista coordinamento</span>
    ) : myTurnToday ? (
      <span className="tag">Stasera tocca a voi · dalle {SHIFT_SWITCH_HOUR}:00</span>
    ) : (
      <span className="tag">Sola consultazione</span>
    );
    return (
      <>
        <div className="duty" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div>
            <p className="eyebrow">Stasera in uscita</p>
            <p className="dutyname">{dutyName}</p>
          </div>
          <div>
            <p className="eyebrow">In scrittura ora</p>
            <p className="dutyname">{writerName}</p>
            {beforeSwitch && duty && duty.id !== activeDuty?.id ? (
              <p className="pgtxt" style={{ margin: 0, fontSize: 12 }}>
                dalle {SHIFT_SWITCH_HOUR}:00: {duty.name}
              </p>
            ) : null}
          </div>
          {tag}
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexShrink: 0, width: "100%" }}>
          {/* === SINISTRA: select solo per admin === */}
          {isAdmin && (
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <label style={{ fontSize: 12, color: "#666", whiteSpace: "nowrap" }}>
                Invio auto-report:
              </label>
              <select
                value={settings?.autoReportHour ?? 16}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  saveSettings({ autoReportHour: v });
                }}
                style={{ fontSize: 12, padding: "4px 8px", height: 32 }}
              >
                {[8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19].map((h) => (
                  <option key={h} value={h}>
                    {h}:00
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* === DESTRA: bottoni esistenti allineati a destra === */}
          <div style={{ display: "flex", gap: 8, flexShrink: 0, alignItems: "center" }}>
            {isAdmin && (
              <button
                className="btn"
                type="button"
                onClick={startCreateStop}
                style={{
                  minWidth: 190,
                  height: 52,
                  background: "#0f766e",
                  color: "#fff",
                  border: "none",
                  padding: "10px 24px",
                  fontSize: "15px",
                  borderRadius: "6px",
                  cursor: "pointer",
                }}
              >
                Crea tappa
              </button>
            )}
            {isActiveOrg && (
              <button
                className="btn btn-prop"
                type="button"
                onClick={startPropose}
                style={{
                  minWidth: 190,
                  height: 52,
                  background: "#2563eb",
                  color: "#fff",
                  border: "none",
                  padding: "10px 24px",
                  fontSize: "15px",
                  borderRadius: "6px",
                  cursor: "pointer",
                }}
              >
                Proponi utente
              </button>
            )}
          </div>
        </div>
      </>
    );
  }
  
  function tabsHTML() {
    const t = (id: Tab, label: string, badge?: number) => (
      <button
        key={id}
        className="tab"
        role="tab"
        type="button"
        aria-selected={tab === id}
        onClick={() => {
          setSelected(null);
          cancelPropose();
          setTab(id);
        }}
      >
        {label}
        {badge != null ? <span className="badge">{badge}</span> : null}
      </button>
    );
    return (
      <div className="tabs" role="tablist">
        {t("utenti", "Stasera")}
        {isAdmin && t("validare", "Tappe da validare", pendingStops.length)}
        {isAdmin && t("pulizia", "Pulizia utenti", absentUsers.length)}
        {t("proposte", "Comunicazioni")}
        {isAdmin && t("associazioni", "Associazioni")}
        {t("calendario", "Calendario")}
        {!isAdmin && myOrg ? t("mine", "Il tuo report") : null}
        {isAdmin && t("report", "Report")}
      </div>
    );
  }

  function listHTML() {
    const order: Record<string, number> = { active: 0, pending: 1, suspended: 2, deleted: 3 };
    // Come sulla mappa: attive sempre; proposte, sospese ed eliminate solo con il relativo flag.
    const showInList = (s: Stop) =>
      s.status === "active" ||
      (s.status === "pending" && showStopProps) ||
      (s.status === "suspended" && showSuspended) ||
      (s.status === "deleted" && showDeleted);
    const items = stops.filter(showInList).map((s) => ({
      kind: "stop" as const,
      id: s.id,
      name: s.name,
      lat: s.lat,
      lng: s.lng,
      desc: s.note || "",
      status: s.status,
      usersCount: users.filter((u) => u.stop_id === s.id).length,
      noFind: noFindCount.get(s.id) ?? 0,
      // Solo le tappe attive hanno uno stato servita / da servire
      served: s.status === "active" && stopServed(s),
      deserted: s.status === "active" && stopDeserted(s),
    }));

    // Attive prima, poi sospese ed eliminate; tra le attive le servite vanno in fondo
    items.sort(
      (a, b) =>
        (order[a.status] ?? 9) - (order[b.status] ?? 9) ||
        Number(a.served) - Number(b.served) ||
        a.name.localeCompare(b.name)
    );

    const tint = (it: (typeof items)[number]): CSSProperties | undefined => {
      if (it.status === "pending") return { background: "#fff", border: "2px dashed #7c3aed" };
      if (it.status === "suspended") return { background: "#fde68a", borderColor: "#fff" };
      if (it.status === "deleted") return { background: "#374151", borderColor: "#fff", color: "#fff" };
      if (it.status !== "active") return undefined;
      // Vuota e non servita: grigio, come il pin sulla mappa
      if (!it.served && it.usersCount === 0) return { background: "#f3f4f6", borderColor: "#fff" };
      return it.served
        ? { background: "#ecfdf5", borderColor: "#fff" }
        : { background: "#fef2f2", borderColor: "#fff" };
    };

    return (
      <>
        <ul className="list">
          {items.map((it) => (
            <li key={it.id}>
              <button
                className="row"
                type="button"
                style={tint(it)}
                onClick={() => {
                  select("stop", it.id, false);
                  setHlStop(it.id);
                  setFocus({ lat: it.lat, lng: it.lng, n: Date.now() });
                }}
              >
                <span className="rowmain">
                  <span className="rowname">{it.name}</span>
                  <span className="rowdesc">
                    {it.status === "active"
                      ? it.served
                        ? it.deserted
                          ? "Servita · deserta"
                          : "Servita"
                        : "Da servire"
                      : it.status === "pending"
                        ? "Da validare"
                        : it.status === "suspended"
                          ? "Sospesa"
                          : "Eliminata"}
                    {it.usersCount > 0 ? ` · ${it.usersCount} utenti` : " · vuota"}
                    {it.noFind > 0 ? (
                      <b style={{ color: "#b45309" }}>{` · nessun riscontro da ${it.noFind} uscite`}</b>
                    ) : null}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  }

  function validateTabHTML() {
    if (!pendingStops.length) return <p className="notice">Nessuna tappa da validare.</p>;
    return (
      <ul className="list">
        {pendingStops.map((st) => {
          const nUsers = users.filter((u) => u.stop_id === st.id).length;
          const orgId = (st as { organization_id?: string | null }).organization_id;
          return (
            <li key={st.id}>
              <button
                className="row"
                type="button"
                style={selected?.id === st.id ? { background: "var(--surface2)" } : undefined}
                onClick={() => {
                  select("stop", st.id, false);
                  setFocus({ lat: st.lat, lng: st.lng, n: Date.now() });
                }}
              >
                <span className="dot pr st-todo" />
                <span className="rowmain">
                  <span className="rowname">{st.name}</span>
                  <span className="rowdesc">
                    {orgId ? `Proposta da ${orgName(orgId, orgs)} · ` : ""}
                    {nUsers} {nUsers === 1 ? "utente" : "utenti"}
                  </span>
                </span>
              </button>
              <div className="actions">
                <button className="btn btn-ok btn-sm" type="button" onClick={() => validateStop(st)}>
                  Valida
                </button>
                <button className="btn btn-sm" type="button" onClick={() => rejectStop(st)}>
                  Rifiuta
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  function cleanupTabHTML() {
    const stopLabel = (id: string | null) => {
      const s = stops.find((x) => x.id === id);
      if (!s) return "Senza tappa";
      return (
        s.name +
        (s.status === "active"
          ? ""
          : s.status === "suspended"
            ? " (sospesa)"
            : s.status === "pending"
              ? " (da validare)"
              : " (eliminata)")
      );
    };    return (
      <div className="stack">
        <div>
          <label className="lb" htmlFor="clean-n">
            Non trovati da almeno
          </label>
          <select id="clean-n" value={cleanN} onChange={(e) => setCleanN(Number(e.target.value))}>
            {[3, 5, 7, 10, 14].map((n) => (
              <option key={n} value={n}>
                {n} uscite consecutive
              </option>
            ))}
          </select>
        </div>
        <p className="notice">
          Contano le sere in cui l&apos;utente ha un esito registrato (la serata aperta è esclusa).
          La rimozione è reversibile.
        </p>
        {!absentUsers.length ? (
          <p className="notice">Nessun utente non trovato da {cleanN} o più uscite consecutive.</p>
        ) : (
          <ul className="list">
            {absentUsers.map(({ user: u, n, lastFound }) => (
              <li key={u.id}>
                <button className="row" type="button" onClick={() => select("user", u.id, false)}>
                  <span className="rowmain">
                    <span className="rowname">{u.name}</span>
                    <span className="rowdesc">
                      {stopLabel(u.stop_id)} · non trovato da {n} uscite
                      {lastFound ? ` · ultimo riscontro ${fmtShort(lastFound)}` : " · mai trovato"}
                    </span>
                  </span>
                </button>
                <div className="actions">
                  <button
                    className="btn btn-sm btn-danger"
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Rimuovere "${u.name}" dall'elenco? Potrai ripristinarlo in seguito.`))
                        void deleteUser(u, `Non trovato da ${n} uscite consecutive`);
                    }}
                  >
                    Rimuovi
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {deletedUsers.length > 0 && (
          <details>
            <summary>Rimossi ({deletedUsers.length})</summary>
            <ul className="list">
              {deletedUsers.map((u) => (
                <li key={u.id}>
                  <div className="row" style={{ cursor: "default" }}>
                    <span className="rowmain">
                      <span className="rowname">{u.name}</span>
                      <span className="rowdesc">
                        {stopLabel(u.stop_id)}
                        {u.suspension_note ? ` · ${u.suspension_note}` : ""}
                      </span>
                    </span>
                  </div>
                  <div className="actions">
                    <button className="btn btn-sm btn-ok" type="button" onClick={() => void restoreUserById(u)}>
                      Ripristina
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    );
  }

  function propsTabHTML() {
    // Note importanti riportate dalle associazioni negli esiti degli utenti
    const everyUser = [...users, ...suspendedUsers, ...deletedUsers];
    const noteRows = logs
      .filter((l) => l.org_id && (l.note || "").trim())
      .map((l) => ({
        key: `l-${l.user_id}-${l.date}`,
        org: l.org_id,
        kind: "user" as const,
        targetId: l.user_id,
        user: everyUser.find((x) => x.id === l.user_id)?.name || "Utenza",
        note: l.note,
        date: l.date,
      }))
      .sort((a, b) => b.date.localeCompare(a.date));

    // Per default solo le note dell'ultima settimana; le più vecchie si mostrano su richiesta.
    const noteCutoff = addDaysKey(-7);
    const recentNotes = noteRows.filter((r) => r.date >= noteCutoff);
    const shownNotes = showOldNotes ? noteRows : recentNotes;
    const hiddenNotes = noteRows.length - recentNotes.length;

    return (
      <>
        {isAdmin && (
          <div className="stack">
            {!noticeOpen ? (
              <button className="btn" type="button" onClick={() => setNoticeOpen(true)}>
                Invia avviso a tutte le associazioni
              </button>
            ) : (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void publishNotice();
                }}
              >
                <label className="lb" htmlFor="notice-msg">
                  Avviso per tutte le associazioni
                </label>
                <textarea
                  id="notice-msg"
                  rows={6}
                  maxLength={3000}
                  autoFocus
                  value={noticeDraft}
                  placeholder="Es.: sabato uscita straordinaria alle 21: portare coperte e tè caldo."
                  onChange={(e) => setNoticeDraft(e.target.value)}
                />
                {noticeDraft.trim() ? (
                  <div className="notice">
                    <b>Anteprima</b>
                    <NoticeText text={noticeDraft} />
                  </div>
                ) : null}
                <div className="actions" style={{ padding: 0 }}>
                  <button
                    className="btn btn-primary btn-sm"
                    type="submit"
                    disabled={noticeBusy || !noticeDraft.trim()}
                  >
                    {noticeBusy ? "Pubblico…" : "Pubblica"}
                  </button>
                  <button
                    className="btn btn-sm"
                    type="button"
                    onClick={() => {
                      setNoticeOpen(false);
                      setNoticeDraft("");
                    }}
                  >
                    Annulla
                  </button>
                </div>
              </form>
            )}
            {noticesErr && (
              <p className="notice">
                Avvisi non disponibili: esegui la migrazione 0013_notices.sql sul database ({noticesErr}).
              </p>
            )}
          </div>
        )}

        <div className="stack" style={{ marginTop: isAdmin ? 12 : 0 }}>
          <p className="subhead">Note importanti ({shownNotes.length})</p>
          {!shownNotes.length ? (
            <p className="notice">Nessuna nota importante.</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr>
                    {["Associazione", "Utente", "Nota", "Data"].map((h) => (
                      <th
                        key={h}
                        style={{
                          textAlign: "left",
                          padding: "6px 8px",
                          borderBottom: "1px solid var(--line)",
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shownNotes.map((r) => (
                    <tr key={r.key}>
                      <td style={{ padding: "6px 8px", verticalAlign: "top" }}>{orgName(r.org ?? "", orgs)}</td>
                      <td style={{ padding: "6px 8px", verticalAlign: "top" }}>
                        <button
                          className="linkbtn"
                          type="button"
                          style={{ padding: 0, textAlign: "left" }}
                          onClick={() => select(r.kind, r.targetId, false)}
                        >
                          {r.user}
                        </button>
                      </td>
                      <td style={{ padding: "6px 8px", verticalAlign: "top", minWidth: 160 }}>{r.note}</td>
                      <td style={{ padding: "6px 8px", verticalAlign: "top", whiteSpace: "nowrap" }}>
                        {fmtDay(r.date)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {hiddenNotes > 0 || showOldNotes ? (
            <button className="linkbtn" type="button" onClick={() => setShowOldNotes((v) => !v)}>
              {showOldNotes
                ? "Nascondi le note più vecchie di una settimana"
                : `Mostra anche le note più vecchie (${hiddenNotes})`}
            </button>
          ) : null}
        </div>
      </>
    );
  }

  function panelBody(): ReactNode {
    if (loading) return <p className="notice">Caricamento dei dati…</p>;
    if (loadErr)
      return (
        <div className="stack">
          <p className="err">
            Impossibile caricare i dati essenziali da Supabase: {loadErr}
          </p>
          <button className="btn btn-primary" type="button" onClick={retryLoad}>
            Riprova
          </button>
        </div>
      );
    if (placing && creatingStop && draftPos) {
      return (
        <div className="stack" style={{ gap: 8, padding: 12, background: "#f8fafc", border: "1px solid #cbd5e1", borderRadius: 8, maxWidth: 300, margin: 12 }}>
          <label className="lb" style={{ fontSize: 12, margin: 0 }}>Nome della tappa</label>
          <input
            className="input"
            value={stopName}
            onChange={(e) => setStopName(e.target.value)}
            autoFocus
            style={{ width: "100%", padding: 6, fontSize: 13, border: "1px solid #cbd5e1", borderRadius: 4, boxSizing: "border-box" }}
          />
          <p className="pgtxt mono" style={{ fontSize: 11, margin: 4, color: "#64748b" }}>
            {draftPos.lat.toFixed(5)}, {draftPos.lng.toFixed(5)}
          </p>
          <div className="actions" style={{ padding: 0, display: "flex", gap: 6 }}>
            <button className="btn btn-sm" type="button" onClick={cancelCreateStop} style={{ flex: 1, fontSize: 12, padding: 6 }}>Annulla</button>
            <button
              className="btn btn-primary btn-sm"
              type="button"
              disabled={!stopName.trim()}
              onClick={doCreateStop}
              style={{ flex: 1, fontSize: 12, padding: 6, background: "#0f766e", border: "none", color: "#fff" }}
            >
              Crea tappa
            </button>
          </div>
        </div>
      );
    }
    if (placing && creatingStop) {
      // Coordinamento: in attesa del tocco sulla mappa per posizionare la tappa.
      return (
        <div className="stack" style={{ gap: 8, padding: 12 }}>
          <p className="notice">Tocca la mappa nel punto in cui vuoi creare la tappa.</p>
          <button className="btn btn-sm" type="button" onClick={cancelCreateStop}>
            Annulla
          </button>
        </div>
      );
    }
    if (placing) {
      // Associazione: popup "Proponi utente" che crea tappa in stops (stato pending)
      if (!draftPos) return null;
      return (
        <ProposeStopForm
            organization_id={myOrg ?? ""}
            initialLat={draftPos.lat}
            initialLng={draftPos.lng}
            onSuccess={async (stopId, _stopName, _userName, lat, lng) => {
              cancelPropose();
              // La tappa (pending) e l'utente sono stati creati dal form direttamente
              // su Supabase: li ricarichiamo nello stato, altrimenti la scheda
              // tappa non troverebbe nulla da mostrare.
              try {
                const sb = supabase();
                const [st, us] = await Promise.all([
                  sb.from("stops").select("*").eq("id", stopId).maybeSingle(),
                  sb.from("service_users").select("*").eq("stop_id", stopId),
                ]);
                if (st.error) throw st.error;
                if (us.error) throw us.error;
                if (st.data) {
                  setStops((prev) => [...prev.filter((x) => x.id !== stopId), st.data as Stop]);
                }
                const rows = ((us.data || []) as ServiceUser[]).filter((r) => r.active !== false);
                if (rows.length) {
                  setUsers((prev) => [...prev.filter((x) => !rows.some((r) => r.id === x.id)), ...rows]);
                }
              } catch (e) {
                toast("Tappa creata, ma non riesco a ricaricarla: " + errMsg(e));
              }
              // Apre la classica scheda tappa con l'utente appena creato
              setSelected({ kind: "stop", id: stopId });
              setFocus({ lat, lng, n: Date.now() });
            }}
            onClose={cancelPropose}
          />
      );
    }
    if (selected) {
      if (selected.kind === "user") {
        const u =
          users.find((x) => x.id === selected.id) ||
          suspendedUsers.find((x) => x.id === selected.id) ||
          deletedUsers.find((x) => x.id === selected.id);
        if (u) {
          return (
            <Popup
              title={u.name}
              titleExtra={
                <span className={`tag ${tonightLog(u.id) ? "tag-done" : "tag-todo"}`}>
                  {ST_LABEL[tonightLog(u.id) ? "done" : "todo"]}
                </span>
              }
              onClose={closeUserCard}
            >
              <UserDetail
                key={u.id}
                user={u}
                isAdmin={isAdmin}
                status={tonightLog(u.id) ? "done" : "todo"}
                tonight={tonightLog(u.id) ?? null}
                outingTitle={
                  serviceKey === today()
                    ? "Esito di stasera"
                    : `Esito dell'uscita: ${fmtDay(serviceKey)}`
                }
                past={logs
                  .filter((l) => l.user_id === u.id && l.date !== serviceKey)
                  .sort((a, b) => b.date.localeCompare(a.date))}
                canRecord={canWriteOutings}
                canEditData={isAdmin || (isActiveOrg && !!myOrg && u.created_by_org === myOrg)}
                myOrg={myOrg}
                orgs={orgs}
                readOnlyMsg={
                  romeHour() < SHIFT_SWITCH_HOUR
                    ? activeDuty
                      ? `Fino alle ${SHIFT_SWITCH_HOUR}:00 scrivono il Coordinamento e ${activeDuty.name} (uscita di ieri sera)${duty ? `; da quell'ora tocca a ${duty.name}` : ""}.`
                      : duty
                        ? `Dalle ${SHIFT_SWITCH_HOUR}:00 tocca a ${duty.name}; nel frattempo scrive solo il Coordinamento.`
                        : "Stasera non c'è un'uscita in calendario."
                    : activeDuty
                      ? `Stasera scrivono il Coordinamento e ${activeDuty.name}.`
                      : "Stasera non c'è un'uscita in calendario."
                }
                onSave={(v) => saveUserLog(u.id, v)}
                onSaveUserData={async (patch) => {
                  await saveUserData(u.id, { ...patch, note: patch.note || "" });
                }}
                onDirtyChange={(d) => { userDirtyRef.current = d; }}
                onSuspend={(note) => suspendUser(u, note)}
                onResume={() => restoreUserById(u)}
                onDelete={(note) => deleteUser(u, note)}
                onRestore={() => restoreUserById(u)}
                onBack={closeUserCard}
              />
            </Popup>
          );
        }
      } else if (selected.kind === "stop") {
      const s = stops.find((x) => x.id === selected.id);
      if (s) {
        const stopUsers = users.filter((u) => u.stop_id === s.id);
        const stopInactive = [...suspendedUsers, ...deletedUsers].filter((u) => u.stop_id === s.id);
        const isServed = stopServed(s);

        return (
          <Popup
            title={s.name}
            titleExtra={
              <>
                <span className={`badge badge-${s.status}`}>
                  {s.status === "active" ? "Attiva" : s.status === "suspended" ? "Sospesa" : s.status === "pending" ? "In attesa di validazione" : "Eliminata"}
                </span>
                {!isAdmin && (s.status === "active" || s.status === "pending") && (
                  <ServedBadge served={isServed} canReset={canResetServed} onReset={() => resetStopServed(s.id)} />
                )}
              </>
            }
            onClose={() => requestCloseStop(s.id)}
            noBackdrop
          >
            <StopDetail
              key={s.id}
              stop={s}
              users={stopUsers}
              orgs={orgs}
              isAdmin={isAdmin}
              canAddUser={isAdmin || isActiveOrg}
              myOrg={myOrg}
              inactiveUsers={stopInactive}
              canRestoreUsers={isAdmin || isActiveOrg}
              onRestoreUser={async (uid) => {
                const u = stopInactive.find((x) => x.id === uid);
                if (u) await restoreUserById(u);
              }}
              noFind={noFindCount.get(s.id) ?? 0}
              onOpenMap={(lat, lng, label) => openGoogleMaps(lat, lng, label)}
              onSaveStop={(patch) => saveStop(s.id, patch)}
              goods={stopLogs.find((x) => x.stop_id === s.id && x.date === serviceKey) ?? null}
              canEditGoods={isAdmin || isActiveOrg}
              onSaveGoods={(v) => saveStopGoods(s.id, v)}
              canMarkDeserted={
                isActiveOrg &&
                (s.status === "active" || s.status === "pending") &&
                !(isServed && stopUsers.every((u) => !!tonightLog(u.id)))
              }
              someFound={stopUsers.some((u) => tonightLog(u.id)?.found)}
              onMarkDeserted={() => markStopDeserted(s.id)}
              onSuspend={() => suspendStop(s.id)}
              onRestore={() => restoreStop(s.id)}
              onDelete={() => deleteStop(s.id)}
              onOpenUser={(uid) => { select("user", uid, false); setReturnStopId(s.id); }}
              onEditChange={onStopEditChange}
              onAddUser={async (v) => {
                if (!isAdmin && !isActiveOrg) {
                  throw new Error("Non hai diritti di scrittura in questo momento.");
                }
                const { data, error } = await supabase()
                  .from("service_users")
                  .insert({
                    name: v.name,
                    description: v.desc,
                    lat: s.lat,
                    lng: s.lng,
                    created_by_org: myOrgId(),
                    stop_id: s.id,
                    multiple: v.multiple,
                  })
                  .select()
                  .single();
                if (error) throw error;
                setUsers((prev) => [...prev, data as ServiceUser]);
                toast("Utente aggiunto alla tappa");
              }}
              onValidate={() => validateStop(s)}
            />
          </Popup>
        );
        }
      }
    }
    return (
      <>
        {tab === "calendario" ? (
          <CalendarView
            orgs={orgs}
            logs={logs}
            stopLogs={stopLogs}
            settings={settings}
            overrides={overrides}
            isAdmin={isAdmin}
            myOrg={myOrg}
            calAll={calAll}
            setCalAll={setCalAll}
            calMsg={calMsg}
            onSetOverride={setOverride}
            onSaveSettings={saveSettings}
            onApplyText={applyCalText}
          />
        ) : tab === "report" && isAdmin ? (
          <ReportView
            orgs={orgs}
            // Anche sospesi ed eliminati: i loro esiti restano nel report e
            // compariamo tutti nella scelta "Utente" (con lo stato tra parentesi).
            users={[...users, ...suspendedUsers, ...deletedUsers]}
            logs={logs}
            stops={stops}
            stopLogs={stopLogs}
            rep={rep}
            setRep={setRep}
          />
        ) : tab === "mine" && !isAdmin && myOrg ? (
          <OrgReport
            orgs={orgs}
            users={[...users, ...suspendedUsers, ...deletedUsers]}
            logs={logs}
            stops={stops}
            stopLogs={stopLogs}
            myOrg={myOrg}
          />
        ) : tab === "associazioni" && isAdmin ? (
          <AdminPanel
            profile={profile}
            orgs={orgs}
            setOrgs={setOrgs}
            profiles={profiles}
            setProfiles={setProfiles}
            onToast={toast}
          />
        ) : tab === "pulizia" && isAdmin ? (
          cleanupTabHTML()
        ) : tab === "validare" && isAdmin ? (
          validateTabHTML()
        ) : tab === "proposte" ? (
          propsTabHTML()
        ) : (
          listHTML()
        )}
      </>
    );
  }

  // --- legenda e layout ---
  const menuWide = isAdmin;
  // Conteggi allineati ai segnaposto sulla mappa (stessa regola di mapItems)
  const activeStops = stops.filter((s) => s.status === "active");
  const stopsDone = activeStops.filter((s) => stopServed(s)).length;
  const stopsEmpty = activeStops.filter(
    (s) => !stopServed(s) && !users.some((u) => u.stop_id === s.id)
  ).length;
  const stopsServing = activeStops.length - stopsDone - stopsEmpty;
  const stopsSusp = showSuspended ? stops.filter((s) => s.status === "suspended").length : 0;
  const stopsDel = showDeleted ? stops.filter((s) => s.status === "deleted").length : 0;
  // Tappe proposte in legenda solo se hanno il pin sulla mappa (flag "Tappe proposte" attivo).
  const propsPending = showStopProps ? pendingStops.length : 0;

  const legend =
    stopsServing + stopsDone + stopsEmpty + stopsSusp + stopsDel + propsPending > 0 ? (
      <ul className="legend">
        {stopsServing > 0 && (
          <li>
            <LegendPin color="#ef4444" glyph="plain" /> Tappe da servire <b>{stopsServing}</b>
          </li>
        )}
        {stopsDone > 0 && (
          <li>
            <LegendPin color="#10b981" glyph="plain" /> Tappe servite <b>{stopsDone}</b>
          </li>
        )}
        {stopsEmpty > 0 && (
          <li>
            <LegendPin color="#9ca3af" glyph="plain" /> Tappe vuote <b>{stopsEmpty}</b>
          </li>
        )}
        {stopsSusp > 0 && (
          <li>
            <LegendPin color="#f59e0b" glyph="slash" /> Tappe sospese <b>{stopsSusp}</b>
          </li>
        )}
        {stopsDel > 0 && (
          <li>
            <LegendPin color="#374151" glyph="cross" /> Tappe eliminate <b>{stopsDel}</b>
          </li>
        )}
        {propsPending > 0 && (
          <li>
            <LegendPin color="#7c3aed" glyph="prop" /> Tappe da validare <b>{propsPending}</b>
          </li>
        )}
      </ul>
    ) : null;

  return (
    <div className={menuWide ? "app app-wide" : "app"}>
      <header className="top">
        <div className="brand">
          <h1>Accoglienza Invernale</h1>
          <p className="mono">{fmtDay(today())}</p>
        </div>
        <div className="who">
          <label>Accesso come</label>
          <div className="duty" style={{ alignItems: "center" }}>
            <span className="dutyname" style={{ fontSize: "15px" }}>
              {profile.display_name || (myOrgId() ? orgName(myOrgId() ?? "", orgs) : "-")}
            </span>
            <button className="linkbtn" type="button" onClick={isActiveOrg ? openExit : signOut}>
              Esci
            </button>
          </div>
        </div>
      </header>

      {exitOpen ? (
        <Popup title="" onClose={() => (exitBusy ? undefined : setExitOpen(false))}>
          <div className="stack">
            {exitCount > 0 ? (
              <div className="stack" style={{ gap: 6 }}>
                <p style={{ margin: 0, fontWeight: 700 }}>
                  Vuoi inviare il report dell&apos;uscita del {fmtDay(serviceKey)} prima di uscire?
                </p>
                <p style={{ margin: 0, fontSize: "0.85em" }}>
                  Il report va inviato entro le ore {autoReportHour}:00. Se non lo invii tu, il sistema
                  provvederà all&apos;invio autonomo, anche se parziale.
                </p>
              </div>
            ) : (
              <p className="notice">
                Per l&apos;uscita del {fmtDay(serviceKey)} non risulta nessun esito registrato, quindi non
                c&apos;è un report da inviare.
              </p>
            )}
                        {exitCount > 0 ? (
              <div>
                <label className="lb" htmlFor="exit-captain">
                  Caposquadra (compare nel report)
                </label>
                <input
                  id="exit-captain"
                  type="text"
                  maxLength={80}
                  value={captain}
                  onChange={(e) => setCaptain(e.target.value)}
                  disabled={exitBusy}
                />
              </div>
            ) : null}
            {exitError ? (
              <p className="notice" style={{ color: "var(--danger)" }}>
                {exitError} Puoi riprovare, scaricare il file oppure uscire senza inviare.
              </p>
            ) : null}

            <div className="stack" style={{ gap: 8 }}>
              {exitCount > 0 ? (
                <>
                  <button className="btn btn-primary" type="button" onClick={sendReportAndExit} disabled={exitBusy}>
                    {exitBusy ? "Invio il report…" : "Invia report ed esci"}
                  </button>
                  {exitError ? (
                    <button className="btn" type="button" onClick={downloadOutingReport} disabled={exitBusy}>
                      Scarica il file
                    </button>
                  ) : null}
                </>
              ) : null}
              <button className={exitCount > 0 ? "btn" : "btn btn-primary"} type="button" onClick={signOut} disabled={exitBusy}>
                {exitCount > 0 ? "Esci senza inviare" : "Esci"}
              </button>
              <button className="btn" type="button" onClick={() => setExitOpen(false)} disabled={exitBusy}>
                Resta nell&apos;app
              </button>
            </div>
          </div>
        </Popup>
      ) : null}

      {backOpen ? (
        <Popup title="" onClose={() => setBackOpen(false)}>
          <div className="stack">
            <p style={{ margin: 0, fontWeight: 700 }}>Vuoi uscire dall&apos;app?</p>
            <p style={{ margin: 0, fontSize: "0.85em" }}>
              Hai premuto il tasto Indietro. Se resti, continui da dove eri.
            </p>
            <div className="stack" style={{ gap: 8 }}>
              <button className="btn btn-primary" type="button" onClick={() => setBackOpen(false)}>
                Resta nell&apos;app
              </button>
              <button
                className="btn"
                type="button"
                onClick={() => {
                  setBackOpen(false);
                  if (isActiveOrg) openExit();
                  else confirmBackLeave();
                }}
              >
                Esci
              </button>
            </div>
          </div>
        </Popup>
      ) : null}

      <MapView
        items={mapItems}
        selected={mapSelected}
        placing={placing}
        focusTo={focus}
        onSelect={select}
        onPlace={(lat, lng) => setDraftPos({ lat, lng })}
        onMove={onMapMove}
        draggableId={editingStopId}
        overlays={
          <>
            {!placing && (
              <div className="mapflags mapflags-bottomright" role="group" aria-label="Mostra tappe non attive">
                <label className="mapflag">
                  <input
                    type="checkbox"
                    checked={showStopProps}
                    onChange={(e) => setShowStopProps(e.target.checked)}
                  />
                  <span>Tappe da validare</span>
                </label>
                <label className="mapflag">
                  <input
                    type="checkbox"
                    checked={showSuspended}
                    onChange={(e) => setShowSuspended(e.target.checked)}
                  />
                  <span>Tappe sospese</span>
                </label>
                <label className="mapflag">
                  <input
                    type="checkbox"
                    checked={showDeleted}
                    onChange={(e) => setShowDeleted(e.target.checked)}
                  />
                  <span>Tappe eliminate</span>
                </label>
              </div>
            )}
            {placing && (
              <div className="hint">
                {creatingStop
                  ? "Tocca la mappa per posizionare la tappa."
                  : "Tocca la mappa per indicare dove dorme l'utente."}
              </div>
            )}
            {legend}
          </>
        }
      />

      <aside className="panel" id="panel" aria-live="polite">
        {/* Testata + barra dei tab sempre presenti, in tutti i tab e in tutti
            gli stati: la navigazione non sparisce mai. */}
        {headHTML()}
        {/* Navigazione + avvisi del coordinamento: il wrapper resta appeso
            (sticky) mentre il corpo del pannello scorre, così l'avviso
            permane visibile a schermo in ogni account fino alla rimozione. */}
        <div className="navsticky">
          {tabsHTML()}
        </div>
        {!!notices.length && tab === "proposte" && (
          <div
            className="broadcast"
            role="status"
            aria-label="Avvisi del coordinamento"
            style={isAdmin ? { position: "static", flexShrink: 0, maxHeight: "none", overflow: "visible" } : undefined}
          >
            {notices.map((n) => (
              <div className="broadcast-item" key={n.id}>
                <span className="broadcast-tag">Avviso</span>
                {isAdmin && editNoticeId === n.id ? (
                  <div className="stack" style={{ gap: 6, flex: 1 }}>
                    <textarea
                      rows={6}
                      maxLength={3000}
                      autoFocus
                      value={editNoticeText}
                      onChange={(e) => setEditNoticeText(e.target.value)}
                    />
                    <div className="actions" style={{ padding: 0, display: "flex", gap: 8 }}>
                      <button
                        className="btn btn-primary btn-sm"
                        type="button"
                        disabled={noticeBusy || !editNoticeText.trim()}
                        onClick={() => void saveNoticeEdit()}
                      >
                        {noticeBusy ? "Salvo…" : "Salva"}
                      </button>
                      <button
                        className="btn btn-sm"
                        type="button"
                        disabled={noticeBusy}
                        onClick={() => {
                          setEditNoticeId(null);
                          setEditNoticeText("");
                        }}
                      >
                        Annulla
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <NoticeText text={n.message} />
                    {isAdmin && (
                      <div style={{ display: "flex", gap: 14, marginTop: 6 }}>
                        <button
                          className="linkbtn"
                          type="button"
                          onClick={() => void removeNotice(n.id)}
                        >
                          Rimuovi
                        </button>
                        <button
                          className="linkbtn"
                          type="button"
                          onClick={() => {
                            setEditNoticeId(n.id);
                            setEditNoticeText(n.message);
                          }}
                        >
                          Modifica
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {!loading && !loadErr && loadWarn.length > 0 && (
          <div className="notice" role="alert">
            Alcuni dati non sono stati caricati ({loadWarn.join(" · ")}): l&apos;app funziona, ma
            elenchi e report potrebbero essere incompleti.{" "}
            <button className="linkbtn" type="button" onClick={retryLoad}>
              Riprova
            </button>
          </div>
        )}
        {panelBody()}
        <div className="foot">
          <p>Dati salvati su Supabase · mappa © OpenStreetMap contributors</p>
        </div>
      </aside>

      {/* Briefing d'accesso (solo associazioni): avvisi non ancora letti e,
          il giorno della propria uscita, sommario della sera prima con note
          evidenziate. Si ripresenta a ogni refresh finché è il turno dell'associazione;
          gli avvisi già letti non tornano. */}
      {briefOpen && (
        <Popup
          title="Aggiornamenti"
          onClose={closeBrief}
          wide
        >
          {briefUnseen.length > 0 && (
            <section className="brief-sec">
              <p className="subhead">Avvisi del coordinamento</p>
              {briefUnseen.map((n) => (
                <div key={n.id} className="brief-avviso">
                  <NoticeText text={n.message} />
                </div>
              ))}
            </section>
          )}
          {myTurnToday && (
            <section className="brief-sec">
              <p className="subhead">Uscita della sera {fmtDay(yKey)}</p>
              <p className="signed">
                {dutyYesterday
                  ? `Ieri era in uscita ${dutyYesterday.name}.`
                  : "Ieri non risultava un'uscita in calendario."}{" "}
                Tappe attive: <b>{stops.filter((s) => s.status === "active").length}</b> ·
                Utenti attivi: <b>{users.filter((u) => stops.find((s) => s.id === u.stop_id)?.status === "active").length}</b> · esiti registrati:{" "}
                <b>{yLogs.length}</b> · trovati: <b>{yFound}</b> · non trovati:{" "}
                <b>{yLogs.filter((l) => !l.found).length}</b>
                {yWithNotes ? ` · note per le prossime uscite: ${yWithNotes}` : ""}.
              </p>
              {!yLogs.length && <p className="notice">Ieri non è stato registrato alcun esito.</p>}
              {/* Nell'elenco citiamo per nome SOLO le utenze con il campo «Note per
                  la prossima uscita» compilato (in evidenza): le altre restano
                  conteggiate solo nelle statistiche qui sopra. */}
              {yWithNotes > 0 ? (
                <ul className="list brief-list">
                  {yLogs
                    .filter((l) => (l.note || "").trim())
                    .sort((a, b) => Number(b.found) - Number(a.found))
                    .map((l) => {
                      const name = users.find((x) => x.id === l.user_id)?.name || "Utenza";
                      return (
                        <li key={l.user_id}>
                          <div className="row" style={{ cursor: "default" }}>
                            <span className={`dot st-${l.found ? "done" : "missing"}`} />
                            <span className="rowmain">
                              <span className="rowname">{name}</span>
                              <span className="rowdesc">
                                {l.found ? "Trovato" : "Non trovato"}
                                {l.provided?.length ? ` · fornito: ${l.provided.join(", ")}` : ""}
                                {l.requested ? ` · richiesto: ${l.requested}` : ""}
                              </span>
                              <span className="brief-note">
                                Note per la prossima uscita: {l.note}
                              </span>
                            </span>
                          </div>
                        </li>
                      );
                    })}
                </ul>
              ) : (
                !!yLogs.length && (
                  <p className="notice">
                    Ieri nessuna nota importante riportata.
                  </p>
                )
              )}
              {yWithNotes > 0 && (
                <p className="mono brief-hint">Le note restano in storia fino a cancellazione.</p>
              )}
            </section>
          )}
          <div className="actions" style={{ padding: 0 }}>
            {myTurnToday && (
              <button
                className="btn"
                type="button"
                onClick={downloadBriefXlsx}
                disabled={busyBriefXlsx || !yLogs.length}
              >
                {!yLogs.length
                  ? "Nessun esito ieri da scaricare"
                  : busyBriefXlsx ? "Genero…" : "Scarica report ieri in Excel (.xlsx)"}
              </button>
            )}
          </div>
        </Popup>
      )}

      {purgeNoticeOpen ? (
        <Popup title="Fine stagione: cancellazione dei dati" onClose={() => setPurgeClosed(true)}>
          <div className="stack">
            <p style={{ margin: 0, fontWeight: 700 }}>
              {purgeAllowed
                ? `Le uscite sono terminate il ${fmtDay(SEASON_END)}: vuoi cancellare ora i dati degli utenti?`
                : `Il servizio termina il ${fmtDay(SEASON_END)}: tra ${purgeDaysLeft} ${purgeDaysLeft === 1 ? "giorno" : "giorni"} i dati degli utenti vanno cancellati.`}
            </p>
            <p style={{ margin: 0, fontSize: "0.9em" }}>
              Se non cancelli tu, la cancellazione avverrà in automatico il{" "}
              <b>{fmtDay(PURGE_AUTO_DATE)}</b>.
            </p>
            <div className="stack" style={{ gap: 6, fontSize: "0.9em" }}>
              <p style={{ margin: 0 }}>
                <b>Verranno cancellati</b>: utenti (nickname, descrizione, posizione, note) ed esiti
                serali.
              </p>
              <p style={{ margin: 0 }}>
                <b>Resteranno</b>: le tappe, i beni forniti per tappa e uno storico statistico
                anonimo (utenti trovati per tappa e serata, cosa è stato fornito).
              </p>
              <p style={{ margin: 0 }}>
                Prima di procedere scarica dal tab Report i file che ti servono e avvisa le
                associazioni. La cancellazione è definitiva e non si può annullare.
              </p>
            </div>
            {purgeAllowed && purgeStep === "info" ? (
              <div className="actions" style={{ padding: 0, display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  className="btn btn-danger"
                  type="button"
                  onClick={() => {
                    setPurgeStep("confirm");
                    setPurgeText("");
                    setPurgeErr("");
                  }}
                >
                  Cancella i dati della stagione…
                </button>
                <button className="btn" type="button" onClick={() => setPurgeClosed(true)}>
                  Più tardi
                </button>
              </div>
            ) : null}
            {purgeAllowed && purgeStep === "confirm" ? (
              <div className="stack" style={{ gap: 8 }}>
                <label className="lb" htmlFor="purge-confirm">
                  Per confermare scrivi <b>CANCELLA</b>
                </label>
                <input
                  id="purge-confirm"
                  type="text"
                  autoComplete="off"
                  value={purgeText}
                  onChange={(e) => setPurgeText(e.target.value)}
                />
                {purgeErr ? (
                  <p className="notice" style={{ color: "var(--danger)" }}>
                    {purgeErr}
                  </p>
                ) : null}
                <div className="actions" style={{ padding: 0, display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    className="btn btn-danger"
                    type="button"
                    onClick={runPurge}
                    disabled={purgeBusy || purgeText.trim() !== "CANCELLA"}
                  >
                    {purgeBusy ? "Cancello…" : "Cancella definitivamente"}
                  </button>
                  <button className="btn" type="button" onClick={() => setPurgeStep("info")} disabled={purgeBusy}>
                    Annulla
                  </button>
                </div>
              </div>
            ) : null}
            {!purgeAllowed ? (
              <div className="actions" style={{ padding: 0 }}>
                <button className="btn" type="button" onClick={() => setPurgeClosed(true)}>
                  Ho capito
                </button>
              </div>
            ) : null}
          </div>
        </Popup>
      ) : null}

      {closeStopAsk ? (
        <Popup title="" onClose={() => setCloseStopAsk(null)}>
          <div className="stack">
            <p style={{ margin: 0, fontWeight: 700 }}>
              {closeStopAsk.n === 1
                ? "1 utente di questa tappa non ha un esito."
                : `${closeStopAsk.n} utenti di questa tappa non hanno un esito.`}
            </p>
            <p style={{ margin: 0, fontSize: "0.85em" }}>
              Gli utenti per i quali non è stato registrato nessun servizio verranno segnati come non trovati. Potrai correggere l&apos;esito di ogni utente fino alle {SHIFT_SWITCH_HOUR}:00.
            </p>
            <div className="stack" style={{ gap: 8 }}>
              <button
                className="btn btn-primary"
                type="button"
                onClick={async () => {
                  const sid = closeStopAsk.sid;
                  setCloseStopAsk(null);
                  await markStopDeserted(sid);
                  back();
                }}
              >
                Registra come non trovati
              </button>
              <button className="btn" type="button" onClick={() => setCloseStopAsk(null)}>
                Resta nella tappa
              </button>
            </div>
          </div>
        </Popup>
      ) : null}

      {toastMsg && (
        <div className="toast" role="status">
          {toastMsg}
        </div>
      )}
    </div>
  );
}