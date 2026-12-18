// Lyrics helpers used by the side panel: LRC files, guessing the song from a
// video title, and looking lyrics up on LRCLIB (https://lrclib.net), a free
// open database of synced lyrics.

// ---------- LRC ----------

// "[01:23.45]Some words" -> 83.45. Also accepts [1:23], [01:23:45] (frames).
const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

function tagToSeconds(min, sec, frac) {
  let t = Number(min) * 60 + Number(sec);
  if (frac) t += Number(frac) / Math.pow(10, frac.length);
  return t;
}

// Parse lyrics text. Lines with [mm:ss.xx] tags are synced; plain text gives
// unsynced lines (t = null) ready to be tapped in. Returns
// { lines: [{ t, text }], synced: boolean, offset: seconds, meta: {...} }.
export function parseLyrics(text) {
  const timed = [];
  const plain = [];
  const meta = {};
  let offset = 0;
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    const metaTag = line.match(/^\[(ar|ti|al|by|offset|length|re|ve|au):(.*)\]$/i);
    if (metaTag) {
      const key = metaTag[1].toLowerCase();
      if (key === 'offset') offset = -Number(metaTag[2]) / 1000 || 0; // LRC: positive = earlier
      else meta[key] = metaTag[2].trim();
      continue;
    }
    TIME_TAG.lastIndex = 0;
    const times = [];
    let m;
    let end = 0;
    while ((m = TIME_TAG.exec(line)) && m.index === end) {
      times.push(tagToSeconds(m[1], m[2], m[3]));
      end = TIME_TAG.lastIndex;
    }
    // strip word-by-word timing tags <mm:ss.xx> (enhanced LRC)
    const words = line.slice(end).replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').replace(/\s+/g, ' ').trim();
    if (times.length) {
      for (const t of times) timed.push({ t, text: words });
    } else if (words) {
      plain.push({ t: null, text: words });
    }
  }
  if (timed.length) {
    timed.sort((a, b) => a.t - b.t);
    return { lines: timed, synced: true, offset, meta };
  }
  return { lines: plain, synced: false, offset: 0, meta };
}

export function formatLrcTime(t) {
  const cs = Math.max(0, Math.round(t * 100));
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

// Build an .lrc file. Lines without a time are left out of the timed part.
export function toLrc(lines, meta = {}, offset = 0) {
  const out = [];
  if (meta.artist) out.push(`[ar:${meta.artist}]`);
  if (meta.track) out.push(`[ti:${meta.track}]`);
  if (meta.album) out.push(`[al:${meta.album}]`);
  out.push('[re:SloMo]');
  for (const line of lines) {
    if (line.t == null) continue;
    out.push(`[${formatLrcTime(line.t + offset)}]${line.text}`);
  }
  return out.join('\n') + '\n';
}

// ---------- guessing artist and song from a video ----------

const NOISE = /\b(official|music|video|audio|lyrics?|lyric video|visuali[sz]er|hd|hq|4k|1080p|720p|remaster(ed)?|explicit|clean|mv|m\/v|full album|with lyrics)\b/i;

function stripNoise(s) {
  return s
    // (Official Video), [HD], 【MV】 ... but keep things like (Live at Wembley)
    .replace(/[([【]([^)\]】]*)[)\]】]/g, (all, inner) => (NOISE.test(inner) ? ' ' : all))
    .replace(/\s+-\s*(official|lyric|lyrics|audio)\b.*$/i, '')
    .replace(/\s+(ft\.?|feat\.?|featuring)\s.*$/i, '')
    .replace(/["“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanArtist(s) {
  return String(s || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\s*(official|tv|channel|music)$/i, '')
    .trim();
}

// info: { title, artist (e.g. channel name), pageTitle }
export function guessSong(info) {
  let title = String(info.title || info.pageTitle || '').replace(/\s*-\s*YouTube( Music)?$/i, '').trim();
  title = title.replace(/^\(\d+\)\s*/, ''); // "(3) Song - YouTube" notification count
  const parts = title.split(/\s+[-–—|]\s+/);
  if (parts.length >= 2) {
    return { artist: stripNoise(parts[0]), track: stripNoise(parts.slice(1).join(' - ')) };
  }
  return { artist: cleanArtist(info.artist), track: stripNoise(title) };
}

// ---------- LRCLIB ----------

const LRCLIB = 'https://lrclib.net/api';
const HEADERS = { 'Lrclib-Client': 'SloMo browser extension' };

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`LRCLIB answered ${res.status}`);
  return res.json();
}

// Search LRCLIB. Best matches first: synced lyrics, then closest in length to
// the video (when known). Returns up to `limit` results:
// { id, artist, track, album, duration, synced, plain, syncedText, plainText }
export async function searchLyrics({ artist, track, duration }, limit = 8, fetchJson = getJson) {
  const params = new URLSearchParams();
  if (track) params.set('track_name', track);
  if (artist) params.set('artist_name', artist);
  let results = track ? await fetchJson(`${LRCLIB}/search?${params}`) : [];
  if (!results.length) {
    results = await fetchJson(`${LRCLIB}/search?${new URLSearchParams({ q: `${artist || ''} ${track || ''}`.trim() })}`);
  }
  const mapped = results
    .filter((r) => !r.instrumental && (r.syncedLyrics || r.plainLyrics))
    .map((r) => ({
      id: r.id,
      artist: r.artistName,
      track: r.trackName,
      album: r.albumName,
      duration: r.duration,
      synced: !!r.syncedLyrics,
      syncedText: r.syncedLyrics || '',
      plainText: r.plainLyrics || '',
    }));
  const score = (r) => (r.synced ? 0 : 1000) + (duration && r.duration ? Math.abs(r.duration - duration) : 500);
  mapped.sort((a, b) => score(a) - score(b));
  return mapped.slice(0, limit);
}
