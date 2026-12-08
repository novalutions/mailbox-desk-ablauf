import { app, HttpRequest, InvocationContext, Timer } from '@azure/functions';
import { isRunning, runAll } from '../run';

// Takt jede Minute (seit 19.11., vorher alle 5 Minuten wie die Logic App): bleibt im kostenlosen Kontingent. Abschaltbar über
// AzureWebJobs.eingangTakt.Disabled = true, dann nur per Aufruf von „jetzt“.
app.timer('eingangTakt', {
  schedule: '0 */1 * * * *',
  runOnStartup: false,
  handler: async (_timer: Timer, context: InvocationContext): Promise<void> => {
    // Läuft noch ein Aufruf „jetzt“ in dieser Instanz, diesen Takt auslassen
    if (isRunning()) {
      context.log('Lauf ausgelassen, ein anderer ist noch aktiv');
      return;
    }
    await runAll((text) => context.log(text));
  }
});

// Sofort ausführen (Vorführung, Fehlersuche), geschützt mit dem Funktionsschlüssel. Nur mit der Einstellung
// JETZT_ERLAUBT = true: Läuft er auf einer anderen Instanz als der Takt, könnten beide gleichzeitig Nummern vergeben.
app.http('jetzt', {
  methods: ['POST'],
  authLevel: 'function',
  handler: async (_request: HttpRequest, context: InvocationContext) => {
    if ((process.env.JETZT_ERLAUBT || '').toLowerCase() !== 'true') {
      return { status: 403, jsonBody: { fehler: 'Aufruf abgeschaltet. Zum Einschalten in der Function App die Einstellung JETZT_ERLAUBT = true setzen und den Takt (eingangTakt) solange deaktivieren.' } };
    }
    if (isRunning()) {
      return { status: 409, jsonBody: { fehler: 'Ein Lauf ist gerade aktiv, bitte gleich noch einmal versuchen.' } };
    }
    const started = Date.now();
    try {
      const results = await runAll((text) => context.log(text));
      return { jsonBody: { dauerMs: Date.now() - started, postfaecher: results } };
    } catch (e) {
      return { status: 500, jsonBody: { fehler: e instanceof Error ? e.message : String(e) } };
    }
  }
});
