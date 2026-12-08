// Ein Durchlauf für alle Postfächer der Gruppe, Schritt für Schritt wie die Logic App (MDT-91):
// neue Kundenmails holen, Kundenantwort markieren oder Ticket mit Nummer anlegen, Eingangsbestätigung senden,
// Zeitstempel für den Hinweis in der App schreiben. Postfächer und Mails nacheinander, damit keine Nummer doppelt vergeben wird.
import { graph, graphAll, query } from './graph';
import {
  IConfirmation, IMail, addErrorEntry, confirmationEnabled, confirmationHtml, errorEntry, fetchSince, isAutomatic, mailboxList,
  numberFromSubject, restrictMailboxes, parseErrorLog, parseJson, prop, runStampDue, unprocessed, COUNTER_START
} from './logic';

// Version des Ablaufs, steht bei Fehlern im Fehlerprotokoll der App
export const FUNCTION_VERSION = 'Function 0.3.2';
// Obergrenze je Lauf und Postfach, damit ein Lauf nicht ewig dauert; der Rest kommt im nächsten Lauf dran
const MAX_MAILS_PER_RUN = 2000;

export interface IMailboxResult {
  mailbox: string;
  neueTickets: string[];
  kundenantworten: number;
  fehler?: string;
}

// Fehler ins Fehlerprotokoll des Postfachs schreiben (sichtbar für Admins in Mailbox Desk). Scheitert das auch,
// bleibt nur das Protokoll der Function, der eigentliche Fehler wird deshalb nicht verdeckt.
const logError = async (mailbox: string, detail: string, log: (text: string) => void): Promise<void> => {
  try {
    const now = new Date();
    const current = parseErrorLog(await readInboxProp(mailbox, 'ErrorLog'));
    const next = addErrorEntry(current, errorEntry(detail, now, FUNCTION_VERSION), now);
    await writeInboxProp(mailbox, 'ErrorLog', JSON.stringify(next));
  } catch (e) {
    log(mailbox + ': Fehlerprotokoll nicht geschrieben: ' + (e instanceof Error ? e.message : String(e)));
  }
};

const inbox = (mailbox: string): string => '/users/' + encodeURIComponent(mailbox) + '/mailFolders/inbox';
const message = (mailbox: string, id: string): string => '/users/' + encodeURIComponent(mailbox) + '/messages/' + encodeURIComponent(id);

// Eine Ticket-Eigenschaft am Posteingang lesen (Einstellungen, Zähler, Lauf)
const readInboxProp = async (mailbox: string, name: string): Promise<string | undefined> => {
  const data = await graph<{ singleValueExtendedProperties?: { value: string }[] }>('GET', inbox(mailbox) + query({
    $select: 'id',
    $expand: "singleValueExtendedProperties($filter=id eq '" + prop(name) + "')",
    nocache: Math.random().toString(36).slice(2) // gegen zwischengespeicherte Antworten (alter Zähler = doppelte Nummern)
  }));
  return data.singleValueExtendedProperties && data.singleValueExtendedProperties[0]
    ? data.singleValueExtendedProperties[0].value
    : undefined;
};

const writeInboxProp = (mailbox: string, name: string, value: string): Promise<unknown> =>
  graph('PATCH', inbox(mailbox), { singleValueExtendedProperties: [{ id: prop(name), value }] });

