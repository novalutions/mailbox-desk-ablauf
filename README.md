# Mailbox Desk – Hintergrund-Ablauf (Azure Function)

Quellcode und Installationsdateien des Hintergrund-Ablaufs von Mailbox Desk. Die Function läuft im Azure des Kunden und vergibt Ticketnummern und Eingangsbestätigungen.

- `src/`, `test/`: Code der Function (Node 22, TypeScript) und Tests
- `azuredeploy.json`: Vorlage für „Deploy to Azure“
- `exchange-rechte.ps1`: beschränkt die Function in Exchange Online auf die Mailbox-Desk-Postfächer
- Code-Paket `AzureFunction_MailboxDesk.zip`: unter [Releases](https://github.com/novalutions/mailbox-desk-ablauf/releases/latest)

[![Deploy to Azure](https://aka.ms/deploytoazurebutton)](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fnovalutions%2Fmailbox-desk-ablauf%2F07461197a6dcdc4fe600e3f9ea902e75e469c470%2Fazuredeploy.json)

Die Schritte stehen in der Installationsanleitung von Mailbox Desk.

## Herkunft des Pakets

Jedes Paket baut GitHub Actions aus diesem Repository (`.github/workflows/paket.yml`), nicht ein einzelner Rechner. Releases sind unveränderlich: Ein veröffentlichtes Paket lässt sich nicht mehr austauschen. In den Release-Notizen steht die SHA-256-Prüfsumme.

Prüfen, dass ein Paket aus diesem Repository gebaut wurde:

```
gh attestation verify AzureFunction_MailboxDesk.zip -R novalutions/mailbox-desk-ablauf
```

Prüfsumme in PowerShell:

```
Get-FileHash AzureFunction_MailboxDesk.zip -Algorithm SHA256
```

## Entwickeln

```
npm ci
npm test
npm run paket
```
