"use client";

import { useState, useEffect } from "react";
import type { Org, ServiceUser, Stop, StopLog } from "@/lib/types";
import { orgName } from "@/lib/format";

interface StopDetailProps {
  stop: Stop;
  users: ServiceUser[];
  orgs: Org[];
  isAdmin: boolean;
  canAddUser: boolean;
  myOrg: string | null;
  inactiveUsers?: ServiceUser[];
  // Uscite consecutive senza utenti trovati (promemoria per il coordinamento, 0 = nessuno).
  noFind?: number;
  onOpenMap: (lat: number, lng: number, label: string) => void;
  onSaveStop: (patch: { name: string; lat: number; lng: number; note: string }) => Promise<void>;
  // Beni forniti alla tappa nel giorno di servizio corrente (log su base tappa).
  goods?: StopLog | null;
  canEditGoods?: boolean;
  onSaveGoods?: (v: { sacchi_a_pelo: number; coperte: number }) => Promise<void>;
  canRestoreUsers?: boolean;
  onRestoreUser?: (userId: string) => Promise<void>;
  canMarkDeserted?: boolean;
  someFound?: boolean;
  onMarkDeserted?: () => Promise<void>;
  onSuspend: (note: string) => Promise<void>;
  onRestore: () => Promise<void>;
  onDelete: (note: string) => Promise<void>;
  onAddUser?: (values: { name: string; desc: string; multiple: boolean }) => Promise<void>;
  onOpenUser?: (userId: string) => void;
  onEditChange?: (editing: boolean) => void;
  onValidate?: () => Promise<void>;
}

