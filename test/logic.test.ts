import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  addErrorEntry, confirmationEnabled, confirmationHtml, errorEntry, fetchSince, identityTokenUntil, isAutomatic, mailboxList, restrictMailboxes, numberFromSubject, parseErrorLog,
  parseJson, retryDelay, runStampDue, shouldRetry, unprocessed
} from '../src/logic';

const now = new Date('2026-11-17T10:00:00Z');

test('Postfächer der Gruppe', () => {
  assert.deepEqual(mailboxList('Support@x.de', ['support@x.de', ' Vertrieb@x.de ', 3, '']), ['support@x.de', 'vertrieb@x.de']);
  assert.deepEqual(mailboxList('support@x.de', undefined), ['support@x.de']);
});

test('Abrufzeitraum', () => {
  assert.equal(fetchSince(undefined, now).toISOString(), '2026-11-17T09:50:00.000Z');
  assert.equal(fetchSince('2026-11-17T09:55:00Z', now).toISOString(), '2026-11-17T04:00:00.000Z');
});

test('nur unbearbeitete Kundenmails', () => {
  const mails = [
    { id: '1', from: { emailAddress: { address: 'kunde@a.de' } } },
    { id: '2', from: { emailAddress: { address: 'kunde@a.de' } }, singleValueExtendedProperties: [{ id: 'x', value: 'Ticket' }] },
    { id: '3', from: { emailAddress: { address: 'SUPPORT@x.de' } } }
  ];
  assert.deepEqual(unprocessed(mails, 'support@x.de').map((m) => m.id), ['1']);
});

test('Ticketnummer im Betreff', () => {
  assert.equal(numberFromSubject('AW: [#1042] Drucker'), '1042');
  assert.equal(numberFromSubject('Drucker'), '');
  assert.equal(numberFromSubject(undefined), '');
});

test('Zeitstempel höchstens alle 14 Minuten', () => {
  assert.equal(runStampDue(undefined, now), true);
  assert.equal(runStampDue('2026-11-17T09:50:00Z', now), false);
  assert.equal(runStampDue('2026-11-17T09:40:00Z', now), true);
});

test('Eingangsbestätigung', () => {
  assert.match(confirmationHtml(undefined, 1001, 'x'), /\[#1001\]/);
  assert.equal(
    confirmationHtml({ textDe: 'Ticket {Nummer}: {Betreff}\r\nDanke', textEn: 'Thanks' }, 1001, 'A <b>'),
    'Ticket 1001: A &lt;b&gt;<br>Danke<br><br>Thanks'
  );
  assert.equal(confirmationEnabled(undefined), true);
  assert.equal(confirmationEnabled({ enabled: false }), false);
});

test('JSON robust lesen', () => {
  assert.deepEqual(parseJson('kaputt', {}), {});
  assert.deepEqual(parseJson('{"last":"x"}', {}), { last: 'x' });
});

test('Wiederholung nur, wenn nichts doppelt passiert', () => {
  assert.equal(shouldRetry('POST', 429), true);
  assert.equal(shouldRetry('GET', 503), true);
  assert.equal(shouldRetry('PATCH', 404), false);
  assert.equal(shouldRetry('GET', undefined), true);
  assert.equal(shouldRetry('POST', undefined), false);
  assert.equal(retryDelay(0, '3'), 3000);
  assert.equal(retryDelay(2, null), 4000);
  assert.equal(retryDelay(1, '120'), 10000);
});

test('Fehlerprotokoll: gleicher Fehler wird gezählt, alte fallen weg', () => {
  const first = errorEntry('GET /users → 401', new Date('2026-11-19T10:00:00Z'), '0.2.0');
  const again = errorEntry('GET /users → 401', new Date('2026-11-19T10:05:00Z'), '0.2.0');
  const other = errorEntry('PATCH → 500', new Date('2026-11-19T10:06:00Z'), '0.2.0');
  const old = { ...errorEntry('alt', new Date('2026-10-01T10:00:00Z'), '0.1.0') };
  let log = addErrorEntry([old], first, now);
  log = addErrorEntry(log, again, now);
  log = addErrorEntry(log, other, now);
  assert.deepEqual(log.map((e) => [e.detail, e.n]), [['PATCH → 500', 1], ['GET /users → 401', 2]]);
  assert.equal(log[1].user, 'Hintergrund-Ablauf');
  assert.deepEqual(parseErrorLog('kaputt'), []);
});

test('Ablauf des Tokens der verwalteten Identität', () => {
  assert.equal(identityTokenUntil('1790000000', 5), 1790000000000);
  assert.equal(identityTokenUntil(1790000000, 5), 1790000000000);
  assert.equal(identityTokenUntil(undefined, 5), 3600005);
  assert.equal(identityTokenUntil('bald', 5), 3600005);
});

test('Ticketnummer nur aus Ziffern', () => {
  assert.equal(numberFromSubject('[#ABC-12] x'), '');
  assert.equal(numberFromSubject('[#] x'), '');
  assert.equal(numberFromSubject('RE: [#1001] [#1042] x'), '1042');
});

test('POST wird nur bei 429 wiederholt', () => {
  assert.equal(shouldRetry('POST', 502), false);
  assert.equal(shouldRetry('POST', 504), false);
  assert.equal(shouldRetry('GET', 502), true);
});

test('Postfachliste lässt sich einschränken', () => {
  assert.deepEqual(restrictMailboxes(['a@x.de', 'b@x.de'], ' B@x.de'), ['b@x.de']);
  assert.deepEqual(restrictMailboxes(['a@x.de', 'b@x.de'], undefined), ['a@x.de', 'b@x.de']);
  assert.deepEqual(restrictMailboxes(['a@x.de'], ' , '), ['a@x.de']);
});

test('Automatische Absender bekommen keine Bestätigung', () => {
  const h = (name: string, value: string) => [{ name, value }];
  assert.equal(isAutomatic(undefined, 'kunde@y.de', 's@x.de'), false);
  assert.equal(isAutomatic(h('Auto-Submitted', 'no'), 'kunde@y.de', 's@x.de'), false);
  assert.equal(isAutomatic(h('Auto-Submitted', 'auto-replied'), 'kunde@y.de', 's@x.de'), true);
  assert.equal(isAutomatic(h('precedence', 'Bulk'), 'kunde@y.de', 's@x.de'), true);
  assert.equal(isAutomatic(h('List-Unsubscribe', '<mailto:a@b>'), 'kunde@y.de', 's@x.de'), true);
  assert.equal(isAutomatic(h('X-Auto-Response-Suppress', 'DR, OOF'), 'kunde@y.de', 's@x.de'), true);
  assert.equal(isAutomatic(undefined, 'No-Reply@y.de', 's@x.de'), true);
  assert.equal(isAutomatic(undefined, 'mailer-daemon@y.de', 's@x.de'), true);
  assert.equal(isAutomatic(undefined, 'S@x.de', 's@x.de'), true);
});
