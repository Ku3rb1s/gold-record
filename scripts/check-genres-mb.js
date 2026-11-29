#!/usr/bin/env node
/* Genres gegenprüfen mit MusicBrainz (Genres je Interpret, von der Community abgestimmt).
   Vergleicht das Genre, das die Spiele bekommen (scripts/genre-fix.js, sonst Deezer), mit MusicBrainz und listet
   Abweichungen – entschieden wird von Hand in scripts/genre-fix.js.
   Aufruf: node scripts/check-genres-mb.js [--core] [--more N]
     --core: nur songs.json + extra.json · --more N: aus more.json nur die N bekanntesten Interpreten nachschlagen
   Zwischenstand in data/mb-genres.json (1 Anfrage je Interpret, ~1 Anfrage/s), Bericht: data/genres-report.txt */
const fs = require('fs'), path = require('path');
const { mbJson } = require('./mb.js');
const { genreOf } = require('./genre-fix.js');
const root = path.join(__dirname, '..');
const load = f => JSON.parse(fs.readFileSync(path.join(root, 'data', f), 'utf8'));
const core = [...load('songs.json').songs, ...load('extra.json').songs];
const more = process.argv.includes('--core') ? [] : load('more.json').songs;
const deezer = load('genres.json');
const cacheF = path.join(root, 'data', 'mb-genres.json');
const cache = fs.existsSync(cacheF) ? JSON.parse(fs.readFileSync(cacheF, 'utf8')) : {};
// MusicBrainz-Genre → unsere Genres (ein Genre kann zu mehreren zählen, z. B. „dance-pop“)
const RULES = [
  ['hiphop', /hip hop|hip-hop|rap|trap|drill|g-funk|crunk|grime/],
  ['rnb', /r&b|rhythm and blues|soul|funk|motown|new jack swing/],
  ['dance', /dance|house|techno|edm|electro|eurodance|disco|trance|big beat|drum and bass|dubstep|hi-nrg|electronic/],
  ['rock', /rock|metal|punk|grunge|britpop|emo|shoegaze/],
  ['pop', /pop|ballad|schlager|adult contemporary|singer-songwriter/],
  ['latin', /latin|reggaeton|salsa|bachata|cumbia/],
  ['reggae', /reggae|dancehall|ska\b/],
];
const norm = s => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
async function lookup(name) {
  const q = `artist:"${name.replace(/"/g, '')}"`;
  const s = await mbJson('https://musicbrainz.org/ws/2/artist?fmt=json&limit=5&query=' + encodeURIComponent(q));
  const a = (s.artists || []).find(x => norm(x.name) === norm(name));
  if (!a) return { id: null, genres: [] };
  // Die Suche liefert die Tags gleich mit (Genres sind bei MusicBrainz eine Auswahl der Tags) – spart eine Anfrage
  return { id: a.id, name: a.name, genres: (a.tags || []).filter(t => t.count > 0).map(t => [t.name, t.count]), tags: 1 };
}
function mbScore(a) {
  const score = {};
  for (const [name, cnt] of cache[a]?.genres || []) for (const [k, re] of RULES) if (re.test(name)) score[k] = (score[k] || 0) + Math.max(1, cnt);
  return Object.entries(score).sort((x, y) => y[1] - x[1]);
}
(async () => {
  // Interpreten: erst die Hauptlisten, dann more.json nach Bekanntheit (r = Deezer-Rang, größer = bekannter)
  const songsBy = new Map();
  for (const s of core) (songsBy.get(s.a) || songsBy.set(s.a, []).get(s.a)).push({ ...s, g0: deezer[s.id] || '', src: 'core' });
  for (const s of [...more].sort((x, y) => (y.r || 0) - (x.r || 0))) (songsBy.get(s.a) || songsBy.set(s.a, []).get(s.a)).push({ ...s, g0: s.g || '', src: 'more' });
  const artists = [...songsBy.keys()];
  const mi = process.argv.indexOf('--more'), moreMax = mi > 0 ? +process.argv[mi + 1] : Infinity;
  const coreSet = new Set(core.map(s => s.a));
  const ask = [...coreSet, ...artists.filter(a => !coreSet.has(a)).slice(0, moreMax)];
  let n = 0;
  for (const a of ask) {
    if (a in cache) continue;
    const main = a.split(/\s+(?:&|feat\.?|ft\.?|x|and|with)\s+|,\s*/i)[0];
    try { cache[a] = await lookup(a); if (!cache[a].genres.length && main !== a) cache[a] = await lookup(main); }
    catch (e) { console.log('Fehler', a, e.message); continue; }
    if (++n % 20 === 0) { fs.writeFileSync(cacheF, JSON.stringify(cache)); console.log(n, '/', artists.length); }
  }
  fs.writeFileSync(cacheF, JSON.stringify(cache));
  const out = [], none = [];
  let same = 0;
  for (const a of artists) {
    if (!(a in cache)) continue;   // nicht nachgeschlagen (--more)
    const songs = songsBy.get(a);
    const best = mbScore(a);
    if (!best.length) { none.push(a); continue; }
    const top = best[0][0];
    const wrong = songs.filter(s => { const r = genreOf(s, s.g0); return r.g && r.g !== top; });
    if (!wrong.length) { same++; continue; }
    const fixed = genreOf(songs[0], songs[0].g0).ok ? ' (geprüft)' : '';
    const ours = [...new Set(songs.map(s => genreOf(s, s.g0).g || '–'))].join('/');
    out.push(`${a}${fixed}: bei uns ${ours} · MusicBrainz ${best.map(([k, v]) => k + ' ' + v).join(', ')}  [${(cache[a].genres).slice().sort((x, y) => y[1] - x[1]).slice(0, 6).map(x => x[0] + ' ' + x[1]).join(', ')}]  · ${songs.length} Songs${songs.some(s => s.src === 'core') ? '' : ' (more)'}: ${songs.slice(0, 3).map(s => s.t).join(' | ')}`);
  }
  const rep = `Gleich: ${same} · Abweichend: ${out.length} · ohne Genre bei MusicBrainz: ${none.length}\n\nAbweichend:\n${out.join('\n')}\n\nOhne Genre:\n${none.join(', ')}\n`;
  fs.writeFileSync(path.join(root, 'data', 'genres-report.txt'), rep);
  console.log(rep.split('\n')[0]);
})();
