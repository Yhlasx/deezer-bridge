import express from 'express';
import cors from 'cors';
import {
  initDeezerApi,
  getTrackInfo,
  downloadTrackBuffer,
  addTrackTags,
} from 'gerdur-core';

const app = express();

// FlutLab.io / Flutter Web üçin CORS
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '15mb' }));

const ARL = (process.env.DEEZER_ARL || '').trim();
let ready = false;
let initError = null;

async function init() {
  if (!ARL || ARL.length !== 192) {
    initError = 'DEEZER_ARL ýok ýa-da 192 sifr däl';
    console.error(initError);
    return;
  }
  try {
    await initDeezerApi(ARL);
    ready = true;
    console.log('Deezer API taýýar');
  } catch (e) {
    initError = e?.message || String(e);
    console.error('Init ýalňyşlyk:', initError);
  }
}

init();

// Saglyk barlagy (Back4App / UptimeRobot)
app.get('/', (_, res) => {
  res.json({ ok: true, ready, error: initError });
});

app.get('/health', (_, res) => {
  res.json({ ok: true, ready, error: initError });
});

// Aýdym maglumatyny al
app.get('/deezer/track/:id', async (req, res) => {
  try {
    if (!ready) return res.status(503).json({ error: initError || 'taýýar däl' });
    const track = await getTrackInfo(String(req.params.id));
    res.json({
      id: track.SNG_ID ?? req.params.id,
      title: track.SNG_TITLE ?? '',
      artist: track.ART_NAME ?? '',
      album: track.ALB_TITLE ?? '',
      duration: track.DURATION ?? 0,
      trackToken: track.TRACK_TOKEN ?? '',
    });
  } catch (e) {
    res.status(500).json({ error: e?.message || String(e) });
  }
});

// Doly aýdymy göçürip al
// body: { trackId: "3135556", quality: 1 }  (1=128, 3=320, 9=FLAC)
app.post('/deezer/download', async (req, res) => {
  try {
    if (!ready) return res.status(503).json({ error: initError || 'taýýar däl' });

    const { trackId, quality = 1 } = req.body || {};
    if (!trackId) return res.status(400).json({ error: 'trackId gerek' });

    const qMap = { '128': 1, 'MP3_128': 1, '320': 3, 'MP3_320': 3, 'FLAC': 9, 'flac': 9 };
    const q = typeof quality === 'string' ? (qMap[quality] ?? 1) : Number(quality) || 1;

    const track = await getTrackInfo(String(trackId));
    const audio = await downloadTrackBuffer(track, q);
    if (!audio) {
      return res.status(404).json({ error: 'elýeterli däl (sebit ýa-da mugt akkaunt çägi)' });
    }

    let out = Buffer.isBuffer(audio)
      ? audio
      : Buffer.from(audio.buffer ?? audio.data ?? audio);

    try {
      const tagged = await addTrackTags(audio, track);
      if (tagged) {
        out = Buffer.isBuffer(tagged)
          ? tagged
          : Buffer.from(tagged.buffer ?? tagged.data ?? out);
      }
    } catch (_) {
      // Teg goşulmasa-da ses yzyna gaýtarylýar
    }

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', out.length);
    res.send(out);
  } catch (e) {
    res.status(500).json({ error: e?.message || String(e) });
  }
});

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Bridge ${PORT} portda işleýär`);
});
