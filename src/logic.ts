// Reine Logik des Hintergrund-Ablaufs, ohne Graph-Zugriff, damit testbar.
// Verhalten wie LogicApp_Eingang_Postfaecher_MDT91.json.

// Namensraum der Ticketdaten (gleich wie in der App)
export const PROP_PREFIX = 'String {4b1f0c6e-2a7d-4c58-9a51-6e3f8d2b7c10} Name MailboxDesk';
export const prop = (name: string): string => PROP_PREFIX + name;

export const COUNTER_START = 1000;
// Zeitstempel für den Hinweis „Hintergrund-Ablauf läuft nicht“ höchstens alle 14 Minuten schreiben
export const RUN_STAMP_MINUTES = 14;
// Abruf: 6 Stunden zurück, bei einem noch nie gelaufenen Postfach nur 10 Minuten (alte Mails bekommen keine Nummer)
export const LOOKBACK_HOURS = 6;
export const FIRST_RUN_MINUTES = 10;

export interface IMail {
  id: string;
  subject?: string;
  conversationId?: string;
  from?: { emailAddress?: { address?: string } };
  internetMessageHeaders?: { name: string; value: string }[];
  singleValueExtendedProperties?: { id: string; value: string }[];
}

export interface IConfirmation {
  enabled?: boolean;
  textDe?: string;
  textEn?: string;
}

export const parseJson = <T>(value: string | undefined, fallback: T): T => {
  if (!value) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed as T : fallback;
  } catch {
    return fallback;
  }
};

// Postfächer der Gruppe: Start-Postfach plus Liste aus den Einstellungen, klein, ohne doppelte
export const mailboxList = (start: string, fromSettings: unknown): string[] => {
  const result: string[] = [];
  const add = (value: unknown): void => {
    const address = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (address && result.indexOf(address) < 0) {
      result.push(address);
    }
  };
  add(start);
  if (Array.isArray(fromSettings)) {
    fromSettings.forEach(add);
  }
  return result;
};

// Optionale Obergrenze (App-Einstellung ERLAUBTE_POSTFAECHER, Komma-Liste): nur diese Postfächer werden bearbeitet
export const restrictMailboxes = (list: string[], allowed: string | undefined): string[] => {
  const names = (allowed || '').split(',').map((a) => a.trim().toLowerCase()).filter((a) => a);
  return names.length === 0 ? list : list.filter((m) => names.indexOf(m) >= 0);
};

// Ab wann neue Mails abgerufen werden
export const fetchSince = (lastRun: string | undefined, now: Date): Date =>
  lastRun
    ? new Date(now.getTime() - LOOKBACK_HOURS * 3600000)
    : new Date(now.getTime() - FIRST_RUN_MINUTES * 60000);

// Noch unbearbeitete Kundenmails: ohne Typ-Markierung und nicht vom Postfach selbst
export const unprocessed = (mails: IMail[], mailbox: string): IMail[] =>
  mails.filter((mail) =>
    !(mail.singleValueExtendedProperties && mail.singleValueExtendedProperties.length > 0) &&
    ((mail.from && mail.from.emailAddress && mail.from.emailAddress.address) || '').toLowerCase() !== mailbox.toLowerCase());

