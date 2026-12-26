import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT) || 3000;
const ARL = (process.env.DEEZER_ARL || '').trim();

let apiToken = null;
let licenseToken = null;
let country = null;
let ready = false;
let initError = null;

const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36';

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res, code, obj) {
  cors(res);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

async function gwLight(method, body, token = null) {
  const url = `https://www.deezer.com/ajax/gw-light.php?method=${method}&input=3&api_version=1.0&api_token=${encodeURIComponent(token ?? 'null')}&cid=0`;
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      'Content-Type': 'application/json',
      'Cookie': `arl=${ARL}`,
    },
    body: JSON.stringify(body ?? {}),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`gw-light HTTP ${r.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

async function initDeezer() {
  if (!ARL || ARL.length !== 192) {
    initError = 'DEEZER_ARL ýok ýa-da 192 sifr däl';
    console.error(initError);
    return;
  }
  try {
    const data = await gwLight('deezer.getUserData', {});
    if (data?.error && data.error.length) {
      throw new Error('ARL nädogry ýa-da möhleti gutardy: ' + JSON.stringify(data.error));
    }
    const results = data?.results;
    if (!results || !results.USER) {
      throw new Error('Deezer jogaby näsaz: USER ýok');
    }
    apiToken = results.checkForm || results.api_token || '';
    licenseToken = results.USER?.OPTIONS?.license_token || '';
    country = results.COUNTRY || '';
    if (!licenseToken) throw new Error('license_token tapylmady (ARL işlemeýär)');
    ready = true;
    console.log('Deezer API taýýar. Country:', country);
  } catch (e) {
    initError = e?.message || String(e);
    console.error('Init hatasy:', initError);
  }
}

async function getTrackInfo(trackId) {
  const data = await gwLight('deezer.pageTrack', { sng_id: String(trackId) }, apiToken);
  if (data?.error && data.error.length) {
    throw new Error('pageTrack hatasy: ' + JSON.stringify(data.error));
  }
  const d = data?.results?.DATA;
  if (!d) throw new Error('Track tapylmady');
  return {
    id: String(d.SNG_ID ?? trackId),
    title: d.SNG_TITLE ?? '',
    artist: d.ART_NAME ?? '',
    album: d.ALB_TITLE ?? '',
    duration: d.DURATION ?? 0,
    cover: d.ALB_PICTURE
      ? `https://e-cdns-images.dzcdn.net/images/cover/${d.ALB_PICTURE}/500x500-000000-80-0-0.jpg`
      : '',
    trackToken: d.TRACK_TOKEN ?? '',
  };
}

async function getDownloadUrl(trackToken, format = 'MP3_128') {
  const r = await fetch('https://media.deezer.com/v1/get_url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      license_token: licenseToken,
      media: [
        {
          type: 'FULL',
          formats: [{ cipher: 'BF_CBC_STRIPE', format }],
        },
      ],
      track_tokens: [trackToken],
    }),
  });
  const data = await r.json();
  const entry = data?.data?.[0];
  const media = entry?.media;
  if (media && media.length > 0 && media[0].url) {
    return { url: media[0].url, format };
  }
  const err = entry?.errors?.[0];
  throw new Error(
    err
      ? `Elýeterli däl: ${err.message || err.code || JSON.stringify(err)}`
      : 'get_url URL gaýtarmady (sebit ýa-da Premium çägi)'
  );
}

function decryptDeezer(buf, trackId) {
  const md5Hex = crypto.createHash('md5').update(String(trackId)).digest('hex');
  const secret = 'g4el58wc0zvf9na1';
  const key = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) {
    key[i] = md5Hex.charCodeAt(i) ^ md5Hex.charCodeAt(i + 16) ^ secret.charCodeAt(i);
  }
  const iv = Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]);
  const out = Buffer.from(buf);
  const STRIPE = 6144;
  const CHUNK = 2048;

  for (let start = 0; start < out.length; start += STRIPE) {
    const end = Math.min(start + CHUNK, out.length);
    const partLen = end - start;
    const decLen = partLen - (partLen % 8);
    if (decLen <= 0) continue;
    const decipher = crypto.createDecipheriv('bf-cbc', key, iv);
    decipher.setAutoPadding(false);
    const dec = Buffer.concat([
      decipher.update(out.subarray(start, start + decLen)),
      decipher.final(),
    ]);
    dec.copy(out, start);
  }
  return out;
}

async function downloadFullTrack(trackId, quality = 1) {
  if (!ready) throw new Error(initError || 'Serwer taýýar däl');

  const fmtMap = {
    1: 'MP3_128',
    128: 'MP3_128',
    'MP3_128': 'MP3_128',
    3: 'MP3_320',
    320: 'MP3_320',
    'MP3_320': 'MP3_320',
    9: 'FLAC',
    'FLAC': 'FLAC',
  };
  const wanted = fmtMap[quality] || 'MP3_128';

  const info = await getTrackInfo(trackId);
  if (!info.trackToken) throw new Error('TRACK_TOKEN ýok');

  let urlObj;
  try {
    urlObj = await getDownloadUrl(info.trackToken, wanted);
  } catch (e) {
    if (wanted !== 'MP3_128') {
      urlObj = await getDownloadUrl(info.trackToken, 'MP3_128');
    } else {
      throw e;
    }
  }

  const audioRes = await fetch(urlObj.url, {
    headers: {
      'User-Agent': UA,
      'Accept-Encoding': 'identity',
    },
  });
  if (!audioRes.ok) throw new Error(`Audio CDN HTTP ${audioRes.status}`);

  const raw = Buffer.from(await audioRes.arrayBuffer());
  const decrypted = decryptDeezer(raw, info.id);
  return { buffer: decrypted, info, format: urlObj.format };
}

const server = http.createServer(async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  try {
    const u = new URL(req.url, `http://localhost:${PORT}`);

    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/health')) {
      return sendJson(res, 200, { ok: true, ready, error: initError, country });
    }

    const trackMatch = u.pathname.match(/^\/deezer\/track\/(\d+)$/);
    if (req.method === 'GET' && trackMatch) {
      if (!ready) return sendJson(res, 503, { error: initError || 'taýýar däl' });
      const info = await getTrackInfo(trackMatch[1]);
      return sendJson(res, 200, info);
    }

    if (req.method === 'POST' && u.pathname === '/deezer/download') {
      if (!ready) return sendJson(res, 503, { error: initError || 'taýýar däl' });

      let bodyRaw = '';
      for await (const chunk of req) bodyRaw += chunk;
      const body = bodyRaw ? JSON.parse(bodyRaw) : {};
      const trackId = body.trackId || body.id;
      const quality = body.quality ?? 1;
      if (!trackId) return sendJson(res, 400, { error: 'trackId gerek' });

      const out = await downloadFullTrack(String(trackId), quality);
      cors(res);
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': out.buffer.length,
      });
      return res.end(out.buffer);
    }

    return sendJson(res, 404, { error: 'Salgy tapylmady' });
  } catch (e) {
    console.error('Request hatasy:', e);
    return sendJson(res, 500, { error: e?.message || String(e) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Bridge ${PORT} portda işleýär`);
  initDeezer();
});