export default function StopDetail({
  stop,
  users,
  orgs,
  isAdmin,
  canAddUser,
  myOrg,
  onOpenMap,
  goods = null,
  canEditGoods = false,
  onSaveGoods,
  canRestoreUsers = false,
  onRestoreUser,
  canMarkDeserted = false,
  someFound = false,
  onMarkDeserted,
  onSaveStop,
  onSuspend,
  onRestore,
  onDelete,
  onAddUser,
  onOpenUser,
  onEditChange,
  onValidate,
  inactiveUsers = [],
  noFind = 0,
}: StopDetailProps) {
  const [busy, setBusy] = useState<"" | "susp" | "rest" | "del" | "save" | "add" | "val" | "des">("");
  const [confirm, setConfirm] = useState(false);
  const [edit, setEdit] = useState(false);
  const [actionType, setActionType] = useState<"susp" | "del" | "val" | null>(null);
  const [edName, setEdName] = useState(stop.name);
  const [edLat, setEdLat] = useState(String(stop.lat));
  const [edLng, setEdLng] = useState(String(stop.lng));
  const [edNote, setEdNote] = useState(stop.note || "");
  const [editErr, setEditErr] = useState("");
  const [addUserMulti, setAddUserMulti] = useState(false);
  const [saccoChecked, setSaccoChecked] = useState((goods?.sacchi_a_pelo ?? 0) > 0);
  const [copertaChecked, setCopertaChecked] = useState((goods?.coperte ?? 0) > 0);
  const [saccoQty, setSaccoQty] = useState(goods?.sacchi_a_pelo ? String(goods.sacchi_a_pelo) : "");
  const [copertaQty, setCopertaQty] = useState(goods?.coperte ? String(goods.coperte) : "");
  const [savingGoods, setSavingGoods] = useState(false);

  // Riallinea i campi al log del giorno (cambio turno = riga nuova = campi vuoti).
  const gSacchi = goods?.sacchi_a_pelo ?? 0;
  const gCoperte = goods?.coperte ?? 0;
  useEffect(() => {
    setSaccoChecked(gSacchi > 0);
    setSaccoQty(gSacchi ? String(gSacchi) : "");
    setCopertaChecked(gCoperte > 0);
    setCopertaQty(gCoperte ? String(gCoperte) : "");
  }, [gSacchi, gCoperte, stop.id]);

  async function saveStopSection() {
    setSavingGoods(true);
    try {
      if (edNote !== (stop.note || "")) {
        await onSaveStop({ name: stop.name, lat: stop.lat, lng: stop.lng, note: edNote });
      }
      if (canEditGoods && onSaveGoods) {
        await onSaveGoods({
          sacchi_a_pelo: saccoChecked ? Math.max(0, Math.floor(Number(saccoQty) || 0)) : 0,
          coperte: copertaChecked ? Math.max(0, Math.floor(Number(copertaQty) || 0)) : 0,
        });
      }
    } finally {
      setSavingGoods(false);
    }
  }

  // Sincronizza le coordinate quando la tappa viene spostata dal pin sulla mappa principale
  useEffect(() => {
    setEdLat(String(stop.lat));
    setEdLng(String(stop.lng));
  }, [stop.lat, stop.lng]);

  const [manageOpen, setManageOpen] = useState(false);
  const [addingUser, setAddingUser] = useState(false);
  const [addUserName, setAddUserName] = useState("");
  const [addUserDesc, setAddUserDesc] = useState("");
  const [addUserErr, setAddUserErr] = useState("");
  const canManage = isAdmin;

  async function doAddUser() {
    if (!onAddUser || !addUserName.trim()) return;
    setBusy("add");
    setAddUserErr("");
    try {
      await onAddUser({ name: addUserName.trim(), desc: addUserDesc.trim(), multiple: addUserMulti });
      setAddingUser(false);
      setAddUserName("");
      setAddUserDesc("");
      setAddUserMulti(false);
    } catch (e) {
      console.error("Errore add user:", e);
      setAddUserErr(e instanceof Error ? e.message : "Errore nella creazione");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="detail stack">
      <div className="actions" style={{ padding: 0, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {!isAdmin && stop.lat !== 0 && (
          <button className="btn btn-sm" type="button" onClick={() => onOpenMap(stop.lat, stop.lng, stop.name)}>
            Naviga con Maps
          </button>
        )}
        {canManage && !confirm && !edit && (
          <button className="btn btn-sm" type="button" onClick={() => setManageOpen((v) => !v)}>
            Gestisci tappa
          </button>
        )}
        {canAddUser && !confirm && !edit && (
          <button
            className="btn btn-sm"
            type="button"
            onClick={() => { setAddingUser(true); setAddUserErr(""); }}
            style={{ background: "#0f766e", color: "#fff", border: "none" }}
          >
            Aggiungi utente
          </button>
        )}
        {canMarkDeserted && !confirm && !edit ? (
          <button
            className="btn btn-sm"
            type="button"
            disabled={busy === "des"}
            onClick={() => {
              if (
                !window.confirm(
                  someFound
                    ? "Chiudere la tappa? Gli utenti senza esito verranno registrati come non trovati."
                    : "Nessun utente trovato in questa tappa? Gli utenti senza esito verranno registrati come non trovati e la tappa risulterà servita."
                )
              )
                return;
              setBusy("des");
              (onMarkDeserted?.() ?? Promise.resolve()).finally(() => setBusy(""));
            }}
          >
            {busy === "des" ? "Registro…" : someFound ? "Chiudi tappa" : "Trovata deserta"}
          </button>
        ) : null}
        {canManage && (stop.status === "suspended" || stop.status === "deleted") && !confirm && !edit ? (
          <button
            className="btn btn-sm btn-ok"
            type="button"
            disabled={busy === "rest"}
            onClick={() => {
              setBusy("rest");
              onRestore().finally(() => setBusy(""));
            }}
          >
            {busy === "rest" ? "Ripristino…" : stop.status === "deleted" ? "Ripristina tappa" : "Riattiva tappa"}
          </button>
        ) : null}
      </div>

      {isAdmin && noFind > 0 ? (
        <p className="notice" style={{ color: "#b45309" }}>
          Nessun utente trovato in questa tappa nelle ultime {noFind} uscite visitate: valuta se
          sospenderla o eliminarla da &quot;Gestisci tappa&quot;.
        </p>
      ) : null}

      {canManage && !confirm && !edit && manageOpen ? (
        <div className="stack" style={{ gap: 6, padding: 8, border: "1px solid var(--line)", borderRadius: 8, marginTop: 4 }}>
          <button className="btn btn-sm" type="button" onClick={() => { setEdit(true); onEditChange?.(true); setManageOpen(false); }}>
            Modifica tappa
          </button>
          {stop.status === "pending" && (
            <button
              className="btn btn-sm btn-ok"
              type="button"
              disabled={busy === "val"}
              onClick={() => { setActionType("val"); setConfirm(true); }}
            >
              {busy === "val" ? "Valido…" : "Valida tappa"}
            </button>
          )}
          {stop.status !== "deleted" && (
            <button className="btn btn-sm btn-warning" type="button" disabled={busy === "susp" || busy === "del"} onClick={() => setConfirm(true)}>
              {stop.status === "suspended" ? "Elimina tappa" : "Sospendi/Elimina tappa"}
            </button>
          )}
        </div>
      ) : null}

      {addingUser && canAddUser && onAddUser ? (
        <div className="stack" style={{ gap: 8, marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
          <h4 className="pgtxt" style={{ margin: 0 }}>Nuovo utente in questa tappa</h4>
          {inactiveUsers.length > 0 ? (
            <p className="notice">
              Questa tappa ha {inactiveUsers.length} utenti rimossi: controlla l&apos;elenco prima di crearne uno nuovo.
            </p>
          ) : null}
          <div>
            <label className="lb" htmlFor="add-user-name">Nome / nickname</label>
            <input id="add-user-name" value={addUserName} onChange={(e) => setAddUserName(e.target.value)} />
          </div>
          <div>
            <label className="lb" htmlFor="add-user-desc">Descrizione / dove dorme</label>
            <label className="check">
              <input type="checkbox" checked={addUserMulti} onChange={(e) => setAddUserMulti(e.target.checked)} />{" "}
              Utenti multipli (più persone insieme)
            </label>
            <textarea id="add-user-desc" rows={2} value={addUserDesc} onChange={(e) => setAddUserDesc(e.target.value)} />
          </div>
          {addUserErr ? <p className="notice" style={{ color: "var(--danger)" }}>{addUserErr}</p> : null}
          <div className="actions" style={{ padding: 0, display: "flex", gap: 8 }}>
            <button
              className="btn btn-primary btn-sm"
              type="button"
              disabled={busy === "add" || !addUserName.trim()}
              onClick={doAddUser}
            >
              {busy === "add" ? "Creo…" : "Crea utente"}
            </button>
            <button className="btn btn-sm" type="button" onClick={() => { setAddingUser(false); setAddUserErr(""); setAddUserName(""); setAddUserDesc(""); }}>
              Annulla
            </button>
          </div>
        </div>
      ) : null}

      {confirm && canManage ? (
        <div className="stack" style={{ gap: 6 }}>
          {actionType === "val" ? (
            <>
              <p className="notice">Confermi di validare questa tappa? Diventerà una tappa attiva.</p>
              <div className="actions" style={{ padding: 0 }}>
                <button
                  className="btn btn-sm btn-ok"
                  type="button"
                  disabled={busy === "val"}
                  onClick={() => {
                    setBusy("val");
                    onValidate?.().finally(() => { setBusy(""); setConfirm(false); setActionType(null); });
                  }}
                >
                  {busy === "val" ? "Valido…" : "Sì, valida"}
                </button>
                <button className="btn btn-sm" type="button" onClick={() => setConfirm(false)}>
                  Annulla
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="notice">
                {stop.status === "suspended"
                  ? "Vuoi eliminare questa tappa? Gli utenti assegnati restano collegati."
                  : "Vuoi sospendere o eliminare questa tappa? Gli utenti assegnati restano collegati."}              </p>
              <div className="actions" style={{ padding: 0 }}>
                {stop.status !== "suspended" && (
                  <button
                    className="btn btn-danger btn-sm"
                    type="button"
                    disabled={busy === "susp"}
                    onClick={() => {
                      setBusy("susp");
                      setActionType(null);
                      onSuspend("Sospesa dal coordinamento").finally(() => { setBusy(""); setConfirm(false); });
                    }}
                  >
                    {busy === "susp" ? "Sospendo…" : "Sospendi"}
                  </button>
                )}
                <button
                  className="btn btn-danger btn-sm"
                  type="button"
                  disabled={busy === "del"}
                  onClick={() => {
                    setBusy("del");
                    setActionType(null);
                    onDelete("Eliminata dal coordinamento").finally(() => { setBusy(""); setConfirm(false); });
                  }}
                >
                  {busy === "del" ? "Elimino…" : "Elimina"}
                </button>
                <button className="btn btn-sm" type="button" onClick={() => setConfirm(false)}>
                  Annulla
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      <div className="stack" style={{ gap: 8 }}>
        <h4 className="pgtxt" style={{ margin: "12px 0 4px" }}>Utenti assegnati ({users.length})</h4>
        {users.length === 0 ? (
          <p className="notice">Nessun utente assegnato a questa tappa.</p>
        ) : (
          <ul className="list" style={{ gap: 0 }}>
            {users.map((u) => (
              <li key={u.id} className="calrow" style={{ cursor: "pointer" }} onClick={() => onOpenUser?.(u.id)}>
                <span
                  className="caldate"
                  style={{
                    fontSize: 16,
                    fontWeight: 600,
                    textDecoration: "underline",
                    color: u.created_by_org === myOrg ? "#0f766e" : "#1e293b",
                    cursor: "pointer",
                  }}
                >
                  {u.name}
                  {u.multiple ? " (multipli)" : ""}
                </span>
                <span className="pgtxt">{u.description}</span>
              </li>
            ))}
          </ul>
        )}

        {(isAdmin || canRestoreUsers) && inactiveUsers.length > 0 && (
          <>
            <h4 className="pgtxt" style={{ margin: "12px 0 4px" }}>
              {isAdmin ? "Utenti sospesi o eliminati" : "Utenti rimossi dall'elenco"} ({inactiveUsers.length})
            </h4>
            <ul className="list" style={{ gap: 0 }}>
              {inactiveUsers.map((u) => (
                <li
                  key={u.id}
                  className="calrow"
                  style={isAdmin ? { cursor: "pointer" } : undefined}
                  onClick={isAdmin ? () => onOpenUser?.(u.id) : undefined}
                >
                  <span
                    className="caldate"
                    style={{ fontSize: 16, fontWeight: 600, color: "#6b7280", textDecoration: isAdmin ? "underline" : "none" }}
                  >
                    {u.name}
                  </span>
                  <span className="pgtxt">
                    {u.deleted ? "eliminato" : "sospeso"}
                    {isAdmin && u.suspension_note ? ` · ${u.suspension_note}` : ""}
                    {!isAdmin && u.description ? ` · ${u.description}` : ""}
                  </span>
                  {canRestoreUsers && onRestoreUser ? (
                    <button
                      className="btn btn-sm btn-ok"
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (window.confirm(`Ripristinare "${u.name}"? Tornerà attivo in questa tappa.`))
                          void onRestoreUser(u.id);
                      }}
                    >
                      Ripristina
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        )}

        <div style={{ width: "100%" }}>
            {/* === CAMPO NOTE (in alto, larghezza piena) === */}
            <div style={{ marginBottom: 12, border: "1px solid var(--line)", borderRadius: 6, padding: 12, background: "#f8fafc" }}>
              <label className="lb" style={{ display: "block", marginBottom: 6, fontSize: 13, fontWeight: 600 }}>
                Note sulla tappa
              </label>
              <textarea
                id="stop-note"
                rows={3}
                value={edNote}
                onChange={(e) => setEdNote(e.target.value)}
                placeholder="Aggiungi una nota alla tappa…"
                style={{
                  width: "100%",
                  border: "1px solid var(--line)",
                  borderRadius: 4,
                  padding: 6,
                  fontSize: 13,
                  boxSizing: "border-box",
                  resize: "vertical",
                }}
              />
            </div>

            {/* === RIGA SOTTO: tabella a sinistra, tasto Salva a destra === */}
            <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
              {/* Tabella beni a sinistra - occupa tutto lo spazio disponibile */}
              <div style={{
                flex: 1,
                border: "1px solid var(--line)",
                borderRadius: 6,
                background: "#f8fafc",
                padding: 8,
              }}>
                <h4 className="pgtxt" style={{ margin: "0 0 8px 0", fontSize: 14, fontWeight: 600 }}>
                  Beni forniti da consuntivare
                </h4>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr>
                      <th
                        style={{
                          textAlign: "left",
                          padding: "4px 6px",
                          borderBottom: "1px solid #cbd5e1",
                          fontSize: 12,
                          fontWeight: 600,
                          color: "#64748b",
                        }}
                      >
                        Bene
                      </th>
                      <th
                        style={{
                          textAlign: "center",
                          padding: "4px 6px",
                          borderBottom: "1px solid #cbd5e1",
                          fontSize: 12,
                          fontWeight: 600,
                          color: "#64748b",
                        }}
                      >
                        Sacco a pelo
                      </th>
                      <th
                        style={{
                          textAlign: "center",
                          padding: "4px 6px",
                          borderBottom: "1px solid #cbd5e1",
                          fontSize: 12,
                          fontWeight: 600,
                          color: "#64748b",
                        }}
                      >
                        Coperta
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {/* Riga spunte */}
                    <tr>
                      <td
                        style={{
                          padding: "4px 6px",
                          borderBottom: "1px solid #cbd5e1",
                          fontWeight: 600,
                          fontSize: 12,
                          color: "#334155",
                        }}
                      >
                        Fornito
                      </td>
                      <td style={{ textAlign: "center", padding: "4px 6px" }}>
                        <input
                          type="checkbox"
                          checked={saccoChecked}
                          disabled={!canEditGoods}
                          onChange={() => setSaccoChecked(!saccoChecked)}
                          style={{ width: 16, height: 16, cursor: "pointer" }}
                        />
                      </td>
                      <td style={{ textAlign: "center", padding: "4px 6px" }}>
                        <input
                          type="checkbox"
                          checked={copertaChecked}
                          disabled={!canEditGoods}
                          onChange={() => setCopertaChecked(!copertaChecked)}
                          style={{ width: 16, height: 16, cursor: "pointer" }}
                        />
                      </td>
                    </tr>

                    {/* Riga quantità (visibile/editabile solo se spunta selezionata) */}
                    <tr>
                      <td
                        style={{
                          padding: "4px 6px",
                          borderBottom: "1px solid #cbd5e1",
                          fontWeight: 600,
                          fontSize: 12,
                          color: "#334155",
                        }}
                      >
                        Quantità (N)
                      </td>
                      <td style={{ textAlign: "center", padding: "4px 6px" }}>
                        <input
                          type="number"
                          min="0"
                          disabled={!saccoChecked}
                          value={saccoQty}
                          onChange={(e) => setSaccoQty(e.target.value)}
                          placeholder="N"
                          style={{
                            width: "70px",
                            padding: "2px 4px",
                            border: "1px solid var(--line)",
                            borderRadius: 4,
                            fontSize: 13,
                            background: !saccoChecked ? "#e2e8f0" : "#ffffff",
                          }}
                        />
                      </td>
                      <td style={{ textAlign: "center", padding: "4px 6px" }}>
                        <input
                          type="number"
                          min="0"
                          disabled={!copertaChecked}
                          value={copertaQty}
                          onChange={(e) => setCopertaQty(e.target.value)}
                          placeholder="N"
                          style={{
                            width: "70px",
                            padding: "2px 4px",
                            border: "1px solid var(--line)",
                            borderRadius: 4,
                            fontSize: 13,
                            background: !copertaChecked ? "#e2e8f0" : "#ffffff",
                          }}
                        />
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Tasto Salva a destra, in basso */}
              <div style={{ marginTop: "auto", marginLeft: "auto" }}>
                <button
                  type="button"
                  onClick={saveStopSection}
                  disabled={savingGoods}
                  className="btn btn-primary btn-sm"
                >
                  {savingGoods ? "Salvo…" : "Salva"}
                </button>
              </div>
            </div>
          </div>

        {canManage && edit ? (
          <form className="stack" style={{ gap: 8 }} onSubmit={(e) => {
            e.preventDefault();
            setBusy("save");
            const n = Number(edLat);
            const g = Number(edLng);
            if (!Number.isFinite(n) || !Number.isFinite(g)) {
              setEditErr("Coordinate non valide");
              setBusy("");
              return;
            }
            onSaveStop({ name: edName, lat: n, lng: g, note: edNote }).finally(() => {
              setBusy("");
              setEdit(false);
              onEditChange?.(false);
            });
          }}>
            <div>
              <label className="lb" htmlFor="stop-edit-name">Nome tappa</label>
              <input id="stop-edit-name" value={edName} onChange={(e) => setEdName(e.target.value)} />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <div>
                <label className="lb" htmlFor="stop-edit-lat">Latitudine</label>
                <input id="stop-edit-lat" type="text" inputMode="decimal" value={edLat} onChange={(e) => setEdLat(e.target.value)} style={{ background: "#ffffff" }} />
              </div>
              <div>
                <label className="lb" htmlFor="stop-edit-lng">Longitudine</label>
                <input id="stop-edit-lng" type="text" inputMode="decimal" value={edLng} onChange={(e) => setEdLng(e.target.value)} style={{ background: "#ffffff" }} />
              </div>
            </div>
            <div>
              <label className="lb" htmlFor="stop-edit-note">Nota</label>
              <textarea id="stop-edit-note" rows={2} value={edNote} onChange={(e) => setEdNote(e.target.value)} />
            </div>
            {editErr ? <p className="notice" style={{ color: "var(--danger)" }}>{editErr}</p> : null}
            <div className="actions" style={{ padding: 0 }}>
              <button className="btn btn-primary btn-sm" type="submit" disabled={busy === "save"}>
                {busy === "save" ? "Salvo…" : "Salva tappa"}
              </button>
              <button className="btn btn-sm" type="button" onClick={() => { setEdit(false); onEditChange?.(false); setEditErr(""); setAddUserMulti(false); }}>
                Annulla
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </div>
  );
}