// Ticketnummer einer bestehenden Unterhaltung
const numberFromConversation = async (mailbox: string, conversationId: string | undefined): Promise<string> => {
  if (!conversationId) {
    return '';
  }
  const data = await graph<{ value: IMail[] }>('GET', '/users/' + encodeURIComponent(mailbox) + '/messages' + query({
    $filter: "conversationId eq '" + conversationId.replace(/'/g, "''") + "'",
    $select: 'id',
    $expand: "singleValueExtendedProperties($filter=id eq '" + prop('TicketNumber') + "')"
  }));
  for (const mail of data.value || []) {
    const props = mail.singleValueExtendedProperties;
    if (props && props.length > 0 && props[0].value) {
      return props[0].value;
    }
  }
  return '';
};

const processMailbox = async (mailbox: string, now: Date): Promise<IMailboxResult> => {
  const result: IMailboxResult = { mailbox, neueTickets: [], kundenantworten: 0 };
  const run = parseJson<{ last?: string }>(await readInboxProp(mailbox, 'Run').catch(() => undefined), {});

  // Alle Mails des Zeitraums, seitenweise (vorher nur die ältesten 250: bei viel Verkehr bekamen neue keine Nummer)
  const received = await graphAll<IMail>(inbox(mailbox) + '/messages' + query({
    $filter: 'receivedDateTime ge ' + fetchSince(run.last, now).toISOString(),
    $orderby: 'receivedDateTime asc',
    $top: '100',
    $select: 'id,subject,from,receivedDateTime,conversationId',
    $expand: "singleValueExtendedProperties($filter=id eq '" + prop('Type') + "')"
  }), MAX_MAILS_PER_RUN);
  const mails = unprocessed(received, mailbox);

  if (mails.length > 0) {
    const storedCounter = await readInboxProp(mailbox, 'Counter');
    // Fehlt der Zähler bei einem schon bearbeiteten Postfach, nicht bei 1001 neu anfangen (doppelte Nummern)
    if (!storedCounter && run.last) {
      throw new Error('Ticketzähler nicht lesbar, Lauf für dieses Postfach abgebrochen');
    }
    let counter = parseInt(storedCounter || String(COUNTER_START), 10);
    if (isNaN(counter)) {
      throw new Error('Ticketzähler ungültig: ' + storedCounter);
    }
    const confirmed: string[] = []; // Flutschutz: höchstens eine Bestätigung je Absender und Lauf
    const settings = parseJson<{ confirmation?: IConfirmation }>(await readInboxProp(mailbox, 'Settings').catch(() => undefined), {});

    for (const mail of mails) {
      // Fehler bei einer Mail halten die übrigen nicht auf; die Mail bleibt unmarkiert und kommt im nächsten Lauf dran
      try {
        const existing = numberFromSubject(mail.subject) || await numberFromConversation(mailbox, mail.conversationId);
        if (existing) {
          // Antwort auf ein bestehendes Ticket: nur markieren, Status setzt die App
          await graph('PATCH', message(mailbox, mail.id), { singleValueExtendedProperties: [{ id: prop('Type'), value: 'Kundenantwort' }] });
          result.kundenantworten++;
          continue;
        }
        // Neues Ticket: Zähler zuerst speichern, damit eine Nummer nie doppelt vergeben wird
        counter++;
        await writeInboxProp(mailbox, 'Counter', String(counter));
        await graph('PATCH', message(mailbox, mail.id), {
          subject: '[#' + counter + '] ' + (mail.subject || ''),
          singleValueExtendedProperties: [
            { id: prop('Type'), value: 'Ticket' },
            { id: prop('TicketNumber'), value: String(counter) },
            { id: prop('Status'), value: 'Neu' }
          ]
        });
        result.neueTickets.push('#' + counter + ' ' + (mail.subject || ''));
        if (confirmationEnabled(settings.confirmation)) {
          // Das Ticket steht schon; scheitert nur die Bestätigung, kommt sie ins Fehlerprotokoll (nicht erneut gesendet)
          try {
            const sender = ((mail.from && mail.from.emailAddress && mail.from.emailAddress.address) || '').toLowerCase();
            const headers = await graph<IMail>('GET', message(mailbox, mail.id) + query({ $select: 'internetMessageHeaders' }));
            if (isAutomatic(headers.internetMessageHeaders, sender, mailbox) || confirmed.indexOf(sender) >= 0) {
              continue;
            }
            confirmed.push(sender);
            const draft = await graph<{ id: string }>('POST', message(mailbox, mail.id) + '/createReply', {
              comment: confirmationHtml(settings.confirmation, counter, mail.subject),
              message: { singleValueExtendedProperties: [{ id: prop('Type'), value: 'Eingangsbestätigung' }] }
            });
            await graph('POST', message(mailbox, draft.id) + '/send');
          } catch (e) {
            const text = 'Eingangsbestätigung für #' + counter + ' nicht gesendet: ' + (e instanceof Error ? e.message : String(e));
            result.fehler = text;
            await logError(mailbox, text, () => undefined);
          }
        }
      } catch (e) {
        const text = 'Mail „' + (mail.subject || '') + '“: ' + (e instanceof Error ? e.message : String(e));
        result.fehler = text;
        await logError(mailbox, text, () => undefined);
      }
    }
  }

  if (runStampDue(run.last, now)) {
    await writeInboxProp(mailbox, 'Run', JSON.stringify({ last: now.toISOString() }));
  }
  return result;
};

// Nie zwei Läufe gleichzeitig in dieser Instanz (sonst könnte eine Nummer doppelt vergeben werden). Zwischen
// Instanzen sorgt Azure beim Takt selbst dafür; den Aufruf „jetzt“ gibt es deshalb nur mit JETZT_ERLAUBT=true.
let running = false;
export const isRunning = (): boolean => running;

export const runAll = async (log: (text: string) => void): Promise<IMailboxResult[]> => {
  if (running) {
    throw new Error('Ein Lauf ist gerade aktiv');
  }
  running = true;
  try {
    return await runAllUnlocked(log);
  } finally {
    running = false;
  }
};

const runAllUnlocked = async (log: (text: string) => void): Promise<IMailboxResult[]> => {
  const start = (process.env.POSTFACH || '').trim();
  if (!start) {
    throw new Error('Einstellung POSTFACH fehlt in der Function App');
  }
  const settings = parseJson<{ mailboxes?: unknown }>(await readInboxProp(start, 'Settings').catch(() => undefined), {});
  const results: IMailboxResult[] = [];
  for (const mailbox of restrictMailboxes(mailboxList(start, settings.mailboxes), process.env.ERLAUBTE_POSTFAECHER)) {
    try {
      const result = await processMailbox(mailbox, new Date());
      log(mailbox + ': ' + result.neueTickets.length + ' neue Tickets, ' + result.kundenantworten + ' Kundenantworten');
      results.push(result);
    } catch (e) {
      // ein Postfach mit Fehler hält die anderen nicht auf
      const text = e instanceof Error ? e.message : String(e);
      log(mailbox + ': Fehler ' + text);
      await logError(mailbox, text, log);
      results.push({ mailbox, neueTickets: [], kundenantworten: 0, fehler: text });
    }
  }
  return results;
};
