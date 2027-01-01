/**
 * CUE CLASH — Meloclash-style blind test (real 30-second audio previews via iTunes)
 * plus a text-clue quiz mode. Answers stay server-side until check.
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ARTISTS = [
  'The Beatles', 'Queen', 'Daft Punk', 'ABBA', 'Toto', 'Fleetwood Mac', 'Nirvana',
  'Adele', 'Coldplay', 'Michael Jackson', 'Stevie Wonder', 'Lady Gaga', 'Bruno Mars',
  'Ed Sheeran', 'The Weeknd', 'Billie Eilish', 'U2', 'Backstreet Boys', 'Spice Girls',
  'Taylor Swift', 'Beyonce', 'Eminem', 'Maroon 5', 'Green Day', 'Eagles', 'Prince',
  'Whitney Houston', 'Elton John', 'David Bowie', 'Muse', 'Arctic Monkeys', 'Dua Lipa',
  'Tate McRae', 'Justin Bieber', 'Rema', 'The Killers', 'The White Stripes', 'a-ha', 'Asake'
];

const CLUES = [
  { difficulty:'easy', title:'Hey Jude', artist:'The Beatles', year:1968, clue:"The chorus repeats 'Na na na na na na na, hey Jude' and tells someone to take a sad song and make it better.", hint:'A Beatles anthem written for a child.' },
  { difficulty:'easy', title:'Billie Jean', artist:'Michael Jackson', year:1982, clue:"'The kid is not my son' — a bassline-driven pop classic about a woman claiming the singer fathered her child.", hint:'King of Pop, 1980s.' },
  { difficulty:'easy', title:'Bohemian Rhapsody', artist:'Queen', year:1975, clue:"'Is this the real life? Is this just fantasy?' — six minutes of opera, rock, and a gunfire ending.", hint:'Freddie Mercury led the band.' },
  { difficulty:'easy', title:'Dancing Queen', artist:'ABBA', year:1976, clue:"'You can dance, you can jive, having the time of your life' — a disco singalong about a 17-year-old on a Friday night.", hint:'Swedish four-piece in glittery costumes.' },
  { difficulty:'easy', title:'Rolling in the Deep', artist:'Adele', year:2010, clue:"'We could have had it all' — a soulful breakup ballad built on a stomping blues groove.", hint:'British singer, album 21.' },
  { difficulty:'easy', title:'Yellow Submarine', artist:'The Beatles', year:1966, clue:"'In the land where we live in a yellow submarine' — a cheerful children's singalong with a nautical theme.", hint:'Also the name of an animated film.' },
  { difficulty:'easy', title:'Smells Like Teen Spirit', artist:'Nirvana', year:1991, clue:"'Here we are now, entertain us' — the grunge anthem with a quiet-loud dynamic and a cheerleader video.", hint:'Kurt Cobain fronted the band.' },
  { difficulty:'easy', title:'Take On Me', artist:'a-ha', year:1985, clue:"'Take on me, take me on' — synth-pop famous for its pencil-sketch rotoscope video.", hint:'Norwegian trio, 1980s.' },
  { difficulty:'medium', title:'Africa', artist:'Toto', year:1982, clue:"'I hear the drums echoing tonight' — a yacht-rock classic with a rolling keyboard riff mentioning Kilimanjaro.", hint:'Band name is also a region of Kenya.' },
  { difficulty:'medium', title:'Go Your Own Way', artist:'Fleetwood Mac', year:1977, clue:"'Packing up, shacking up is all you wanna do' — a bitter breakup rock song from Rumours.", hint:'Lindsey Buckingham sings the lead.' },
  { difficulty:'medium', title:'Hot Stuff', artist:'Donna Summer', year:1979, clue:"'Hot stuff, gotta love love love love love' — a disco floor-filler with a stomping drum beat.", hint:'The Queen of Disco.' },
  { difficulty:'medium', title:'Every Breath You Take', artist:'The Police', year:1983, clue:"'I'll be watching you' — a smooth, ominous ballad often mistaken for a love song.", hint:'Sting wrote it after a breakup.' },
  { difficulty:'medium', title:'Sweet Child o\' Mine', artist:'Guns N\' Roses', year:1987, clue:"'She's got a smile that it seems to me reminds me of childhood memories' — known for its iconic opening guitar riff.", hint:'Axl Rose, Appetite for Destruction.' },
  { difficulty:'medium', title:'One More Time', artist:'Daft Punk', year:2000, clue:"'One more time, we're gonna celebrate' — a French-house track with talkbox vocals and an 'oh-oh-oh' chorus.", hint:'Robotic helmets, Discovery album.' },
  { difficulty:'medium', title:'Superstition', artist:'Stevie Wonder', year:1972, clue:"'When you believe in things that you don't understand, then you suffer' — a funky clavinet groove about bad luck.", hint:'Motown genius, 1970s.' },
  { difficulty:'medium', title:'Mr. Brightside', artist:'The Killers', year:2003, clue:"'It was only a kiss, it was only a kiss' — an indie-rock staple about jealousy, with a driving 2000s guitar hook.", hint:'Brandon Flowers, Hot Fuss.' },
  { difficulty:'hard', title:'Crazy in Love', artist:'Beyonce', year:2003, clue:"'Uh-oh, uh-oh, uh-oh, oh-oh-oh' — a horn-sampled R&B opener built on a Chi-Lites sample.", hint:'Jay-Z verse, Dangerously in Love.' },
  { difficulty:'hard', title:'Seven Nation Army', artist:'The White Stripes', year:2003, clue:"A bass-like guitar riff that became a stadium chant, with lyrics about a feeling going 'off the rails'.", hint:'Jack White, Detroit duo.' },
  { difficulty:'hard', title:'Rebel Rebel', artist:'David Bowie', year:1974, clue:"'You've torn your dress, your face is a mess' — a glam-rock anthem with an iconic guitar riff and a gender-bending persona.", hint:'Ziggy Stardust era.' },
  { difficulty:'hard', title:'Viva la Vida', artist:'Coldplay', year:2008, clue:"'I used to rule the world, seas would rise when I gave the word' — a string-driven anthem narrated by a fallen king.", hint:'Orchestral pop.' },
  { difficulty:'hard', title:'Poker Face', artist:'Lady Gaga', year:2008, clue:"'Can't read my, can't read my, no he can't read my poker face' — a synth-pop hit built around a bluffing metaphor.", hint:'The Fame album.' },
  { difficulty:'easy', title:'Lonely At The Top', artist:'Asake', year:2023, clue:"A mellow amapiano groove where Asake reflects that even with money and fame, it still feels lonely at the top.", hint:'Nigerian Afrobeats star, Work of Art album.' },
  { difficulty:'medium', title:'Amapiano', artist:'Asake', year:2023, clue:"An upbeat log-drum track named after the South African sound, with Asake chanting over bright keys and talking drums.", hint:'Mr. Money — the wave passes through South Africa.' },
  { difficulty:'medium', title:'Sungba', artist:'Asake', year:2022, clue:"'Come baby, sungba' — the street-pop/Fuji-infused breakout hit that carried Asake from the streets to the charts.", hint:'Part of the Sungba remix era with Burna Boy.' }
];

const rounds = new Map();
const trackCache = new Map(); // key: lowercased artist -> tracks[]
let topTracks = [];
const QUESTION_SECONDS = 10;

async function itunes(term, limit = 12) {
  const url = 'https://itunes.apple.com/search?media=music&entity=song&limit=' + limit + '&term=' + encodeURIComponent(term);
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 5000);
  try {
    const r = await fetch(url, { signal: c.signal, headers: { 'User-Agent': 'CUE-Media-Identifier/1.0' } });
    if (!r.ok) return [];
    const d = await r.json();
    return (d.results || []).filter(x => x.previewUrl && x.trackName && x.artistName);
  } catch { return []; }
  finally { clearTimeout(t); }
}

async function tracksForArtist(artist) {
  const key = artist.toLowerCase();
  if (trackCache.has(key)) return trackCache.get(key);
  const items = await itunes(artist, 15);
  const seen = new Set();
  const unique = items.filter(x => {
    const k = normTitle(x.trackName);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (unique.length) trackCache.set(key, unique);
  return unique;
}

async function getTopTracks() {
  if (topTracks.length) return topTracks;
  const picks = ARTISTS.sort(() => Math.random() - 0.5).slice(0, 8);
  const results = await Promise.all(picks.map(tracksForArtist));
  topTracks = results.flat().sort(() => Math.random() - 0.5).slice(0, 40);
  return topTracks;
}

function makeId() { return crypto.randomBytes(9).toString('hex'); }
function shuffle(a) { return a.slice().sort(() => Math.random() - 0.5); }
function normTitle(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

function storeRound(obj) {
  const id = makeId();
  rounds.set(id, { ...obj, id, ts: Date.now() });
  if (rounds.size > 600) {
    for (const [k, v] of rounds) if (Date.now() - v.ts > 20 * 60 * 1000) rounds.delete(k);
  }
  return { ...obj, id };
}

function toTrackOption(t) {
  return { title: t.trackName, artist: t.artistName };
}

function buildAnswer(t) {
  return {
    title: t.trackName,
    artist: t.artistName,
    year: (t.releaseDate || '').slice(0, 4),
    album: t.collectionName || ''
  };
}

/**
 * Meloclash-style round: 10-second audio snippet, 4 choices, speed-scored.
 */
