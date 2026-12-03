import {createRequire} from 'node:module';
import path from 'node:path';
import {ViewerError} from './models.mjs';

let integration;
function dashboard() {
  if (integration) return integration;
  const root = process.env.DASHBOARD_ROOT;
  const require = createRequire(path.resolve(root, 'package.json'));
  require('dotenv').config({path: path.resolve(root, '.env'), quiet: true});
  process.env.TSX_TSCONFIG_PATH = path.resolve(root, 'tsconfig.json');
  require('tsx/cjs');
  integration = {
    ...require('./lib/acc/apsAuth.ts'),
    ...require('./lib/acc/apsRefreshLock.ts'),
    db: require('./server/db.ts').db
  };
  return integration;
}

export async function getAccJson(url) {
  const {db, getStoredUserToken} = dashboard();
  const token = await getStoredUserToken(db, 'data:read');
  const response = await fetch(url, {headers: {Authorization: 'Bearer ' + token}, signal: AbortSignal.timeout(25000), redirect: 'error'});
  if (!response.ok) {
    const messages = {401: 'Reconnect Autodesk in Dashboard and retry.', 403: 'The Dashboard Autodesk account lacks access to this file.', 404: 'ACC could not find this file or version.', 429: 'ACC is limiting requests. Retry shortly.'};
    throw new ViewerError(response.status, messages[response.status] || 'ACC could not resolve this version.');
  }
  return response.json();
}

// Use the Dashboard lock for its single-use refresh token. Only the rotated
// refresh token is shared back. Its internal access token and scopes stay intact.
let cached;
let pending;
async function mintViewerToken() {
  const {db, withApsRefreshLock, APS_USER_EMAIL} = dashboard();
  return withApsRefreshLock(db, async tx => {
    const account = await tx.account.findFirst({
      where: {provider: 'autodesk', user: {email: APS_USER_EMAIL}},
      select: {id: true, refresh_token: true, scope: true}
    });
    if (!account?.refresh_token || !account.scope?.split(/\s+/).includes('viewables:read')) {
      throw new ViewerError(401, 'Reconnect Autodesk in Dashboard with viewables:read permission.');
    }
    const response = await fetch('https://developer.api.autodesk.com/authentication/v2/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      body: new URLSearchParams({grant_type: 'refresh_token', refresh_token: account.refresh_token,
        client_id: process.env.APS_CLIENT_ID, client_secret: process.env.APS_CLIENT_SECRET, scope: 'viewables:read'})
    });
    if (!response.ok) throw new ViewerError(response.status === 400 ? 401 : 502, 'Viewer authorization failed. Check the Autodesk connection in Dashboard.');
    const result = await response.json();
    if (result.refresh_token) await tx.account.update({where: {id: account.id}, data: {refresh_token: result.refresh_token}});
    // Commit a returned rotation even when the public token fails validation.
    if (!result.access_token || !(Number(result.expires_in) > 0) || (result.scope && result.scope.trim() !== 'viewables:read')) return null;
    return {token: result.access_token, expiresAt: Date.now() + Number(result.expires_in) * 1000};
  });
}
export async function viewerToken() {
  if (!cached || cached.expiresAt - Date.now() < 90000) {
    pending ??= mintViewerToken().finally(() => { pending = undefined; });
    cached = await pending;
  }
  if (!cached) throw new ViewerError(502, 'Autodesk did not issue a viewing-only token.');
  return {access_token: cached.token, expires_in: Math.floor((cached.expiresAt - Date.now()) / 1000)};
}
