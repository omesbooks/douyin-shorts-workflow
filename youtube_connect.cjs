const { execFile } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { mkdir, readFile, readdir, rename, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const path = require('node:path');

const authorizationEndpoint = 'https://accounts.google.com/o/oauth2/v2/auth';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const channelsEndpoint = 'https://youtube.googleapis.com/youtube/v3/channels?part=snippet&mine=true';
const scopes = ['youtube.readonly', 'youtube.upload'].map(
  (scope) => `https://www.googleapis.com/auth/${scope}`,
);

async function loadClient(file) {
  if (!file) {
    const matches = (await readdir(__dirname)).filter((name) => /^client_secret_.*\.json$/i.test(name));
    if (matches.length !== 1) throw new Error('Pass the path to one Google Desktop app OAuth JSON file.');
    file = path.join(__dirname, matches[0]);
  }
  let client;
  try {
    ({ installed: client } = JSON.parse(await readFile(file, 'utf8')));
  } catch {
    throw new Error('Could not read the Google Desktop app OAuth JSON file.');
  }
  if (!client?.client_id?.endsWith('.apps.googleusercontent.com') || !client.client_secret ||
      client.token_uri !== tokenEndpoint || !client.redirect_uris?.includes('http://localhost')) {
    throw new Error('The JSON file must contain a Google Desktop app OAuth client with a loopback redirect.');
  }
  return client;
}

function openBrowser(url, onError) {
  const command = `Start-Process -FilePath '${url.replaceAll("'", "''")}'`;
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { windowsHide: true }, (error) => {
      if (error) onError(new Error('Could not open the default web browser.'));
    });
}

async function authorize(client) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const server = createServer();
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const redirectUri = `http://127.0.0.1:${server.address().port}/oauth2callback`;
    const url = new URL(authorizationEndpoint);
    url.search = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes.join(' '),
      access_type: 'offline',
      prompt: 'select_account consent',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    const code = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Google sign-in timed out. Run the connection again.')), 300_000);
      server.on('request', (request, response) => {
        const callback = new URL(request.url, redirectUri);
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        if (request.method !== 'GET' || callback.pathname !== '/oauth2callback' ||
            callback.searchParams.get('state') !== state) {
          response.writeHead(404).end('Unknown request.');
          return;
        }
        const authCode = callback.searchParams.get('code');
        if (!authCode || callback.searchParams.has('error')) {
          response.writeHead(400).end('Google authorization did not complete.');
          reject(new Error('Google authorization was cancelled or denied.'));
          return;
        }
        response.end('Google authorization received. Return to Codex or the terminal for the channel check.');
        resolve(authCode);
      });
      openBrowser(url.href, reject);
      console.log('Waiting for Google sign-in. Select the new YouTube channel and allow the requested permissions.');
    });
    return { code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code' };
  } finally {
    clearTimeout(timeout);
    server.close();
  }
}

async function googleJson(url, options, action) {
  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(20_000), redirect: 'error' });
  } catch {
    throw new Error(`${action} could not connect to Google. Check Internet access and run the command again.`);
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason = body.error?.errors?.[0]?.reason ?? body.error?.status ?? body.error;
    const detail = typeof reason === 'string' && /^[\w-]+$/.test(reason) ? `, ${reason}` : '';
    throw new Error(`${action} failed (HTTP ${response.status}${detail}).`);
  }
  return body;
}

async function main() {
  const args = process.argv.slice(2);
  const configOnly = args[0] === '--check-config';
  const upload = args[0] === '--upload-batch';
  const checkUploads = args[0] === '--check-batch';
  const verify = args[0] === '--verify' || upload || checkUploads;
  if ((upload || checkUploads) && !/^UC[\w-]{22}$/.test(args[2] ?? '')) {
    throw new Error('Pass the verified YouTube channel ID after the OAuth JSON path.');
  }
  if ((upload || checkUploads) && (!args[3] || (args[4] && args[4] !== '--public') || args.length > 5)) {
    throw new Error('Pass the batch manifest path after the channel ID. Use --public to select public visibility.');
  }
  const client = await loadClient(args[configOnly || verify ? 1 : 0]);
  if (configOnly) {
    console.log('Google Desktop app OAuth client is valid.');
    return;
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) throw new Error('LOCALAPPDATA is required for storing YouTube authorization on Windows.');
  const tokenDirectory = path.join(localAppData, 'Douyin Shorts Workflow');
  const clientKey = createHash('sha256').update(client.client_id).digest('hex').slice(0, 16);
  const tokenFile = path.join(tokenDirectory, `youtube-oauth-${clientKey}.json`);
  const saved = verify ? JSON.parse(await readFile(tokenFile, 'utf8')) : null;
  if (saved && saved.clientId !== client.client_id) {
    throw new Error('Saved authorization belongs to a different OAuth client. Reconnect with the intended client.');
  }
  const grant = saved
    ? { grant_type: 'refresh_token', refresh_token: saved.refreshToken }
    : await authorize(client);
  const token = await googleJson(tokenEndpoint, {
    method: 'POST',
    body: new URLSearchParams({ ...grant, client_id: client.client_id, client_secret: client.client_secret }),
  }, 'OAuth token exchange');
  const granted = new Set(token.scope?.split(/\s+/) ?? saved?.scopes ?? []);
  if (!token.access_token || !scopes.every((scope) => granted.has(scope))) {
    throw new Error('YouTube read and upload permissions are required. Reconnect and allow both permissions.');
  }
  const channels = await googleJson(channelsEndpoint, {
    headers: { Authorization: `Bearer ${token.access_token}` },
  }, 'YouTube channel lookup');
  if (channels.items?.length !== 1 || channels.nextPageToken) {
    throw new Error('The authorization did not identify one YouTube channel. Reconnect and choose the target channel.');
  }
  const [channel] = channels.items;
  if (!/^UC[\w-]{22}$/.test(channel.id ?? '') || !channel.snippet?.title ||
      (saved && saved.channelId !== channel.id) ||
      ((upload || checkUploads) && args[2] !== channel.id)) {
    throw new Error('Could not confirm that the authorized channel matches the expected YouTube channel.');
  }
  const refreshToken = token.refresh_token ?? saved?.refreshToken;
  if (!refreshToken) throw new Error('Google did not return a refresh token. Reconnect and grant offline access.');
  if (!saved || refreshToken !== saved.refreshToken) {
    await mkdir(tokenDirectory, { recursive: true });
    const temporaryFile = `${tokenFile}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      await writeFile(temporaryFile, JSON.stringify({
        clientId: client.client_id,
        channelId: channel.id,
        refreshToken,
        scopes: [...granted],
      }), { mode: 0o600, flag: 'wx' });
      await rename(temporaryFile, tokenFile);
    } finally {
      await rm(temporaryFile, { force: true });
    }
  }
  console.log(`YouTube channel: ${JSON.stringify(channel.snippet.title)}`);
  console.log(`Channel ID: ${channel.id}`);
  if (upload || checkUploads) {
    const { runBatch } = require('./youtube-upload.cjs');
    await runBatch({
      channelId: channel.id,
      accessToken: token.access_token,
      stateDir: path.join(tokenDirectory, 'uploads'),
      checkOnly: checkUploads,
      manifest: args[3],
      privacy: args[4] === '--public' ? 'public' : 'private',
    });
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