async function newClashRound({ artist = 'All', difficulty = 'medium', exclude = [] } = {}) {
  const excludeSet = new Set((Array.isArray(exclude) ? exclude : []).map(normTitle));
  let pool = [];
  let artistLabel = 'Top Hits';
  if (artist && artist !== 'All' && ARTISTS.some(a => a.toLowerCase() === artist.toLowerCase())) {
    artistLabel = ARTISTS.find(a => a.toLowerCase() === artist.toLowerCase());
    pool = await tracksForArtist(artistLabel);
    // Prefer the artist's own songs over features by others (e.g. Asake rounds = Asake tracks)
    const own = pool.filter(t => String(t.artistName || '').toLowerCase().includes(artistLabel.toLowerCase()));
    if (own.length >= 4) pool = own;
  }
  if (pool.length < 2) {
    pool = await getTopTracks();
    artistLabel = artist && artist !== 'All' ? artist : 'Top Hits';
  }
  if (pool.length < 2) throw new Error('Audio catalog is unavailable right now');

  // No repeats within a game: prefer tracks the client hasn't used yet.
  const freshPool = pool.filter(t => !excludeSet.has(normTitle(t.trackName)));
  const targetPool = freshPool.length ? freshPool : pool;
  const target = targetPool[Math.floor(Math.random() * targetPool.length)];
  let distractors = shuffle(targetPool.filter(t => normTitle(t.trackName) !== normTitle(target.trackName))).slice(0, 3);
  if (distractors.length < 3) {
    distractors = shuffle(pool.filter(t => normTitle(t.trackName) !== normTitle(target.trackName))).slice(0, 3);
  }
  if (distractors.length < 3) {
    const extra = (await getTopTracks()).filter(t => normTitle(t.trackName) !== normTitle(target.trackName) && !distractors.some(d => normTitle(d.trackName) === normTitle(t.trackName)));
    distractors.push(...extra.slice(0, 3 - distractors.length));
  }
  const options = shuffle([target, ...distractors.slice(0, 3)].map(toTrackOption));

  const stored = storeRound({
    mode: 'clash',
    difficulty,
    artist: artistLabel,
    audio: target.previewUrl,
    answer: buildAnswer(target),
    options,
    seconds: QUESTION_SECONDS
  });

  return {
    id: stored.id,
    mode: 'clash',
    artist: artistLabel,
    difficulty,
    audio: target.previewUrl,
    artwork: (target.artworkUrl100 || '').replace('100x100bb', '400x400bb'),
    options,
    seconds: QUESTION_SECONDS,
    clue: 'Identify the song from the 10-second preview.'
  };
}

