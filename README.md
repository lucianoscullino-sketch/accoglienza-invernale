# Accoglienza invernale

Web app per il coordinamento delle uscite serali di unità di strada verso persone senza dimora.
Mappa delle tappe e degli utenti, registrazione degli esiti da parte dell'associazione in turno,
calendario delle uscite, report Excel e invio automatico del report a fine turno.

Stagione corrente: **2026-27** (uscite fino al 30 marzo 2027).

## Stack

- **Next.js** (App Router, TypeScript), pubblicato su **Vercel** (piano Hobby)
- **Supabase**: autenticazione, database Postgres con RLS, `pg_cron` e `pg_net`
- **Google Apps Script**: spedisce le email del report (nessuna password di casella sul server)
- Libreria `xlsx` per i file Excel, generati nel browser e sul server
- Mappa Leaflet con tile OpenStreetMap; nome della tappa suggerito da Nominatim (solo nel modulo delle associazioni)

## Ruoli

| Ruolo | Cosa può fare |
|---|---|
| **Coordinamento** (`admin`) | Gestisce tappe, utenti, calendario, avvisi, account e report. Crea direttamente tappe e utenti attivi, valida o rifiuta le tappe proposte dalle associazioni, sospende, elimina e ripristina. Rimuove e ripristina utenti dal tab *Pulizia utenti*. Non fa uscite, ma può registrare esiti utente e beni di tappa per allineare ciò che manca; non cambia lo stato di servizio delle tappe. Non propone. |
| **Associazione** (`org`) | Vede mappa ed elenchi. Scrive solo se è l'associazione in turno nel giorno di servizio corrente. Può proporre una nuova tappa con un primo utente (resta in attesa di validazione), segnare una tappa come "trovata deserta" o chiuderla e ripristinare gli utenti rimossi di una tappa. Vede il proprio report. |

La sicurezza reale è nelle policy RLS di Supabase: i controlli `canWriteOutings` e `isActiveOrg` dell'app sono solo di comodo.

## Giorno di servizio e turni

- Il **giorno di servizio** va dalle **20:00 alle 20:00** (ora di Roma), non da mezzanotte.
- Tutte le date e le ore dell'app usano il fuso **Europe/Rome**, qualunque sia il fuso del dispositivo (helper in `lib/format.ts`: `today`, `addDaysKey`, `serviceDayKey`, `romeHour`). Nel database lo stesso calcolo è la funzione `service_day()`.
- Fino alle 20:00 scrivono il coordinamento e l'associazione uscita la sera prima; dalle 20:00 il coordinamento e quella in turno stasera.
- Il turno segue una regola fissa (giorni della settimana e sabati a rotazione, tabella `settings`) con eccezioni per data nel calendario (`calendar_overrides`). La regola è in `lib/duty.ts`.
- Alle 20:00 le tappe tornano "da servire" (vedi job `reset stato tappe`).
- Le associazioni possono scrivere (esiti e log di tappa) solo sul giorno di servizio aperto. Le funzioni di scrittura usano sempre `service_day()`: dopo le 20:00 del giorno successivo la serata è chiusa per tutti, coordinamento compreso (vedi Limiti noti).

## Funzioni principali

