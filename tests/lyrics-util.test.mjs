import test from 'node:test';
import assert from 'node:assert';
import { parseLyrics, toLrc, formatLrcTime, guessSong, searchLyrics } from '../src/shared/lyrics-util.js';

test('parses synced LRC with metadata, repeats and word tags', () => {
  const lrc = `[ar:Metallica]
[ti:Enter Sandman]
[offset:+200]
[00:12.50]Say your prayers, little one
[00:15.00][01:30.25]Exit light
[00:17.1]<00:17.10>Enter <00:17.60>night
[00:20.00]
`;
  const r = parseLyrics(lrc);
  assert.strictEqual(r.synced, true);
  assert.deepStrictEqual(r.meta, { ar: 'Metallica', ti: 'Enter Sandman' });
  assert.strictEqual(r.offset, -0.2); // LRC +200 ms = show 0.2 s earlier
  assert.deepStrictEqual(r.lines.map((l) => [l.t, l.text]), [
    [12.5, 'Say your prayers, little one'],
    [15, 'Exit light'],
    [17.1, 'Enter night'],
    [20, ''],
    [90.25, 'Exit light'],
  ]);
});

test('plain lyrics become unsynced lines, blank lines dropped', () => {
  const r = parseLyrics('Line one\n\n  Line two  \r\nLine three\n');
  assert.strictEqual(r.synced, false);
  assert.deepStrictEqual(r.lines, [
    { t: null, text: 'Line one' },
    { t: null, text: 'Line two' },
    { t: null, text: 'Line three' },
  ]);
});

test('writes LRC and reads it back', () => {
  assert.strictEqual(formatLrcTime(83.456), '01:23.46');
  assert.strictEqual(formatLrcTime(0), '00:00.00');
  const lines = [{ t: 1.5, text: 'a' }, { t: null, text: 'skipped' }, { t: 62.25, text: 'b' }];
  const lrc = toLrc(lines, { artist: 'X', track: 'Y' }, 0.5);
  assert.match(lrc, /^\[ar:X\]\n\[ti:Y\]\n/);
  const back = parseLyrics(lrc);
  assert.deepStrictEqual(back.lines.map((l) => [l.t, l.text]), [[2, 'a'], [62.75, 'b']]);
});

test('guesses artist and song from video titles', () => {
  const cases = [
    [{ title: 'Metallica - Enter Sandman (Official Music Video)' }, ['Metallica', 'Enter Sandman']],
    [{ pageTitle: '(3) Iron Maiden – The Trooper [HD] - YouTube' }, ['Iron Maiden', 'The Trooper']],
    [{ title: 'Slipknot - Duality [OFFICIAL VIDEO] [HD]' }, ['Slipknot', 'Duality']],
    [{ title: 'Queen – Bohemian Rhapsody (Live at Wembley)' }, ['Queen', 'Bohemian Rhapsody (Live at Wembley)']],
    [{ title: 'Paranoid (2012 Remaster)', artist: 'Black Sabbath - Topic' }, ['Black Sabbath', 'Paranoid']],
    [{ title: 'Ghost - Mary On A Cross (Lyric Video) ft. Someone' }, ['Ghost', 'Mary On A Cross']],
    [{ title: 'Blinding Lights', artist: 'TheWeekndVEVO' }, ['TheWeeknd', 'Blinding Lights']],
  ];
  for (const [info, [artist, track]] of cases) {
    assert.deepStrictEqual(guessSong(info), { artist, track }, JSON.stringify(info));
  }
});

test('search prefers synced lyrics closest to the video length', async () => {
  const urls = [];
  const fake = async (url) => {
    urls.push(url);
    return [
      { id: 1, trackName: 'Song', artistName: 'Band', albumName: 'Live', duration: 400, instrumental: false, plainLyrics: 'x', syncedLyrics: '[00:01.00]x' },
      { id: 2, trackName: 'Song', artistName: 'Band', albumName: 'Studio', duration: 241, instrumental: false, plainLyrics: 'x', syncedLyrics: '[00:01.00]x' },
      { id: 3, trackName: 'Song', artistName: 'Band', albumName: 'Plain', duration: 240, instrumental: false, plainLyrics: 'x', syncedLyrics: null },
      { id: 4, trackName: 'Song', artistName: 'Band', albumName: 'Inst', duration: 240, instrumental: true, plainLyrics: null, syncedLyrics: null },
    ];
  };
  const results = await searchLyrics({ artist: 'Band', track: 'Song', duration: 240 }, 8, fake);
  assert.deepStrictEqual(results.map((r) => r.id), [2, 1, 3]);
  assert.match(urls[0], /^https:\/\/lrclib\.net\/api\/search\?track_name=Song&artist_name=Band$/);
});

test('search falls back to a free-text query', async () => {
  const urls = [];
  const fake = async (url) => { urls.push(url); return urls.length === 1 ? [] : [{ id: 9, trackName: 'T', artistName: 'A', duration: 100, plainLyrics: 'p' }]; };
  const results = await searchLyrics({ artist: 'A', track: 'T' }, 8, fake);
  assert.strictEqual(results[0].id, 9);
  assert.match(urls[1], /search\?q=A\+T$/);
});