async function newRound({ mode = 'clash', difficulty = 'medium', artist = 'All', exclude = [] } = {}) {
  if (mode === 'clash' || mode === 'listen') return newClashRound({ artist, difficulty, exclude });

  const excludeSet = new Set((Array.isArray(exclude) ? exclude : []).map(normTitle));
  const diff = ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'medium';
  let cluePool = CLUES.filter(c => c.difficulty === diff && !excludeSet.has(normTitle(c.title)));
  if (!cluePool.length) cluePool = CLUES.filter(c => c.difficulty === diff);
  const clue = cluePool[Math.floor(Math.random() * cluePool.length)] || CLUES[0];
  let otherPool = CLUES.filter(c => normTitle(c.title) !== normTitle(clue.title) && !excludeSet.has(normTitle(c.title)));
  if (otherPool.length < 3) otherPool = CLUES.filter(c => normTitle(c.title) !== normTitle(clue.title));
  const others = shuffle(otherPool).slice(0, 3);
  const options = shuffle([clue, ...others].map(c => ({ title: c.title, artist: c.artistName })));
  const round = storeRound({
    mode: 'clue',
    difficulty: diff,
    clue: clue.clue,
    answer: { title: clue.title, artist: clue.artist, year: String(clue.year), album: '' },
    options,
    hint: clue.hint,
    seconds: 0
  });
  return {
    id: round.id, mode: 'clue', difficulty: diff, clue: clue.clue, options,
    artwork: '', audio: '', seconds: 0, artist: 'Clue Quiz'
  };
}