// Ticketnummer aus „[#1234] …“ im Betreff; nur Ziffern zählen (Jira, GitHub u. a. schreiben auch „[#ABC-1]“)
export const numberFromSubject = (subject: string | undefined): string => {
  const found = (subject || '').match(/\[#(\d+)\]/g);
  return found ? found[found.length - 1].slice(2, -1) : '';
};

// Automatische Absender: keine Eingangsbestätigung (Ticketnummer bekommt die Mail trotzdem)
const AUTO_SENDER = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|donotreply)([._+-]|@)/i;
export const isAutomatic = (headers: { name: string; value: string }[] | undefined, sender: string | undefined, mailbox: string): boolean => {
  const header = (name: string): string | undefined => {
    const hit = (headers || []).filter((h) => h.name.toLowerCase() === name);
    return hit.length > 0 ? (hit[0].value || '').trim().toLowerCase() : undefined;
  };
  const address = (sender || '').trim().toLowerCase();
  const autoSubmitted = header('auto-submitted');
  const precedence = header('precedence');
  const suppress = header('x-auto-response-suppress');
  return (autoSubmitted !== undefined && autoSubmitted !== 'no') ||
    (precedence !== undefined && /^(bulk|junk|list)$/.test(precedence)) ||
    header('list-id') !== undefined || header('list-unsubscribe') !== undefined ||
    (suppress !== undefined && /all|autoreply|oof/.test(suppress)) ||
    AUTO_SENDER.test(address) || address === mailbox.trim().toLowerCase();
};

export const runStampDue = (lastRun: string | undefined, now: Date): boolean => {
  const last = lastRun ? Date.parse(lastRun) : NaN;
  return isNaN(last) || last < now.getTime() - RUN_STAMP_MINUTES * 60000;
};

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Text der Eingangsbestätigung wie in der Logic App: Vorlage DE (+ EN) aus den Einstellungen, sonst fester Text
export const confirmationHtml = (confirmation: IConfirmation | undefined, ticket: number, subject: string | undefined): string => {
  const de = (confirmation && confirmation.textDe) || '';
  const en = (confirmation && confirmation.textEn) || '';
  const template = de ? de + (en ? '\n\n' + en : '') : '';
  if (!template) {
    return '<p>Guten Tag,</p><p>vielen Dank für Ihre Nachricht. Wir haben Ihr Anliegen unter der Ticketnummer <b>[#' + ticket +
      ']</b> erfasst und melden uns schnellstmöglich. Bitte lassen Sie die Ticketnummer im Betreff, wenn Sie antworten.</p><p>---</p>' +
      '<p>Thank you for your message. Your request has been registered under ticket number <b>[#' + ticket +
      ']</b>. We will get back to you as soon as possible. Please keep the ticket number in the subject line when replying.</p>';
  }
  return escapeHtml(template)
    .split('{Nummer}').join(String(ticket))
    .split('{Betreff}').join(escapeHtml(subject || ''))
    .replace(/\r/g, '')
    .replace(/\n/g, '<br>');
};

export const confirmationEnabled = (confirmation: IConfirmation | undefined): boolean =>
  !(confirmation && confirmation.enabled === false);

// ---------- Wiederholung bei kurzen Störungen von Graph ----------

export const RETRY_ATTEMPTS = 3;
const RETRY_MAX_MS = 10000;

// Lohnt ein neuer Versuch? 429 (zu viele Anfragen) hat Graph nicht ausgeführt, das gilt für jede Methode.
// 502/503/504 und Netzwerkfehler können nach einer erfolgreichen Ausführung kommen: nur bei GET und PATCH wiederholen,
// nie bei POST, sonst entstünden doppelte Entwürfe oder Bestätigungen.
export const shouldRetry = (method: string, status: number | undefined): boolean =>
  status === 429 || ((method === 'GET' || method === 'PATCH') &&
    (status === undefined || status === 502 || status === 503 || status === 504));

// Wartezeit vor dem nächsten Versuch: Retry-After von Graph (Sekunden), sonst 1 s, 2 s, 4 s; höchstens 10 s
export const retryDelay = (attempt: number, retryAfter: string | null | undefined): number => {
  const seconds = retryAfter ? parseInt(retryAfter, 10) : NaN;
  const ms = !isNaN(seconds) && seconds >= 0 ? seconds * 1000 : 1000 * Math.pow(2, attempt);
  return Math.min(ms, RETRY_MAX_MS);
};

// ---------- Fehlerprotokoll von Mailbox Desk (Prop MailboxDeskErrorLog am Posteingang) ----------
// Gleiches Format wie in der App (errorLog.ts), damit Admins die Fehler unter Einstellungen → Fehlerprotokoll sehen.

export const ERROR_LOG_MAX_ENTRIES = 200;
export const ERROR_LOG_MAX_DAYS = 30;
export const ERROR_LOG_MAX_CHARS = 60000;
export const ERROR_LOG_MERGE_MINUTES = 10;
export const ERROR_LOG_USER = 'Hintergrund-Ablauf';

export interface IErrorLogEntry {
  at: string;
  last?: string;
  n: number;
  user: string;
  action: string;
  kind: string;
  detail: string;
  ver: string;
  host: string;
  browser: string;
}

const lastSeen = (e: IErrorLogEntry): number => new Date(e.last || e.at).getTime() || 0;

export const errorEntry = (detail: string, now: Date, version: string): IErrorLogEntry => ({
  at: now.toISOString(),
  n: 1,
  user: ERROR_LOG_USER,
  action: 'automation',
  kind: 'automation',
  detail: detail.slice(0, 1000),
  ver: version,
  host: 'Azure Function',
  browser: ''
});

// Eintrag ergänzen: gleicher Fehler kurz nach dem letzten wird nur gezählt (läuft der Takt jede Minute in denselben
// Fehler, bleibt es ein Eintrag mit Anzahl); älter als 30 Tage fällt weg, neueste zuerst, Anzahl und Größe begrenzt
export const addErrorEntry = (log: IErrorLogEntry[], entry: IErrorLogEntry, now: Date): IErrorLogEntry[] => {
  const at = new Date(entry.at).getTime();
  const result = log.slice();
  const index = result.findIndex((e) =>
    e.user === entry.user && e.action === entry.action && e.kind === entry.kind && e.detail === entry.detail &&
    Math.abs(at - lastSeen(e)) <= ERROR_LOG_MERGE_MINUTES * 60000);
  if (index >= 0) {
    result[index] = { ...result[index], n: (Number(result[index].n) || 1) + 1, last: entry.at, ver: entry.ver };
  } else {
    result.push(entry);
  }
  const pruned = result
    .filter((e) => now.getTime() - lastSeen(e) <= ERROR_LOG_MAX_DAYS * 86400000)
    .sort((a, b) => lastSeen(b) - lastSeen(a))
    .slice(0, ERROR_LOG_MAX_ENTRIES);
  while (pruned.length > 0 && JSON.stringify(pruned).length > ERROR_LOG_MAX_CHARS) {
    pruned.pop();
  }
  return pruned;
};

export const parseErrorLog = (value: string | undefined): IErrorLogEntry[] => {
  try {
    const raw = value ? JSON.parse(value) : [];
    return Array.isArray(raw) ? raw.filter((e) => e && typeof e.at === 'string') : [];
  } catch {
    return [];
  }
};

// Ablaufzeitpunkt (ms) eines Tokens der verwalteten Identität aus expires_on (Unix-Sekunden, Zahl oder Text); sonst 1 Stunde
export const identityTokenUntil = (expiresOn: unknown, now: number): number => {
  const seconds = Number(expiresOn);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : now + 3600000;
};