- **Tappe**: stati `active`, `pending` (proposta da validare), `suspended`, `deleted`. Sospensione ed eliminazione sono reversibili: il coordinamento può riattivare o ripristinare una tappa dalla sua scheda. Sulla mappa e negli elenchi le tappe non attive compaiono solo con i relativi flag. Gli utenti di una tappa sospesa restano attivi e tornano visibili con la tappa.
- **Elenco "Stasera"**: le righe seguono i segnaposto (bordo bianco, tranne le tappe da validare). Rosso = da servire, verde = servita, grigio = vuota, arancione chiaro = sospesa, grigio scuro con testo bianco = eliminata, bianco con bordo viola tratteggiato = da validare. La scritta distingue *Servita*, *Servita · deserta*, *Da servire*, *Da validare*, *Sospesa*, *Eliminata*; una tappa senza utenti aggiunge "vuota". La legenda della mappa ha una sola voce per le tappe da validare.
- **Promemoria "nessun riscontro"** (solo coordinamento): una tappa attiva con utenti che non ha avuto nessun utente trovato nelle ultime 7 sere visitate consecutive mostra l'etichetta *Nessun riscontro da N uscite* nell'elenco e nella scheda. Contano solo le sere con almeno un esito registrato; la serata aperta è esclusa. La soglia è la costante `NO_FIND_ALERT` in `App.tsx`. Il promemoria non sospende nulla: la decisione resta al coordinamento.
- **Pulizia utenti** (solo coordinamento): tab dopo *Tappe da validare*, con il numero di utenti in evidenza. Elenca gli utenti attivi **di tappe attive** non trovati da almeno N uscite consecutive (N a scelta: 3, 5, 7, 10, 14; predefinito 7, non salvato). Contano le sere in cui l'utente ha un esito registrato, contando all'indietro fino al primo "trovato"; la serata aperta è esclusa e, dopo un ripristino, il conteggio riparte dalla serata del ripristino (`restored_at`). Ogni riga mostra tappa, uscite consecutive e ultimo riscontro; il pulsante *Rimuovi* porta l'utente a "eliminato" (soft delete, reversibile) con il motivo "Non trovato da N uscite consecutive". Un blocco *Rimossi* elenca gli utenti eliminati, con il nome della tappa, e il pulsante *Ripristina*.
- **Utenti**: ogni utente appartiene a una tappa. Gli utenti **multipli** (ad esempio famiglie) hanno il campo *Utenti trovati (N)*, salvato in `daily_logs.users_found`. Possono essere sospesi o eliminati (soft delete) e ripristinati.
- **Utenti rimossi e ripristino**: nella scheda tappa le associazioni in turno vedono gli utenti rimossi o sospesi con nickname e descrizione (per riconoscerli) e possono ripristinarli (`restore_service_user`), per evitare di creare utenti gemelli; il modulo "Aggiungi utente" ricorda che la tappa ha utenti rimossi. Il coordinamento ripristina dalla scheda utente, dalla scheda tappa o dal blocco *Rimossi* del tab Pulizia. Se la tappa dell'utente non è attiva, il messaggio di conferma lo segnala.
- **Esito serale** (`daily_logs`): trovato o no, cosa è stato fornito, richiesto, note importanti, note uscita. Una riga per utente e giorno. `org_id = 'admin'` indica una riga inserita dal coordinamento.
  - Firma: un'associazione che salva firma sempre con la propria sigla, anche riprendendo in carico una riga del coordinamento. Il coordinamento, su una riga già esistente, mantiene la firma originale; sulle righe nuove firma "Coordinamento".