function checkAnswer(id, guess, elapsedMs = 0, streak = 0) {
  const round = rounds.get(id);
  if (!round) return null;
  const g = normTitle(guess);
  const a = normTitle(round.answer.title);
  const correct = Boolean(g) && (g === a || (g.length > 4 && (a.includes(g) || g.includes(a))));
  const explanation = `"${round.answer.title}" by ${round.answer.artist}` +
    (round.answer.year ? ` (${round.answer.year})` : '') +
    (round.answer.album ? `, from ${round.answer.album}.` : '.') +
    (round.mode === 'clue' ? ' ' + round.clue : ' That was your 10-second audio preview.');

  // Meloclash-style speed scoring: base 100 + speed bonus up to 100 + streak bonus
  let points = 0;
  let speedBonus = 0;
  let streakBonus = 0;
  if (correct) {
    const secs = Math.max(0, Math.min(QUESTION_SECONDS, Number(elapsedMs) / 1000 || 0));
    speedBonus = round.mode === 'clash' ? Math.round((1 - secs / QUESTION_SECONDS) * 100) : 0;
    streakBonus = Math.min(100, Math.max(0, streak) * 15);
    points = 100 + speedBonus + streakBonus;
  }

  return {
    correct,
    answer: round.answer,
    explanation,
    hint: round.hint || `Artist: ${round.answer.artist}`,
    mode: round.mode,
    points,
    speedBonus,
    streakBonus,
    seconds: round.seconds
  };
}

// -------------------- Online leaderboards (per artist) --------------------
const LEADERBOARD_FILE = path.join(__dirname, '..', 'data', 'leaderboard.json');

function loadBoards() {
  try {
    const d = JSON.parse(fs.readFileSync(LEADERBOARD_FILE, 'utf8'));
    return d && typeof d === 'object' ? d : {};
  } catch { return {}; }
}
function saveBoards(boards) {
  try {
    fs.mkdirSync(path.dirname(LEADERBOARD_FILE), { recursive: true });
    const tmp = LEADERBOARD_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(boards, null, 2));
    fs.renameSync(tmp, LEADERBOARD_FILE);
  } catch (err) { console.error('[game] leaderboard save failed:', err.message); }
}
function sanitizeNick(n) {
  const s = String(n || 'Player').replace(/[<>&"']/g, '').trim().slice(0, 24);
  return s || 'Player';
}
function boardKeyFor(artist) {
  const a = String(artist || 'Top Hits').slice(0, 40).trim();
  return a || 'Top Hits';
}
function submitScore({ nick, artist, score, correct, userId } = {}) {
  const entry = {
    nick: sanitizeNick(nick),
    score: Math.max(0, Math.min(3000, parseInt(score, 10) || 0)),
    correct: Math.max(0, Math.min(10, parseInt(correct, 10) || 0)),
    userId: userId ? String(userId).slice(0, 80) : null,
    ts: Date.now()
  };
  const key = boardKeyFor(artist);
  const boards = loadBoards();
  const list = Array.isArray(boards[key]) ? boards[key] : [];
  list.push(entry);
  list.sort((a, b) => b.score - a.score || a.ts - b.ts);
  boards[key] = list.slice(0, 200);
  saveBoards(boards);
  const idx = boards[key].findIndex(e => e.ts === entry.ts);
  return { entry, artist: key, rank: idx >= 0 ? idx + 1 : null, board: getBoard(key, 10).entries };
}
function getBoard(artist, limit = 10) {
  const key = boardKeyFor(artist);
  const list = Array.isArray(loadBoards()[key]) ? loadBoards()[key].slice() : [];
  const lim = Math.max(1, Math.min(50, parseInt(limit, 10) || 10));
  return { artist: key, total: list.length, entries: list.slice(0, lim) };
}
function boardSummary() {
  const boards = loadBoards();
  return Object.entries(boards)
    .map(([artist, list]) => ({
      artist,
      total: Array.isArray(list) ? list.length : 0,
      top: Array.isArray(list) && list[0] ? { nick: list[0].nick, score: list[0].score } : null
    }))
    .sort((a, b) => b.total - a.total);
}

module.exports = { newRound, checkAnswer, submitScore, getBoard, boardSummary, artists: () => ARTISTS, clueCount: () => CLUES.length, QUESTION_SECONDS };
