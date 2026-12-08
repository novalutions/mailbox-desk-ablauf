import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';

// Vorlage für „Deploy to Azure“: gültiges JSON, alle Einstellungen, die der Code liest, verwaltete Identität statt Schlüssel
const template = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'azuredeploy.json'), 'utf8'));
const settings = template.resources.find((r: { type: string }) => r.type === 'Microsoft.Web/sites/config').properties;

test('Vorlage setzt alle Einstellungen der Function', () => {
  for (const name of ['POSTFACH', 'AzureWebJobsStorage__accountName', 'AzureWebJobs.eingangTakt.Disabled']) {
    assert.ok(settings[name], name);
  }
});

test('Verwaltete Identität statt Schlüssel', () => {
  const app = template.resources.find((r: { type: string }) => r.type === 'Microsoft.Web/sites');
  assert.equal(app.identity.type, 'SystemAssigned');
  assert.equal(settings.CLIENT_SECRET, undefined);
  assert.ok(template.outputs.principalId);
});

test('Takt startet nur auf Wunsch', () => {
  assert.equal(template.parameters.taktAktiv.defaultValue, false);
});

test('Paket-URL zeigt auf eine feste Release-Version, Befehl für Exchange vorhanden', () => {
  assert.match(template.parameters.paketUrl.defaultValue, /^https:\/\/github\.com\/novalutions\/mailbox-desk-ablauf\/releases\/download\/v\d+\.\d+\.\d+\/AzureFunction_MailboxDesk\.zip$/);
  assert.ok(template.outputs.exchangeBefehl);
});