- **Esito di tappa** (`stop_logs`): servita o no, sacchi a pelo, coperte. Una riga per tappa e giorno. `org_id` nullo = inserito dal coordinamento. Il coordinamento scrive qui solo i beni (una riga nuova nasce "da servire"; su una riga esistente stato e firma non cambiano). Un'associazione può aggiornare anche i log inseriti dal coordinamento.
- **Tappa servita**: lo stato deriva da `served_at` oppure dalla presenza nella serata di almeno un esito utente non firmato `admin`. Un "da servire" impostato dopo (`reset_at`) prevale sugli esiti già registrati. Quando l'associazione in turno registra un esito utente, oppure salva beni (sacchi a pelo o coperte) cambiati e maggiori di zero, la tappa viene segnata come servita (`mark_stop_served` e `stop_logs.served`). L'associazione può riportarla a "da servire" (`reset_stop_outing`). Gli esiti e i beni inseriti dal coordinamento non cambiano lo stato.
- **Tappa deserta**: stato derivato, non salvato. Una tappa servita con utenti attivi, tutti con un esito di stasera e nessuno trovato, risulta *servita · deserta* (stesso pin e stesso conteggio delle servite). Il pulsante *Trovata deserta* (solo associazione in turno, con conferma) la ottiene in un colpo solo (`mark_stop_deserted`): registra "non trovato" per gli utenti senza esito di stasera, segna la tappa servita e aggiorna il log di tappa. Il risultato è identico a registrare a mano tutti gli utenti come non trovati. Il pulsante compare per le tappe attive o da validare, anche vuote (in quel caso la tappa diventa solo *servita*), e sparisce quando la tappa è già completata (servita e con tutti gli utenti registrati). Se qualche utente è già stato registrato come trovato, il pulsante diventa *Chiudi tappa* e fa la stessa cosa: gli utenti senza esito diventano "non trovato", quelli che hanno già un esito (anche trovato) non vengono toccati.
- **Chiusura della scheda tappa**: se l'associazione in turno chiude con la X la scheda di una tappa già servita in cui restano utenti senza esito, l'app chiede se registrarli come non trovati (*Registra come non trovati* / *Resta nella tappa*) e usa la stessa funzione di *Trovata deserta*. Gli esiti si correggono dalla scheda di ogni utente fino alle 20:00. La domanda compare solo con la X: cambiando tappa dall'elenco o dalla mappa, oppure tab, la scheda cambia senza chiedere.
- **Proposte**: l'associazione in turno propone una tappa con un utente (modulo "Proponi utente"): la tappa nasce `pending` e il coordinamento la valida o la rifiuta nel tab *Tappe da validare*. Il coordinamento non propone: crea la tappa ("Crea tappa", subito attiva) e aggiunge gli utenti dalla scheda tappa.
- **Calendario**: regola settimanale fissa, prossime sere con eccezioni per data, caricamento da file. Per il coordinamento, sotto il calendario fisso, una frase elenca i giorni dell'ultima settimana con dati caricati, con tra parentesi l'associazione che ha firmato i dati (o *Coordinamento*).
- **Avvisi**: messaggi del coordinamento mostrati nel briefing all'accesso. Il briefing conta gli *Utenti attivi* delle sole tappe attive.
- **Fine stagione**: cancellazione dei dati personali (utenti ed esiti serali) con conservazione dello storico statistico anonimo in `season_stats`; popup per il coordinamento dal 30 marzo 2027, job automatico il 30 aprile.

## Report

- **Il tuo report** (associazioni): riepilogo della serata scelta (contatti, persone trovate, tappe, sacchi a pelo, coperte) e pulsante per scaricare l'Excel. Il dettaglio per tappa e utente è nel file. Gli esiti firmati dal coordinamento non compaiono finché l'associazione non li riprende in carico.
- **Report** (coordinamento): filtri per periodo, giorno, associazione (compresa la voce *Coordinamento*), tappa e utente; esportazione CSV o Excel. Il report esclude per default le tappe in attesa, sospese ed eliminate (con i loro esiti e beni): si includono con i tre flag sotto il filtro *Tappa*. Gli utenti sospesi o eliminati restano sempre inclusi, con lo stato tra parentesi nel menu.
- **Struttura del file Excel** (13 colonne): Data, Associazione, Tappa, Esito tappa, Sacchi a pelo, Coperte, Nickname, Trovato, Utenti trovati, Fornito, Richiesto, Note importanti, Note uscita. Le celle ripetute (data, associazione, tappa e beni) sono unite per colonna e la larghezza è automatica. Esito tappa e beni compaiono una sola volta per tappa, così le somme non si duplicano.
- **Esito tappa**: *servita*, *servita (deserta)* (tappa servita e nessun utente trovato tra le righe del report) oppure *da servire*. La dicitura "deserta" non compare con il filtro per singolo utente, perché le righe sarebbero incomplete; il calcolo non conosce gli utenti attivi non registrati, quindi può essere meno stretto della regola dell'app.

### Invio del report a fine turno

