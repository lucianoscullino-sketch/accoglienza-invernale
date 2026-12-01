"use client";

// Tab "Report" (solo coordinamento): filtri e generazione del report (CSV o
// Excel). Gli esiti non si mostrano a video: i filtri servono solo a scegliere
// cosa includere nel report generato. Tappe attive sempre; in attesa, sospese ed
// eliminate solo se accesi i relativi flag.

import { useMemo, useRef, useState } from "react";
import type { DailyLog, Org, ServiceUser, Stop, StopLog } from "@/lib/types";
import { allRecs, csvOf, filterRange, reportTable } from "@/lib/report";
import { downloadExcel, reportFileName } from "@/lib/excel";
import { addDaysKey, today } from "@/lib/format";
import PanelHeader from "@/components/PanelHeader";

export default function ReportView({
  orgs,
  users,
  logs,
  stops,
  stopLogs,
  rep,
  setRep,
}: {
  orgs: Org[];
  users: ServiceUser[];
  logs: DailyLog[];
  stops: Stop[];
  stopLogs: StopLog[];
  rep: { from: string; to: string };
  setRep: React.Dispatch<React.SetStateAction<{ from: string; to: string }>>;
}) {
  const [copied, setCopied] = useState(false);
  const [fallback, setFallback] = useState("");
  const [busyXlsx, setBusyXlsx] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  // Filtri aggiuntivi sul periodo: giorno singolo, associazione, tappa, utente.
  const [fDay, setFDay] = useState("");
  const [fOrg, setFOrg] = useState("");
  const [fStop, setFStop] = useState("");
  const [fUser, setFUser] = useState("");
  // Flag sulle tappe: per default il report esclude quelle in attesa, sospese ed eliminate.
  const [repIncPend, setRepIncPend] = useState(false);
  const [repIncSuspStop, setRepIncSuspStop] = useState(false);
  const [repIncDelStop, setRepIncDelStop] = useState(false);

  const stOf = (u: ServiceUser) => (u.deleted ? "eliminato" : !u.active ? "sospeso" : "");
  // Nome visualizzato per ogni utenza: stato tra parentesi solo se non attiva.
  const uidOf = useMemo(() => {
    const m = new Map<string, string>();
    users.forEach((u) => m.set(u.id, u.name + (stOf(u) ? ` (${stOf(u)})` : "")));
    return m;
  }, [users]);

  // Una tappa è inclusa se è attiva (o se l'esito non ha tappa) oppure se è acceso il flag del suo stato.
  const stopStatus = useMemo(() => new Map(stops.map((s) => [s.id, s.status])), [stops]);
  const stopVisible = useMemo(
    () =>
      (id?: string | null): boolean => {
        const st = id ? stopStatus.get(id) : undefined;
        if (!st || st === "active") return true;
        if (st === "pending") return repIncPend;
        if (st === "suspended") return repIncSuspStop;
        return repIncDelStop;
      },
    [stopStatus, repIncPend, repIncSuspStop, repIncDelStop]
  );

  // Filtro Tappe: gli esiti si legano alla tappa fissata al momento dell'esito.
  // Con una tappa scelta, il filtro Utente mostra solo gli utenti di quella tappa.
  const stopsSorted = useMemo(
    () => [...stops].filter((s) => stopVisible(s.id)).sort((a, b) => a.name.localeCompare(b.name)),
    [stops, stopVisible]
  );
  const stopLabel = (s: Stop) =>
    s.name + (s.status === "active" ? "" : s.status === "pending" ? " (in attesa)" : s.status === "suspended" ? " (sospesa)" : " (eliminata)");
  const userStop = useMemo(() => new Map(users.map((u) => [u.id, u.stop_id])), [users]);
  const selectableUsers = useMemo(
    () => users.filter((u) => (!fStop || u.stop_id === fStop) && stopVisible(u.stop_id)),
    [users, fStop, stopVisible]
  );

  const recs = useMemo(() => allRecs(users, logs), [users, logs]);
  const ranged = useMemo(() => filterRange(recs, rep.from, rep.to), [recs, rep.from, rep.to]);

  // Spegnendo un flag, la tappa (e l'utente) scelti che non sono più visibili si annullano.
  function toggleStopFlag(status: "pending" | "suspended" | "deleted", on: boolean) {
    if (status === "pending") setRepIncPend(on);
    else if (status === "suspended") setRepIncSuspStop(on);
    else setRepIncDelStop(on);
    if (!on) {
      if (fStop && stopStatus.get(fStop) === status) setFStop("");
      if (fUser && stopStatus.get(userStop.get(fUser) ?? "") === status) setFUser("");
    }
  }

  const rows = useMemo(
    () =>
      ranged.filter(
        (r) =>
          (!fDay || r.date === fDay) &&
          (!fOrg || r.org === fOrg) &&
          (!fStop || r.stop === fStop) &&
          (!fUser || r.uid === fUser) &&
          stopVisible(r.stop)
      ),
    [ranged, fDay, fOrg, fStop, fUser, stopVisible]
  );
  const filtersOn = !!(fDay || fOrg || fStop || fUser || repIncPend || repIncSuspStop || repIncDelStop);

  // Beni forniti alle tappe (log su base tappa), con gli stessi filtri di periodo,
  // giorno, associazione e tappa. Non dipendono dagli utenti: si sommano a parte.
  const stopLogsF = useMemo(
    () =>
      stopLogs.filter(
        (g) =>
          g.date >= rep.from &&
          g.date <= rep.to &&
          (!fDay || g.date === fDay) &&
          (!fOrg || (fOrg === "admin" ? !g.org_id : g.org_id === fOrg)) &&
          (!fStop || g.stop_id === fStop) &&
          stopVisible(g.stop_id)
      ),
    [stopLogs, rep.from, rep.to, fDay, fOrg, fStop, stopVisible]
  );

  // Righe che conterrà il report generato con i filtri attuali.
  const exportCount = useMemo(
    () => reportTable(rows, orgs, stops, stopLogsF, { extras: !fUser }).length,
    [rows, orgs, stops, stopLogsF, fUser]
  );

  async function copyCsv() {
    const csv = csvOf(rows, orgs, stops, stopLogsF, { extras: !fUser });
    try {
      await navigator.clipboard.writeText(csv);
      setCopied(true);
      setFallback("");
      setTimeout(() => setCopied(false), 3200);
    } catch {
      setFallback(csv);
    }
  }

  async function downloadXlsx() {
    setBusyXlsx(true);
    try {
      await downloadExcel(rows, orgs, "Report", reportFileName("report_accoglienza", rep.to), stops, stopLogsF, {
        extras: !fUser,
      });
    } finally {
      setBusyXlsx(false);
    }
  }

  function preset(days: number | "all") {
    if (days === "all") {
      const ds = recs.map((r) => r.date).sort();
      setRep({ from: ds[0] || today(), to: today() });
    } else {
      setRep({ from: addDaysKey(-(days - 1)), to: today() });
    }
  }

  return (
    <div className="detail stack">
      <PanelHeader title="Report" subtitle="Riservato al coordinamento" />
      <div className="rep-range">
        <div>
          <label className="lb" htmlFor="r-from">
            Dal
          </label>
          <input
            id="r-from"
            type="date"
            value={rep.from}
            onChange={(e) => setRep((s) => ({ ...s, from: e.target.value }))}
          />
        </div>
        <div>
          <label className="lb" htmlFor="r-to">
            Al
          </label>
          <input
            id="r-to"
            type="date"
            value={rep.to}
            onChange={(e) => setRep((s) => ({ ...s, to: e.target.value }))}
          />
        </div>
      </div>
      <div className="actions" style={{ padding: 0 }}>
        <button className="btn btn-sm" type="button" onClick={() => preset(7)}>
          Ultimi 7 giorni
        </button>
        <button className="btn btn-sm" type="button" onClick={() => preset(30)}>
          Ultimi 30 giorni
        </button>
        <button className="btn btn-sm" type="button" onClick={() => preset("all")}>
          Tutto
        </button>
      </div>

      <div className="stack">
        <h3>Filtri</h3>
        <div>
          <label className="lb" htmlFor="f-day">
            Giorno singolo
          </label>
          <input
            id="f-day"
            type="date"
            value={fDay}
            onChange={(e) => {
              const v = e.target.value;
              setFDay(v);
              if (v && (v < rep.from || v > rep.to)) setRep({ from: v <= rep.from ? v : rep.from, to: v >= rep.to ? v : rep.to });
            }}
          />
        </div>
        <div>
          <label className="lb" htmlFor="f-org">
            Associazione
          </label>
          <select id="f-org" value={fOrg} onChange={(e) => setFOrg(e.target.value)}>
            <option value="">Tutte le associazioni</option>
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
            <option value="admin">Coordinamento</option>
          </select>
        </div>
        <div>
          <label className="lb" htmlFor="f-stop">
            Tappa
          </label>
          <select
            id="f-stop"
            value={fStop}
            onChange={(e) => {
              const v = e.target.value;
              setFStop(v);
              // Se l'utente scelto non è in questa tappa, si annulla la selezione.
              if (v && fUser && userStop.get(fUser) !== v) setFUser("");
            }}
          >
            <option value="">Tutte le tappe</option>
            {stopsSorted.map((s) => (
              <option key={s.id} value={s.id}>
                {stopLabel(s)}
              </option>
            ))}
          </select>
        </div>
        <div className="actions" style={{ padding: 0 }} role="group" aria-label="Includi nel report le tappe non attive">
          {(
            [
              { st: "pending", label: "Tappe da validare", on: repIncPend },
              { st: "suspended", label: "Tappe sospese", on: repIncSuspStop },
              { st: "deleted", label: "Tappe eliminate", on: repIncDelStop },
            ] as const
          ).map((f) => (
            <label className="mapflag" key={f.st}>
              <input
                type="checkbox"
                checked={f.on}
                onChange={(e) => toggleStopFlag(f.st, e.target.checked)}
              />
              <span>
                {f.label} ({stops.filter((s) => s.status === f.st).length})
              </span>
            </label>
          ))}
        </div>
        <div>
          <label className="lb" htmlFor="f-user">
            Utente
          </label>
          <select id="f-user" value={fUser} onChange={(e) => setFUser(e.target.value)}>
            <option value="">Tutti gli utenti</option>
            {selectableUsers.map((u) => (
              <option key={u.id} value={u.id}>
                {uidOf.get(u.id) || u.name}
              </option>
            ))}
          </select>
        </div>
        {filtersOn ? (
          <button
            className="btn btn-sm"
            type="button"
            onClick={() => {
              setFDay("");
              setFOrg("");
              setFStop("");
              setFUser("");
              setRepIncPend(false);
              setRepIncSuspStop(false);
              setRepIncDelStop(false);
            }}
          >
            Azzera filtri
          </button>
        ) : null}
      </div>

      <div className="stack" ref={boxRef}>
        <h3>Genera report</h3>
        <p className="notice">
          {exportCount
            ? `Il report contiene ${exportCount} ${exportCount === 1 ? "riga" : "righe"}.`
            : "Nessuna uscita registrata con i filtri scelti."}{" "}
          Il testo CSV si incolla in Excel o Fogli Google;
          il file Excel si scarica direttamente nel browser.
        </p>
        <button className="btn btn-primary" type="button" onClick={copyCsv} disabled={!exportCount}>
          {copied ? "Copiato!" : "Copia report in CSV"}
        </button>
        <button className="btn" type="button" onClick={downloadXlsx} disabled={busyXlsx || !exportCount}>
          {busyXlsx ? "Genero…" : "Scarica report in Excel (.xlsx)"}
        </button>
        {fallback ? (
          <div>
            <label className="lb" htmlFor="csvta">
              Copia il testo e incollalo in un foglio di calcolo
            </label>
            <textarea id="csvta" rows={6} readOnly value={fallback} />
          </div>
        ) : null}
      </div>
    </div>
  );
}