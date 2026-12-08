// Graph-Zugriff mit Anwendungsrechten, auf zwei Wegen:
// - Standard: systemzugewiesene verwaltete Identität der Function App (keine Einstellungen nötig).
// - Ist CLIENT_SECRET gesetzt: App-Registrierung (TENANT_ID, CLIENT_ID, CLIENT_SECRET), wie die Logic App.
// Kurze Störungen (429, 502–504, Netzwerk) werden bis zu RETRY_ATTEMPTS-mal wiederholt, siehe shouldRetry.
import { RETRY_ATTEMPTS, identityTokenUntil, retryDelay, shouldRetry } from './logic';

// Höchstdauer je Anfrage, damit ein hängendes Gespräch die Sperre „running“ nicht festhält
const REQUEST_TIMEOUT_MS = 30000;
const GRAPH = 'https://graph.microsoft.com/v1.0';

let token: { value: string; until: number } | undefined;

const setting = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error('Einstellung ' + name + ' fehlt in der Function App');
  }
  return value;
};

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// fetch mit Wiederholung; gibt die letzte Antwort zurück bzw. wirft den letzten Netzwerkfehler.
// repeatable: Anfrage ohne Nebenwirkung, darf auch nach einem Netzwerkfehler wiederholt werden (z. B. Anmeldung)
const fetchWithRetry = async (url: string, init: RequestInit, repeatable: boolean = false): Promise<Response> => {
  const method = repeatable ? 'GET' : (init.method || 'GET').toUpperCase();
  for (let attempt = 0; ; attempt++) {
    let response: Response | undefined;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (e) {
      if (attempt + 1 >= RETRY_ATTEMPTS || !shouldRetry(method, undefined)) {
        throw e;
      }
      await wait(retryDelay(attempt, undefined));
      continue;
    }
    if (response.ok || attempt + 1 >= RETRY_ATTEMPTS || !shouldRetry(method, response.status)) {
      return response;
    }
    await wait(retryDelay(attempt, response.headers.get('Retry-After')));
  }
};

// Token der verwalteten Identität über den lokalen Endpunkt der Function App
const identityToken = async (): Promise<string> => {
  const endpoint = process.env.IDENTITY_ENDPOINT;
  if (!endpoint) {
    throw new Error('Verwaltete Identität ist an der Function App nicht eingeschaltet (und CLIENT_SECRET nicht gesetzt)');
  }
  const response = await fetchWithRetry(endpoint + '?resource=' + encodeURIComponent('https://graph.microsoft.com') + '&api-version=2019-08-01', {
    headers: { 'X-IDENTITY-HEADER': process.env.IDENTITY_HEADER || '' }
  }, true);
  const text = await response.text();
  let data: { access_token?: string; expires_on?: string | number } = {};
  try {
    data = JSON.parse(text);
  } catch {
    // Fehlerantwort ohne JSON, steht unten im Text
  }
  if (!response.ok || !data.access_token) {
    throw new Error('Anmeldung über verwaltete Identität fehlgeschlagen: ' + response.status + ' ' + text.slice(0, 200));
  }
  token = { value: data.access_token, until: identityTokenUntil(data.expires_on, Date.now()) };
  return token.value;
};

const getToken = async (): Promise<string> => {
  if (token && token.until > Date.now() + 60000) {
    return token.value;
  }
  if (!process.env.CLIENT_SECRET) {
    return identityToken();
  }
  // Anmeldung hat keine Nebenwirkung, darf also auch nach einem Netzwerkfehler wiederholt werden
  const response = await fetchWithRetry('https://login.microsoftonline.com/' + encodeURIComponent(setting('TENANT_ID')) + '/oauth2/v2.0/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: setting('CLIENT_ID'),
      client_secret: setting('CLIENT_SECRET'),
      scope: 'https://graph.microsoft.com/.default'
    }).toString()
  }, true);
  const data = await response.json() as { access_token?: string; expires_in?: number; error_description?: string };
  if (!response.ok || !data.access_token) {
    throw new Error('Anmeldung fehlgeschlagen: ' + (data.error_description || response.status));
  }
  token = { value: data.access_token, until: Date.now() + (data.expires_in || 3600) * 1000 };
  return token.value;
};

// path relativ zu /v1.0 oder eine vollständige Adresse (z. B. @odata.nextLink)
export const graph = async <T = unknown>(method: string, path: string, body?: unknown): Promise<T> => {
  const url = path.indexOf('https://') === 0 ? path : GRAPH + path;
  const response = await fetchWithRetry(url, {
    method,
    headers: {
      Authorization: 'Bearer ' + await getToken(),
      'Content-Type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  if (!response.ok) {
    const shortPath = url.replace(GRAPH, '').split('?')[0];
    throw new Error(method + ' ' + shortPath + ' → ' + response.status + ' ' + text.slice(0, 300));
  }
  return (text ? JSON.parse(text) : {}) as T;
};

// Alle Seiten einer Liste lesen (Graph liefert höchstens $top Einträge je Antwort und einen @odata.nextLink)
export const graphAll = async <T>(path: string, maxItems: number): Promise<T[]> => {
  const items: T[] = [];
  let next: string | undefined = path;
  while (next && items.length < maxItems) {
    const page: { value?: T[]; '@odata.nextLink'?: string } = await graph('GET', next);
    items.push(...(page.value || []));
    next = page['@odata.nextLink'];
  }
  return items;
};

export const query = (params: Record<string, string>): string =>
  '?' + Object.keys(params).map((key) => key + '=' + encodeURIComponent(params[key])).join('&');