1. **Dall'associazione**: all'uscita dall'app (pulsante *Esci* o tasto Indietro) l'associazione in turno può scegliere *Invia report ed esci*. La route `send_report` spedisce la mail e registra la serata in `report_sends`.
2. **Automatico**: il job `auto-send-report-hourly` chiama ogni ora `/api/admin/report/auto-send`. La route invia solo tra l'ora `autoReportHour` (scelta dal coordinamento nel menu *Invio auto-report*, da 8 a 19) e le 20:00 di Roma, e solo se la serata non risulta già in `report_sends`. L'invio viene "prenotato" prima di spedire e rilasciato in caso di errore, così non partono due mail.
3. Il destinatario è deciso dallo script Apps Script (proprietà `REPORT_TO`), non dal codice. Più indirizzi si separano con la **virgola** (il valore va diretto a `MailApp.sendEmail`). Le proprietà dello script sono lette a ogni invio: dopo averle modificate non serve una nuova distribuzione. Un indirizzo errato fa fallire l'invio. Proprietà usate: `TOKEN`, `REPORT_TO`, facoltativa `REPLY_TO`.

Prova manuale di un invio: `/api/admin/report/auto-send?date=AAAA-MM-GG` con header `Authorization: Bearer <CRON_SECRET>` (salta il controllo dell'orario e invia davvero).

## Database

Tabelle principali: `profiles`, `organizations`, `service_users`, `daily_logs`, `stops`, `stop_logs`, `notices`, `settings`, `calendar_overrides`, `report_sends`, `season_stats`, `purge_log`.

Dal dicembre 2026 il concetto di *proposta utente* non esiste più: le tabelle `proposals` e `proposal_verifications` sono state eliminate e le proposte delle associazioni sono tappe `pending`. Le colonne `deleted_proposals` e `deleted_verifications` di `purge_log` restano (`NOT NULL`) e `purge_season_core` le scrive a 0.

Le migrazioni delle versioni precedenti sono in `supabase/migrations`. Le modifiche di dicembre 2026 sono state eseguite a mano nell'editor SQL e questo è lo stato risultante:

```sql
-- serata già inviata (usata dal job automatico)
create table if not exists report_sends (
  outing_date date primary key,
  sent_by uuid,
  org_id uuid,
  sent_at timestamptz not null default now()
);
alter table report_sends enable row level security;  -- nessuna policy: solo service-role

-- ora di invio automatico scelta dal coordinamento
alter table settings add column if not exists "autoReportHour" integer not null default 16;

-- beni di tappa inseribili anche dal coordinamento
alter table stop_logs alter column org_id drop not null;

-- ultimo ripristino di un utente: il conteggio delle assenze riparte da qui
alter table public.service_users add column if not exists restored_at timestamptz;

-- eliminazione delle proposte (purge_season_core è già stata riscritta senza di esse)
drop table if exists proposal_verifications;
drop table if exists proposals;

-- giorno di servizio aperto: dalle 20:00 alle 20:00 (ora di Roma)
create or replace function public.service_day()
returns date language sql stable as $$
  select ((now() at time zone 'Europe/Rome') - interval '20 hours')::date
$$;

-- daily_logs: le associazioni scrivono solo sul giorno di servizio aperto e possono
-- riprendere in carico le righe firmate 'admin'; l'admin non ha limiti
alter policy "logs insert" on public.daily_logs
  with check (is_admin() or (org_id = my_org() and date = public.service_day()));
alter policy "logs update" on public.daily_logs
  using (is_admin() or ((org_id = my_org() or org_id = 'admin') and date = public.service_day()))
  with check (is_admin() or (org_id = my_org() and date = public.service_day()));

-- stop_logs: stessa regola, più l'aggiornamento dei log del coordinamento (org_id nullo)
alter policy "stop_logs insert" on public.stop_logs
  with check (exists (select 1 from public.profiles p where p.id = auth.uid()
    and (p.role = 'admin' or (p.org_id = stop_logs.org_id and stop_logs.date = public.service_day()))));
alter policy "stop_logs update" on public.stop_logs
  using (exists (select 1 from public.profiles p where p.id = auth.uid()
    and (p.role = 'admin' or (stop_logs.date = public.service_day()
      and (p.org_id = stop_logs.org_id or (p.org_id is not null and stop_logs.org_id is null))))))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid()
    and (p.role = 'admin' or (p.org_id = stop_logs.org_id and stop_logs.date = public.service_day()))));
```

### Funzioni SQL per esiti, stato delle tappe e utenti

Le definizioni correnti si leggono con `select pg_get_functiondef('public.nome'::regproc);`.

| Funzione | Cosa fa |
|---|---|
| `save_outing` | Salva l'esito utente (data e firma decise dal database). Solo se chi salva è un'associazione segna la tappa servita e aggiorna `stop_logs`; il coordinamento scrive solo l'esito utente e non tocca lo stato della tappa. |
| `save_stop_goods` | Salva i beni di tappa; per un'associazione, beni nuovi maggiori di zero segnano la tappa servita. |
| `mark_stop_served` | Valorizza `stops.served_at` (solo associazioni). |
| `reset_stop_served` | Azzera `served_at` e valorizza `reset_at` (solo associazioni). |
| `reset_stop_outing` | In un'unica transazione chiama `reset_stop_served` e mette `served = false` nel log di tappa del giorno. |
| `mark_stop_deserted` | "Trovata deserta" (solo associazioni): esiti "non trovato" per gli utenti attivi della tappa senza esito di stasera, tappa servita, log di tappa `served = true`. Usata da *Trovata deserta*, *Chiudi tappa* e dalla domanda alla chiusura della scheda; lascia invariati gli utenti che hanno già un esito (anche trovati). Rifiuta se la tappa non è attiva o da validare. |
| `restore_service_user` | Riporta attivo un utente rimosso o sospeso e valorizza `restored_at` (coordinamento e associazioni). |
| `service_users_owner_guard` | Trigger su `service_users`: solo il coordinamento cambia stato (`active`, `deleted`, `suspension_note`) o proprietario di un utente; il ripristino da rimosso o sospeso ad attivo è consentito anche alle associazioni. |
| `reset_served_stops` | Usata dal job delle 20:00: azzera solo `served_at`. |

### Job `pg_cron`

| Job | Orario (UTC) | Cosa fa |
|---|---|---|
| `reset stato tappe` | `1 18,19 * * *` | `reset_served_stops()`: azzera `served_at` solo quando a Roma sono le 20 (gestisce l'ora legale) |
| `purge-season-auto` | `0 2 30 4 *` | `purge_season_auto()`: cancellazione di fine stagione |
| `auto-send-report-hourly` | `2 * * * *` | `net.http_get` verso `/api/admin/report/auto-send` con `Authorization: Bearer <CRON_SECRET>` |

Controlli utili:

```sql
select jobid, jobname, schedule, active from cron.job;
select id, status_code, content, created from net._http_response order by id desc limit 5;
```

Il segreto compare in chiaro in `cron.job.command`: l'accesso al database va tenuto ristretto.

## API

| Route | Chi | Scopo |
|---|---|---|
| `POST /api/admin/account` | solo coordinamento | crea account di associazioni e cambia l'email di accesso |
| `POST /api/admin/account/send_report` | qualsiasi utente con profilo | costruisce dal database il report del giorno di servizio aperto e lo invia; la serata si registra in `report_sends`, un reinvio ha "UPDATE" nell'oggetto |
| `GET /api/admin/report/auto-send` | `CRON_SECRET` | invio automatico del report |

## Variabili d'ambiente (Vercel)

`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
`APPS_SCRIPT_URL`, `APPS_SCRIPT_TOKEN`, `CRON_SECRET`.
Facoltative: `NEXT_PUBLIC_MAP_CENTER_LAT`, `NEXT_PUBLIC_MAP_CENTER_LNG`, `NEXT_PUBLIC_MAP_CENTER_ZOOM`.

`vercel.json` è vuoto (`{}`): sul piano Hobby i cron di Vercel non possono girare ogni ora, quindi la schedulazione è su Supabase.

## Sviluppo

```bash
npm install
npm run dev      # sviluppo locale
npm run build    # stesso controllo dei tipi di Vercel: da lanciare prima del push
```

In locale le stesse variabili d'ambiente vanno in `.env.local` (accanto a `package.json`; `vercel env pull .env.local` scarica quelle di Vercel) e `npm run dev` va riavviato dopo ogni modifica. Senza `APPS_SCRIPT_URL` e `APPS_SCRIPT_TOKEN` l'invio del report risponde "Invio report non configurato sul server". Attenzione: con le chiavi di produzione l'invio spedisce un report vero a `REPORT_TO`.

Il deploy parte dal push su Git. Salvare i file in locale non basta: dopo il push va verificato lo stato del deploy su Vercel.

## Caricamento dati

L'app legge `daily_logs` e `stop_logs` a blocchi da 1000 righe (`fetchAll`), perché Supabase non ne restituisce di più per richiesta.

I dati essenziali (associazioni, utenti attivi, esiti, calendario, impostazioni, tappe) bloccano il pannello se il caricamento fallisce, con il pulsante *Riprova*. I dati secondari (profili, utenti sospesi o eliminati, log di tappa) mostrano un avviso non bloccante con *Riprova*; avvisi e registro di fine stagione falliscono in silenzio.

## Note e limiti noti

- Le funzioni `mark_stop_served`, `reset_stop_served`, `reset_stop_outing`, `mark_stop_deserted` e `restore_service_user` verificano solo il ruolo di chi chiama (associazione, o anche coordinamento per il ripristino), non il turno; per `stops` il turno è controllato solo dall'app. Le scritture delle associazioni su `daily_logs` e `stop_logs` sono limitate dalle policy al giorno di servizio aperto, il coordinamento no.
- Il salvataggio di un esito utente (`save_outing`), quello dei beni di tappa (`save_stop_goods`), il ritorno a "da servire" (`reset_stop_outing`) e "Trovata deserta" (`mark_stop_deserted`) sono atomici, con data decisa dal database.
- **Scrittura fuori finestra**: le funzioni usano sempre `service_day()`, quindi una serata chiusa (dopo le 20:00 del giorno successivo) non è più modificabile da nessuno, coordinamento compreso, anche se le policy non pongono limiti di data al coordinamento. Una scrittura su una serata passata non deve in nessun caso toccare `stops.served_at`. Sono state valutate ma non realizzate: tolleranza di N ore con flag "in ritardo", inserimento per conto dell'associazione da parte del coordinamento, importazione del coordinamento da un Excel strutturato, deroga temporanea su richiesta.
- "Trovata deserta" e "Chiudi tappa" scrivono esiti "non trovato" identici a quelli manuali e senza marcatore: un clic sbagliato si corregge modificando gli utenti uno per uno, fino alle 20:00.
- Il conteggio del tab *Pulizia utenti* usa gli esiti dell'utente. Un ripristino azzera il conteggio (`restored_at`); la riattivazione di una tappa no, quindi gli utenti di una tappa sospesa per "nessun riscontro" possono rientrare subito nell'elenco.
- `send_report` non controlla il turno: può inviare qualsiasi utente con profilo, sempre per il giorno di servizio aperto e con un file costruito dal server. Un secondo invio entro un minuto viene ignorato; oltre, è un reinvio con "UPDATE" nell'oggetto.
- Il report contiene dati riservati: va trattato come tale (non inoltrare, cancellare dopo l'uso).
- Per esiti utente, beni di tappa e "da servire" la data del giorno di servizio è decisa dal database. La visualizzazione resta calcolata sull'orologio del dispositivo (corretto per il fuso, non per un orologio sbagliato).
- Un'associazione che riprende in carico una riga del coordinamento ne cambia la firma: l'ultimo autore resta solo in `created_by`.
- Gli avvisi "letti" nel briefing sono salvati nel browser (per dispositivo), non per utente.
- All'uscita con *Esci* il listener `beforeunload` non viene disattivato esplicitamente: di norma la navigazione interna lo rimuove, ma un ricaricamento completo potrebbe mostrare l'avviso del browser.
