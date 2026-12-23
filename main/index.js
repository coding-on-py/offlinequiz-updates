import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { QuestionDatabase } from "./database.js";
import { UserData, EVENT, EVENTS, eventOn, eventItemNow, mergeAchDates, shownAchDates } from "./userData.js";
import { checkAnswer, checkBonus, evaluateAnswer, answerContext, parseDirectives, frequencyKey, similarityKeys, similarKeysMatch, primaryAnswer, normalizeText, achievementNames } from "./answerChecker.js";
import { scoreTossup, scoreBonus, isPowerBuzz } from "./scoring.js";
import { computeStats, computeSessionBreakdown } from "./stats.js";
// this machine's time zone: the desktop app's player is the one at it (15.110)
const LOCAL_ZONE = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } })();
import * as updater from "./updater.js";
import { randomBytes, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, renameSync, statSync, existsSync, rmSync } from "node:fs";
import vm from "node:vm";

const __dirname = dirname(fileURLToPath(import.meta.url));

// The account server (the website). The desktop app signs in there, keeps the
// token in this profile's config ("cloud:<profile>") and syncs the profile into
// the account (POST /api/sync, see userData.js). QB_CLOUD_URL points tests at a
// local website server.
const CLOUD_URL = String(process.env.QB_CLOUD_URL || "https://www.onlinequiz.net").replace(/\/+$/, "");
// (15.171) the question cache and the app window's changes: testers' apps only, for now (false: everyone's)
const PREVIEW_ONLY = true;
const CLOUD_OFFLINE = "Couldn't reach onlinequiz.net. Check your internet connection.";

const DEFAULT_DB_PATH = join(__dirname, "..", "..", "data", "questions.db");
// Frequency lists keep at most this many merged answers (~90 pages of 50).
const FREQ_MAX = 5000;
const DEFAULT_USER_DB_PATH = join(
  __dirname,
  "..",
  "..",
  "data",
  "user_data.db"
);

// Answer-power key normalization. MUST stay byte-identical to apNorm in
// src/renderer/app.js (and the Achievement Lab fallback): the renderer folds
// achievement TARGETS with it and the server folds RECORDED powers with it, so
// any drift silently breaks every answer_power achievement. Lowercase FIRST so
// the special-letter map sees "æ" for "Æ"; NFD strips combining accents
// ("Brontë" -> "bronte", "García" -> "garcia"), and the map covers the letters
// NFD does not decompose. Before this, diacritics became SPACES ("bront",
// "garc a m rquez"), so ASCII-spelled answers never matched their targets.
// Trials: [key, name, category-tree path, node id]. The node id comes first when looking a trial's category up:
// ids never change, so it finds the right node on any database (Science was "Science and Math > Science" before
// the 14.97 split, the same id).
const TRIAL_CATS = [
  ["lit", "Literature", "Literature", "nc17e5c9d25"], ["hist", "History", "History", "n90ccd64974"], ["sci", "Science", "Science", "nc7da6ff213"],
  ["math", "Math", "Math", "nf9d9ab0a2a"], ["fa", "Fine Arts", "Fine Arts", "nc23224370b"], ["myth", "Mythology", "Mythology", "n70bce4745b"],
  ["phil", "Philosophy", "Philosophy", "n496e9438ab"], ["rel", "Theology", "Theology", "n7a65b42ae1"], ["geo", "Geography", "Geography", "n77fc6221d7"],
  ["ss", "Social Science", "Social Science", "n8c06b64cad"], ["ce", "Current Events", "Current Events", "n27f6107e6c"],
  ["pop", "Pop Culture", "Pop Culture", "n9b8235c01e"], ["sports", "Sports", "Sports", "nc647c3608a"],
  ["misc", "Miscellaneous", "Miscellaneous", "n5f2cbd1070"],
];
// 15.58: subcategory trials, mastery of one branch (a category's child node): [key, name, category key, node id].
// Five tossups a run, no cooldown, and their XP is their own (keys "<cat>-<sub>|<level>"), never the category's.
// The "Any …" buckets and the small branches aren't here. 15.119: the large alternate subcategories too (a branch of
// a subcategory: 500+ playable tossups, not most of its parent), each after its parent, and branches no trial covered
// with 300+ (Linguistics, Engineering, Religious and Exploration History). 15.120: every mythology branch with 150+.
// (app.js TRIAL_SUBS is the same list.)
const TRIAL_SUBS = [
  ["lit-eng", "English Literature", "lit", "n35336fe01e"], ["lit-amlit", "American Literature", "lit", "n3f8e3710af"],
  ["lit-britlit", "British Literature", "lit", "n1ebd9af611"], ["lit-shakespeare", "Shakespeare", "lit", "n4987166a6b"],
  ["lit-world", "Non English Literature", "lit", "n4226830785"], ["lit-eurolit", "European Literature", "lit", "n5b3364d764"],
  ["lit-french", "French Literature", "lit", "nff4822533c"], ["lit-german", "German & Dutch Literature", "lit", "n94c7b99cc7"],
  ["lit-russian", "Russian Literature", "lit", "n6b0f1c5a06"], ["lit-classics", "Classical Greek & Latin Literature", "lit", "ne6319d1f6c"],
  ["lit-worldlit", "World Literature", "lit", "n1eaddcfb59"], ["lit-latam", "Latin American Literature", "lit", "n3308ee433f"],
  ["lit-african", "African Literature", "lit", "na79b439d82"], ["lit-japanese", "Japanese Literature", "lit", "nf7101ebe62"],
  ["lit-young", "Young Reader Literature", "lit", "n8e75d37c66"],
  ["hist-am", "American History", "hist", "n1cf7b17e0c"], ["hist-ammil", "American Military History", "hist", "n9f3fff39bd"],
  ["hist-ampol", "American Political History", "hist", "nd82e260831"], ["hist-amsoc", "American Social History", "hist", "n00a0254c60"],
  ["hist-eu", "European History", "hist", "n26ec00d934"], ["hist-british", "British History", "hist", "n4ae8d6c526"],
  ["hist-french", "French History", "hist", "n707406a75b"], ["hist-german", "German History", "hist", "n82af982d68"],
  ["hist-russian", "Russian History", "hist", "n05eec6b48f"], ["hist-italian", "Italian History", "hist", "n2180d61767"],
  ["hist-world", "World History", "hist", "n42db86dcc6"], ["hist-asian", "Asian History", "hist", "n20c26e9fc7"],
  ["hist-african", "African History", "hist", "n80d65166aa"], ["hist-latam", "South American History", "hist", "n5b3de4f48e"],
  ["hist-namerica", "Canada, Mexico & the Caribbean", "hist", "n46d9a19cc3"], ["hist-anc", "Ancient History", "hist", "n9abdc1bdf8"],
  ["hist-greece", "Ancient Greece", "hist", "n10eecf53dd"], ["hist-rome", "Ancient Rome", "hist", "n3d83db668c"],
  ["hist-ancworld", "Non Classical Ancient History", "hist", "n508a691aac"], ["hist-religious", "Religious History", "hist", "nc7543b4426"],
  ["hist-exploration", "Exploration History", "hist", "na78f250f77"],
  ["sci-phys", "Physics", "sci", "n23858b9459"], ["sci-mech", "Mechanics & Electromagnetism", "sci", "n6473432daa"],
  ["sci-thermo", "Thermodynamics, Optics & Nuclear", "sci", "n5337bb3209"], ["sci-modern", "Modern Physics", "sci", "n2a30a371c8"],
  ["sci-astro", "Astronomy", "sci", "n8975ecf6e0"], ["sci-solar", "Solar System", "sci", "nb685e35848"],
  ["sci-stars", "Stars & Galaxies", "sci", "n91af139f7a"], ["sci-bio", "Biology", "sci", "n7c3ece61e4"],
  ["sci-anatomy", "Anatomy & Medicine", "sci", "n074ef13d56"], ["sci-cell", "Cell & Molecular Biology", "sci", "n0ef905a08d"],
  ["sci-organisms", "Organismal & Population Biology", "sci", "nc8abfe25a4"], ["sci-chem", "Chemistry", "sci", "ne559beba64"],
  ["sci-organic", "Organic Chemistry", "sci", "n41881f4715"], ["sci-elements", "Chemical Elements", "sci", "n9a2d3cbbb0"],
  ["sci-cs", "Computer Science", "sci", "n28ae138fe8"], ["sci-algorithms", "Algorithms & Data Structures", "sci", "n50e1dadf25"],
  ["sci-earth", "Earth Science", "sci", "n5bc9597ef7"], ["sci-minerals", "Minerals & Rocks", "sci", "n1ddccc7fbb"],
  ["sci-eng", "Engineering", "sci", "nd45e0777da"],
  ["math-theory", "Math Theory", "math", "n8f509b363e"], ["math-algebra", "Numbers & Elementary Algebra", "math", "n924a6f30e5"],
  ["math-ntheory", "Number Theory", "math", "n06c2ccf642"], ["math-calc", "Calculus & Analysis", "math", "n616615f100"],
  ["math-geom", "Geometry & Trigonometry", "math", "nee991e14c2"], ["math-linalg", "Linear Algebra", "math", "nee098da834"],
  ["math-prob", "Probability & Statistics", "math", "nf44466c47f"],
  ["fa-visual", "Visual Arts", "fa", "n770d122fff"], ["fa-painting", "Painting", "fa", "n672f5677d4"],
  ["fa-renaissance", "Italian Renaissance Painting", "fa", "ne95477025c"], ["fa-baroque", "Baroque & Dutch Golden Age Painting", "fa", "n6f1bb20747"],
  ["fa-impressionism", "Impressionism & Post-Impressionism", "fa", "n829723ea36"], ["fa-arch", "Architecture", "fa", "nebfd5422bf"],
  ["fa-sculpture", "Sculpture", "fa", "n7540ecbd5e"], ["fa-photo", "Photography", "fa", "n4d53cd0176"],
  ["fa-music", "Fine Arts Music", "fa", "ncd1d8777ca"], ["fa-composers", "Composers & Works", "fa", "nf3c9a5746a"],
  ["fa-jazz", "Jazz", "fa", "n8b46438892"], ["fa-instruments", "Instruments, Performers & Theory", "fa", "na69ea90ff3"],
  ["fa-perf", "Performing Arts", "fa", "nf47165363d"], ["fa-opera", "Opera", "fa", "n917fb8d76c"], ["fa-dance", "Dance", "fa", "n42e0c17523"],
  ["myth-classical", "Classical Myth", "myth", "nf6b2135ea1"], ["myth-olympians", "Olympians & Major Gods", "myth", "n43a6a02eca"],
  ["myth-heracles", "Heracles & His Labors", "myth", "n50c2ddcafb"], ["myth-heroes", "Heroes of Athens, Argos & Crete", "myth", "nf7890416e3"],
  ["myth-troy", "Trojan War & the Iliad", "myth", "n658b1b6d65"], ["myth-odyssey", "The Odyssey & the Returns", "myth", "nde056c40f7"],
  ["myth-thebes", "Theban & Mycenaean Cycles", "myth", "n5d665e267f"], ["myth-monsters", "Monsters, Nymphs & Minor Divinities", "myth", "n9451c08342"],
  ["myth-lovers", "Lovers, Metamorphoses & Punishments", "myth", "n0dbb26b42a"], ["myth-roman", "Roman Myth & Legend", "myth", "nfcf64e7d4a"],
  ["myth-norse", "Scandinavian Myth", "myth", "n5ee35f04d6"], ["myth-aesir", "Aesir, Vanir & Other Gods", "myth", "n57985dae57"],
  ["myth-noneu", "Non European Myth", "myth", "nb6a0129bc9"], ["myth-egypt", "Egyptian Myth", "myth", "nb8c7ce8909"],
  ["myth-mesopotamia", "Mesopotamian & Near Eastern Myth", "myth", "ndcedd7c82a"], ["myth-southasia", "South Asian Myth", "myth", "nd5c5249881"],
  ["myth-eastasia", "East Asian Myth", "myth", "ndcb8060afb"], ["myth-mesoamerica", "Mesoamerican & Andean Myth", "myth", "n9c4c721933"],
  ["myth-nonclassical", "Nonclassical Myth", "myth", "nb0539fb1c5"], ["myth-irish", "Irish & Gaelic Legend", "myth", "na0f0fe2a2d"],
  ["myth-arthur", "Arthurian Legend", "myth", "na4e3458f40"], ["myth-sacred", "Animals, Plants & Sacred Objects", "myth", "n770c2a9cf7"],
  ["phil-ancient", "Ancient Philosophy", "phil", "n2a0c39e1d1"], ["phil-plato", "Socrates & Plato", "phil", "n5d78e035e3"],
  ["phil-medieval", "Medieval & Renaissance Philosophy", "phil", "nc4ad5d0f22"], ["phil-early", "Early Modern Philosophy", "phil", "nefd0811a1d"],
  ["phil-rationalists", "Continental Rationalists", "phil", "n62ccbb537a"], ["phil-empiricists", "British Empiricists", "phil", "n9a1fae71f1"],
  ["phil-19c", "19th-Century Philosophy", "phil", "ndb4743fa2d"], ["phil-nietzsche", "Schopenhauer & Nietzsche", "phil", "n62ceceaa69"],
  ["phil-pragmatism", "Transcendentalism & Pragmatism", "phil", "n91d9b8e403"], ["phil-analytic", "Analytic Philosophy", "phil", "nb8f3d8c1b4"],
  ["phil-language", "Philosophy of Language", "phil", "n7189ef83a3"], ["phil-continental", "Continental Philosophy", "phil", "nfd111ec97c"],
  ["phil-phenom", "Phenomenology & Existentialism", "phil", "nc1e46a09d2"],
  ["phil-problems", "Philosophical Problems & Concepts", "phil", "n036ba1244d"], ["phil-eastasian", "East Asian Philosophy", "phil", "n876bea6d06"],
  ["rel-practice", "Theology and Practice", "rel", "n99a456d86f"], ["rel-jctheo", "Judeo Christian Theology", "rel", "n1f1e639721"],
  ["rel-worldrel", "Non Judeo Christian Theology", "rel", "nb19eefed11"], ["rel-hindu", "Hinduism", "rel", "n9b64689f99"],
  ["rel-lit", "Religious Literature", "rel", "nd3841ca2c1"], ["rel-bible", "Judeo Christian Literature", "rel", "n2bd1cc3cc5"],
  ["rel-gospels", "Gospels & the Life of Jesus", "rel", "nefdbe5b5ca"], ["rel-otherlit", "Non Judeo Christian Literature", "rel", "ne11252153f"],
  ["geo-na", "North American Geography", "geo", "n6e6392c94f"], ["geo-usplaces", "US States & Cities", "geo", "n13ec6938b8"],
  ["geo-usnature", "US Physical Features & Parks", "geo", "ncff7661ae6"], ["geo-canada", "Canada", "geo", "nb03dd06c79"],
  ["geo-world", "World Geography", "geo", "nb3bb9df196"], ["geo-europe", "European Geography", "geo", "n94091fa842"],
  ["geo-asia", "Asian Geography", "geo", "nf4dee1e7a4"], ["geo-africa", "African Geography", "geo", "nc034f36973"],
  ["geo-samerica", "South American Geography", "geo", "n43998544b0"],
  ["ss-anth", "Anthropology & Sociology", "ss", "na456c7bbf0"], ["ss-socio", "Classical Sociological Theory", "ss", "n3911724657"],
  ["ss-culture", "Anthropological Theory", "ss", "nc808240ac7"], ["ss-econ", "Economics", "ss", "n1b3ed2760b"],
  ["ss-macro", "Macroeconomics", "ss", "n752802ea97"], ["ss-micro", "Microeconomics", "ss", "n1d41b880ba"],
  ["ss-econthought", "History of Economic Thought", "ss", "n67be6f01f2"], ["ss-gov", "Government", "ss", "nebb231dfda"],
  ["ss-law", "Jurisprudence", "ss", "nacea789c24"], ["ss-conlaw", "Constitutional Law", "ss", "n613a77478b"],
  ["ss-polphil", "Political Philosophy", "ss", "n6331ed63c2"], ["ss-psych", "Psychology", "ss", "nca77abee6a"],
  ["ss-socialpsych", "Social Psychology", "ss", "n0f7bb8a21b"], ["ss-freud", "Psychoanalysis", "ss", "n428ffffb05"],
  ["ss-ling", "Linguistics", "ss", "n6e9d108c72"],
  ["ce-us", "US Current Events", "ce", "n1ac30d9c7c"], ["ce-uspol", "US Politics", "ce", "n089b1e0ef6"],
  ["ce-world", "World Current Events", "ce", "nc4be452b9a"], ["ce-biz", "Business", "ce", "nfaa1694bc6"],
  ["pop-tv", "TV", "pop", "nb329af5c53"], ["pop-dramas", "TV Dramas", "pop", "n852795c41d"], ["pop-sitcoms", "Sitcoms", "pop", "n13e1c28886"],
  ["pop-music", "Pop Music", "pop", "nb53f444bad"], ["pop-rock", "Rock & Metal", "pop", "nefeb154e90"], ["pop-film", "Film", "pop", "n6fd4f2a4dc"],
  ["pop-classicfilm", "Silent & Classic Film", "pop", "n2d54763589"], ["pop-arthouse", "World & Art-House Cinema", "pop", "n4ba4ce6f05"],
  ["pop-directors", "Directors & Film Technique", "pop", "n3f2ef8fa91"], ["pop-games", "Video Games", "pop", "nb309304bdc"],
  ["pop-adventure", "Action-Adventure & Platformers", "pop", "n8beb8da375"], ["pop-pokemon", "Pokemon", "pop", "n3d6dd4a1e8"],
  ["pop-rpg", "Role-Playing Games", "pop", "n08ab55635f"], ["pop-musicals", "Musicals", "pop", "nb812346614"],
  ["pop-comics", "Comics", "pop", "n3c6cbcc69e"], ["pop-books", "Popular Books & Franchises", "pop", "nd00258133a"],
  ["sports-major", "Major Sports", "sports", "nc5f3adef24"], ["sports-baseball", "Baseball", "sports", "nd2a3df04bb"],
  ["sports-football", "Football", "sports", "n979856df89"], ["sports-basketball", "Basketball", "sports", "n1e4578bc18"],
  ["sports-minor", "Minor Sports", "sports", "nf90ed1d6e8"],
];
// 15.121: retired subcategory trials stay playable (and keep their XP and badges) for anyone who played them, and
// are hidden from everyone else. (app.js TRIAL_RETIRED is the same set.)
const TRIAL_RETIRED = new Set(["myth-heracles", "myth-odyssey", "myth-thebes", "myth-sacred", "hist-exploration", "hist-italian", "hist-namerica"]);
const TRIAL_LEN = 10, TRIAL_RUN_MS = 20 * 60e3, SUB_LEN = 5;
// 15.0 (XP): every attempt reads all ten; each power earns 10 × the level in XP, and the run is multiplied by 1.25
// for 5 powers, 1.5 for 6–9 and 2.5 for all ten (which passes the level and opens the next). A level can be tried
// again after its cooldown, counted from the last attempt: none for I, 5 min for II–III, 10 min for IV–X.
// (app.js trialXp / trialCooldownMs are the same.)
export const trialCooldownMs = () => 0;   // (2026-11-30, the user: "remove all trial cooldowns")
// 15.12 regrades: bump when a checker fix (or a corrected database) should look at old wrong answers again. A run is
// keyed by this and the question database's build, so a new database re-runs it too (only answers still wrong).
export const REGRADE_V = "15.125";   // 15.125: a buzz between "(*)" and the next word is a power; 15.20: "accept either nickname or number"; 15.41: one name's spellings (SAME_NAME); 15.61: subcategory trials refunded (_trialRepair); 15.77: a misspelled extra word, exact hidden accepts first; 15.121: a name misspelled after its required initial (15.118), vowel-only misspellings of a name, a 4-letter swap
// two refund summaries as one window (an admin's refund and a regrade, or two refunds): their sums, their trials
export function mergeRegrade(a, b) {
  const n = (x) => Number(x) || 0;
  return { ok: true, regraded: n(a.regraded) + n(b.regraded), points: n(a.points) + n(b.points), negs: n(a.negs) + n(b.negs), powers: n(a.powers) + n(b.powers),
    xp: n(a.xp) + n(b.xp), trials: [...(a.trials || []), ...(b.trials || [])], manual: !!(a.manual && b.manual), system: !!(a.system && b.system) };
}
export const trialXp = (level, powers) => { const p = Math.max(0, Math.min(TRIAL_LEN, parseInt(powers, 10) || 0)); return Math.round(p * 10 * level * (p >= 10 ? 2.5 : p >= 6 ? 1.5 : p >= 5 ? 1.25 : 1)); };
// a subcategory trial (15.58): 10 × the level a power, ×1.25 for 4 and ×2 for all five (level I perfect 100, X 1,000)
export const subTrialXp = (level, powers) => { const p = Math.max(0, Math.min(SUB_LEN, parseInt(powers, 10) || 0)); return Math.round(p * 10 * level * (p >= SUB_LEN ? 2 : p >= 4 ? 1.25 : 1)); };

function apFold(s) {
  return String(s == null ? "" : s)
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss").replace(/æ/g, "ae").replace(/œ/g, "oe").replace(/ø/g, "o").replace(/ð/g, "d").replace(/þ/g, "th").replace(/ł/g, "l")
    .replace(/[^a-z0-9]+/g, " ").trim();
}


// ── Buzzwords, done where the questions are ────────────────────────────────
// The Buzzwords plugin used to fetch every question in its scope (≈7 MB a 2,500-question
// page) and count in the page. buzzwordsApi does the same count here and sends back only
// the candidates (the plugin keeps its instant knobs). It must read questions the way the
// plugin did: the app's own reading text (questionPlainText, notes and pronunciation guides
// out) is lifted from the renderer's app.js — like mpserver/qtext.mjs — then the plugin kit's
// note / guide stripping, tokens and n-grams, ported as they are.
const BW_VERSION = 1;
// a scan or list scoped to categories also carries the category rule it was made by (database.js _catRidsSql, 15.35)
const CAT_RULE = 3;
const BW_APP_FNS = ["_ENT", "decodeEntities", "htmlStyleRuns", "NOTE_RUN_LABEL", "noteRunsFromHtml", "foldLikeSanitized", "cutNotesUsingHtml",
  "NOTE_AUDIENCE", "noteMentionsPlayers", "stripModeratorNotes", "applyNoteFilter", "PRON_ACRONYMS", "PRON_KEEP_WORDS", "stripPronunciations", "questionPlainText"];
const _bwLifted = new Map();
function bwAppText(appJs) {
  if (_bwLifted.has(appJs)) return _bwLifted.get(appJs);
  const src = readFileSync(appJs, "utf8"), lines = src.split("\n");
  const pick = (name) => {
    const s = lines.findIndex((l) => l.startsWith(`function ${name}(`) || l.startsWith(`const ${name} =`));
    if (s < 0) throw new Error("buzzwords: " + name + " not in app.js");
    const fn = lines[s].startsWith("function ");
    for (let i = s; i < lines.length; i++) if (fn ? lines[i] === "}" : /;\s*(\/\/.*)?$/.test(lines[i])) return lines.slice(s, i + 1).join("\n");
    throw new Error("buzzwords: " + name + " has no end");
  };
  // pronunciation guides go once, in bwText (the plugin read the app's text with its default
  // settings — notes cut, guides kept — then stripped the guides itself)
  const box = { state: { settings: { hideNotes: true, hidePronunciations: false } } };
  vm.createContext(box);
  // (15.113: the app's hidePronOn / hideNotesOn, which also hide them in a trial; here, the settings)
  vm.runInContext("function hidePronOn() { return !!state.settings.hidePronunciations; }\nfunction hideNotesOn() { return !!state.settings.hideNotes; }\n\n" +
    BW_APP_FNS.map(pick).join("\n\n") + "\n;globalThis.__bw = { questionPlainText, stripPronunciations };", box, { filename: "app.js (buzzwords)" });
  _bwLifted.set(appJs, box.__bw);
  return box.__bw;
}
// the plugin kit (plugins/buzz-words.zip impl.js __qbKit), as it is
const BW_NOTE_LBL = /(?:note to (?:the )?(?:moderators?|readers?)\b|reader(?:'s)? note\b|moderator(?:'s)? note\b)/i;
const BW_NOTE_LBL_G = /(?:note to (?:the )?(?:moderators?|readers?)\b|reader(?:'s)? note\b|moderator(?:'s)? note\b)\s*(?:#\s*\d+\s*)?(?:,[^:]{0,40})?:\s*/gi;
const BW_NOTE_RUN = /^\s*[\[(<*]*\s*(?:note to (?:the )?(?:moderators?|readers?)\b|reader(?:'s)? note\b|moderator(?:'s)? note\b)/i;
const BW_ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function bwDecode(s) {
  return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") { try { return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)); } catch (x) { return m; } }
    const v = BW_ENT[e.toLowerCase()]; return v == null ? m : v;
  });
}
function bwNoteRuns(html) {
  if (!html || html.indexOf("<") < 0) return [];
  const runs = []; let it = 0, last = 0, m; const re = /<\/?([a-z]+)[^>]*>/gi;
  const push = (t) => { if (!t) return; const p = runs[runs.length - 1], ital = it > 0; if (p && p.italic === ital) p.text += t; else runs.push({ text: t, italic: ital }); };
  while ((m = re.exec(html))) {
    push(bwDecode(html.slice(last, m.index)));
    const tag = m[1].toLowerCase();
    if (tag === "i" || tag === "em") it = Math.max(0, it + (m[0][1] === "/" ? -1 : 1));
    last = re.lastIndex;
  }
  push(bwDecode(html.slice(last)));
  return runs.filter((r) => r.italic && BW_NOTE_RUN.test(r.text)).map((r) => r.text.trim());
}
const bwFold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[–—]/g, "-").replace(/…/g, "...").replace(/ /g, " ");
const bwCut = (t, i, j) => t.slice(0, i).replace(/\s+$/, "") + (i > 0 && j < t.length ? " " : "") + t.slice(j).replace(/^\s+/, "");
function bwStripNotes(t, html) {
  if (!BW_NOTE_LBL.test(t)) return t;
  for (const note of bwNoteRuns(html)) {
    for (const c of [bwFold(note), note]) { const i = t.indexOf(c); if (i >= 0) { t = bwCut(t, i, i + c.length); break; } }
  }
  if (!BW_NOTE_LBL.test(t)) return t;
  t = t.replace(/\s*[\[(]\s*(?:notes?\s+to\s+(?:the\s+)?(?:moderators?|readers?)|(?:moderators?|readers?)(?:'s)?\s+notes?)\b[^\])]*[\])]/gi, " ");
  let m, guard = 0;
  BW_NOTE_LBL_G.lastIndex = 0;
  while ((m = BW_NOTE_LBL_G.exec(t)) && guard++ < 6) {
    let s = m.index; const from = s + m[0].length, rest = t.slice(from, from + 300); let b = -1;
    const w = rest.match(/^\S+\s+/), re = /[.!?]+["'”’)]*\s+|[a-z0-9"'”’)]\s+(?=[A-Z](?:[a-z'’]|\s))/g; let mm;
    re.lastIndex = w ? w[0].length : 0;
    while ((mm = re.exec(rest))) {
      const stop = /^[.!?]/.test(mm[0]);
      if (!stop && ((rest.slice(0, mm.index + 1).match(/"/g) || []).length % 2)) continue;
      b = stop ? mm.index + mm[0].length : mm.index + 1; break;
    }
    while (s > 0 && /[\s*<\[(]/.test(t[s - 1])) s--;
    t = bwCut(t, s, b >= 0 ? from + b : from);
    BW_NOTE_LBL_G.lastIndex = s;
  }
  return t;
}
function bwText(q, fns) {
  let t = null;
  try { t = fns.questionPlainText(q, "question"); } catch (e) { t = null; }
  if (typeof t !== "string") t = q.question_sanitized || "";
  t = bwStripNotes(bwDecode(t), q.question);
  // every guide rule needs a "[" or a "(" (one that isn't the power mark): most questions have none
  if (/\[|\((?!\*\))/.test(t)) { try { t = fns.stripPronunciations(t); } catch (e) {} }
  return String(t || "").replace(/\s*\(\s*["“][^"”()]*["”]\s*\)/g, "").replace(/\s{2,}/g, " ").trim();
}
const bwMainAnswer = (sani) => bwDecode(sani).split(/[\[(<]/)[0].trim().replace(/[;:,.]+$/, "");
const bwTokens = (text) => (String(text || "").toLowerCase().match(/[\p{L}\p{N}'’]+/gu) || []).map((w) => w.replace(/['’]s$/, "")).filter(Boolean);
function bwSlice(q, cv, fns) {
  const text = bwText(q, fns);
  if (cv.power) { const pi = text.indexOf("(*)"); return pi < 0 ? [] : bwTokens(text.slice(0, pi)); }
  const words = bwTokens(text.replace(/\(\*\)/g, " "));
  const n = words.length; if (!n) return [];
  if (cv.lo <= 0 && cv.hi >= 100) return words;
  const a = Math.round((cv.lo / 100) * n), b = Math.round((cv.hi / 100) * n);
  return words.slice(a, Math.max(a + 1, b));
}
const BW_STOP = new Set(("a an the this that these those it its his her hers he she they them their theirs we us our you your i me my mine of in on at to for from with within without by as is are was were be been being am do does did done not no nor so or and but if then than because while during after before until once when where which who whom whose what why how all any both each few more most other some such only own same here there over under again further about above below between into through against up down out off very can will just should now points point name names named ftp identify gives give given made make makes making one two three four five six seven eight nine ten first second third often called also another may might must shall many much work works worked title titled known includes including include described describes describe used uses use using like unlike along man woman men women person people city country state nation work novel poem play opera symphony war battle king queen god goddess author authors poet poets composer composers writer writers artist artists painter sculptor novelist playwright philosopher thinker scientist character characters figure entity thing things wrote written writes have has had having").split(/\s+/));
const BW_PERSON = new Set(["Person", "Fictional Character", "Deity or Mythic Being", "Legendary or Scriptural Figure"]);
const BW_PLACE = new Set(["Place", "Place Type or Landform"]), BW_EVENT = new Set(["Event", "Period or Movement"]);
const BW_GROUP = new Set(["Organization or Company", "Group, Dynasty or Family", "People or Ethnic Group", "Musical Group or Band"]);
function bwType(tags) {
  let t = null;
  if (typeof tags === "string") { const m = /"answer_type"\s*:\s*\[\s*"((?:[^"\\]|\\.)*)"/.exec(tags); t = m ? m[1] : null; }
  else if (tags && tags.answer_type) t = tags.answer_type[0];
  if (!t) return "";
  if (/^Work:/.test(t)) return "work";
  return BW_PERSON.has(t) ? "person" : BW_PLACE.has(t) ? "place" : BW_EVENT.has(t) ? "event" : BW_GROUP.has(t) ? "group" : "thing";
}
// words, 2- and 3-word phrases: none starting or ending with a common word, none holding an
// answer word, a 1-letter word or a number (each word's checks worked out once)
function bwGrams(words, skip, emit) {
  const n = words.length, stop = new Uint8Array(n), bad = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const w = words[i]; stop[i] = BW_STOP.has(w) ? 1 : 0; bad[i] = skip.has(w) || w.length < 2 || /^\d+$/.test(w) ? 1 : 0; }
  for (let i = 0; i < n; i++) {
    const w = words[i];
    if (w.length >= 3 && !stop[i] && !bad[i]) emit(w);
    if (i + 2 > n || stop[i] || bad[i]) continue;
    if (!stop[i + 1] && !bad[i + 1]) emit(w + " " + words[i + 1]);
    if (i + 3 <= n && !stop[i + 2] && !bad[i + 1] && !bad[i + 2]) emit(w + " " + words[i + 1] + " " + words[i + 2]);
  }
}
function bwHash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0) || 1; }

// "a,b" or ["a","b"] -> ["a","b"]
const listParam = (v) => (Array.isArray(v) ? v : String(v == null ? "" : v).split(",")).map((x) => String(x).trim()).filter(Boolean);


// A powered question's main answer (folded), its other names and its category path never change for one question
// database: getAnswerPowers works them out once per question for the process (every visitor's on the website), not
// on every request (12,000 powers: 0.5 s of reading questions each time, 1.4 s the first)
const _apQ = new Map();
let _apQDb = null;
export class App {
  




  constructor(opts = {}) {
    this.dbPath = opts.dbPath || DEFAULT_DB_PATH;
    this.userDbPath = opts.userDbPath || DEFAULT_USER_DB_PATH;
    // Where a downloaded question database is installed (packaged app: userData;
    // dev: the repo's data/questions.db itself).
    this.dbInstallPath = opts.dbInstallPath || this.dbPath;
    this._dbUpd = { state: "idle" };   // background question-database update
    this._dbJob = null;
    // Where the default frequency lists are kept between launches (the app's
    // userData); unset = memory only (the website, tests).
    this.freqCacheDir = opts.freqCacheDir || null;

    this.questionDb = null;
    this.userData = null;
  }

  // (15.171) the question file, with its own cache folder in the app's data (its random-draw lists, browse orders and
  // per-question bytes, database.js _kept), so a launch reads them instead of scanning 2 GB again; the website's
  // query workers have theirs (server.js qDiskDir). One folder a database build: an older build's goes.
  _openQuestions() {
    const db = new QuestionDatabase(this.dbPath);
    if (!this.freqCacheDir || !this.previewOn()) return db;
    try {
      const st = statSync(this.dbPath), root = join(this.freqCacheDir, "qcache"), dir = join(root, `db-${st.size}-${Math.round(st.mtimeMs)}-c3`);
      mkdirSync(dir, { recursive: true });
      for (const d of readdirSync(root)) if (d !== `db-${st.size}-${Math.round(st.mtimeMs)}-c3`) { try { rmSync(join(root, d), { recursive: true, force: true }); } catch {} }
      db.cacheDir = dir;
      // a build seen for the first time: its lists are made a piece at a time while the app sits idle (each piece a
      // fraction of a second, with a pause between), so the first Tossups, search sort or category draw doesn't wait
      if (!existsSync(join(dir, "warm-done"))) this._warmQuestions(db, dir);
    } catch {}
    return db;
  }
  _warmQuestions(db, dir) {
    clearTimeout(this._warmT);
    let i = 0;
    const step = () => {
      if (this.questionDb !== db) return;   // swapped for another file meanwhile
      let more = false;
      try { more = db.warmRandom(i++); } catch { more = true; }
      if (more) this._warmT = setTimeout(step, 250);
      else { try { writeFileSync(join(dir, "warm-done"), String(Date.now())); } catch {} }
    };
    this._warmT = setTimeout(step, 12000);
    if (this._warmT.unref) this._warmT.unref();
  }

  init() {
    this.userData = new UserData(this.userDbPath);   // (first: whether this is a tester's app decides the question cache)
    this.questionDb = this._openQuestions();
    return this;
  }
  // (15.171) a tester's app: the account signed in here has the website's "preview" feature (kept from its last sign-in).
  // Today's app changes are theirs only until they open to everyone (PREVIEW_ONLY).
  previewOn() {
    if (!PREVIEW_ONLY) return true;
    try { const c = this.userData && this._cloud(); return !!(c && c.user && Array.isArray(c.user.features) && c.user.features.includes("preview")); } catch { return false; }
  }

  close() {
    if (this.questionDb) this.questionDb.close();
    if (this.userData) this.userData.close();
  }

  getTossup(id) {
    return this._withHidden(this.questionDb.getTossup(id));
  }

  getBonus(id) {
    return this._withHidden(this.questionDb.getBonus(id));
  }

  // The practice page judges answers itself (src/renderer/judge.js, built from answerChecker.js)
  // and needs a question's hidden answers for that — so every question handed out carries them:
  // `_hidden` (null when it has none). Judging here still reads them from the database.
  _withHidden(q) {
    if (q && typeof q === "object" && q.id != null && !Object.prototype.hasOwnProperty.call(q, "_hidden")) {
      try { q._hidden = this.questionDb.getHiddenAnswers ? this.questionDb.getHiddenAnswers(q.id) : null; } catch { q._hidden = null; }
    }
    // the event running now: its item says so (_pumpkin, by its first name; a bonus never is one)
    if (q && typeof q === "object" && q.id != null && q.leadin === undefined && q.parts === undefined && eventItemNow(q.id)) q._pumpkin = true;
    return q;
  }
  _rowsWithHidden(r) {
    if (r && Array.isArray(r.rows)) r.rows.forEach((q) => this._withHidden(q));
    return r;
  }

  // A saved (type, id) whose question may have changed type: 28 former tossup
  // ids now live in bonuses (brief §0.6). Returns { type, question } or null.
  getQuestionAny(id, type) {
    const first = type === "bonus" ? "bonus" : "tossup";
    const look = (t) => (t === "bonus" ? this.questionDb.getBonus(id) : this.questionDb.getTossup(id));
    let q = look(first);
    if (q) return { type: first, question: q };
    const other = first === "bonus" ? "tossup" : "bonus";
    q = look(other);
    return q ? { type: other, question: q } : null;
  }

  getStarredItems(type) {
    const items = [];
    for (const s of this.userData.getStarredQuestions(type || null)) {
      const hit = this.getQuestionAny(s.question_id, s.type);
      if (hit) items.push({ ...s, type: hit.type, question: hit.question });
    }
    return items;
  }

  queryTossups(filters) {
    const f = this._scopeToStarred(filters, "tossup");
    return f ? this._rowsWithHidden(this.questionDb.queryTossups(f)) : { rows: [], total: 0 };
  }

  queryBonuses(filters) {
    const f = this._scopeToStarred(filters, "bonus");
    return f ? this._rowsWithHidden(this.questionDb.queryBonuses(f)) : { rows: [], total: 0 };
  }

  // Database browse/search honour starredOnly WITHOUT dropping the other
  // filters. (_resolveStarredFilter keeps only the category ones — right for
  // practice draws, wrong for a search that also filters by year, set, sort…)
  // The starred table is profile-scoped.
  _scopeToStarred(filters = {}, type) {
    if (!filters || !filters.starredOnly) return filters;
    const ids = this.userData.getStarredQuestions(type).map((s) => s.question_id);
    return ids.length ? { ...filters, ids } : null;
  }

  getRandomTossup(filters) {
    const resolved = this._resolveStarredFilter(filters, "tossup");
    if (resolved === null) return undefined;
    return this._withHidden(this.questionDb.getRandomTossup(resolved));
  }

  getRandomBonus(filters) {
    const resolved = this._resolveStarredFilter(filters, "bonus");
    if (resolved === null) return undefined;
    return this._withHidden(this.questionDb.getRandomBonus(resolved));
  }

  




  _resolveStarredFilter(filters = {}, type) {
    if (!filters.starredOnly) return filters;
    const starred = this.userData.getStarredQuestions(type);
    const ids = starred.map((s) => s.question_id);
    if (ids.length === 0) return null;
    return {
      ids,
      random: filters.random,
      limit: filters.limit,
      offset: filters.offset,
      categories: filters.categories,
      subcategories: filters.subcategories,
      alternateSubcategories: filters.alternateSubcategories,
      categoryIds: filters.categoryIds,
      cleanOnly: filters.cleanOnly,
      tags: filters.tags,
    };
  }

  // Tag vocabulary (every value per family, with counts) — cached next to the
  // user database so it is computed once per question-database build.
  getTagVocab() {
    let cacheFile = null;
    try { cacheFile = join(dirname(this.userDbPath), "tag-vocab.json"); } catch { cacheFile = null; }
    return this.questionDb.getTagVocab ? this.questionDb.getTagVocab(cacheFile) : { tags: {} };
  }

  // "Narrow by" tags for a search / filter set; type tossups | bonuses.
  getTagFacets(type, query, filters) {
    const t = type === "bonuses" || type === "bonus" ? "bonus" : "tossup";
    const f = this._scopeToStarred(filters, t);
    if (!f) return { facets: [], exact: true, sampled: 0 };
    return this.questionDb.getTagFacets ? this.questionDb.getTagFacets(t === "bonus" ? "bonuses" : "tossups", query || "", f) : { facets: [], exact: true, sampled: 0 };
  }

  searchTossups(query, filters) {
    const f = this._scopeToStarred(filters, "tossup");
    return f ? this.questionDb.searchTossups(query, f) : { rows: [], total: 0 };
  }

  searchBonuses(query, filters) {
    const f = this._scopeToStarred(filters, "bonus");
    return f ? this.questionDb.searchBonuses(query, f) : { rows: [], total: 0 };
  }

  getSets() {
    return this.questionDb.getSets();
  }

  getSetById(id) {
    return this.questionDb.getSetById(id);
  }

  getSetPackets(setName) {
    return this.questionDb.getSetPacketNumbers(setName);
  }

  getPacketsForSet(setName) {
    return this.questionDb.getPacketsForSet(setName);
  }

  getPacketContent(setName, packetNumber) {
    const pc = this.questionDb.getPacketContent(setName, packetNumber);
    if (pc) { (pc.tossups || []).forEach((q) => this._withHidden(q)); (pc.bonuses || []).forEach((q) => this._withHidden(q)); }
    return pc;
  }

  getCategoryTree(type) {
    // the subtree counts, when counted here, kept beside the frequency lists for this build
    return this.questionDb.getCategoryTree(type === "bonuses" ? "bonuses" : "tossups", this.freqCacheDir ? join(this.freqCacheDir, "cat-counts.json") : null);
  }

  getDbInfo() {
    const m = (k) => (this.questionDb.getMeta ? this.questionDb.getMeta(k) : null);
    return { schema: this.questionDb.v2 ? 2 : 1, mode: m("source_mode") || null, tree: m("tree_spec_version") || null, built: m("built_at") || null,
      topics: !!this.questionDb.hasTopics, multiCategories: !!this.questionDb.hasMultiCats };
  }

  // /api/frequent-answers for both transports. Category/subcategory NAMES are
  // the old contract (plugins); otherwise nodeIds (or one nodeId) pick subtrees
  // and the list is paged: { answers, total, max }.
  // GET /api/analysis/buzzwords: Buzzwords' scan over the tossups matching `filters`, words from
  // the clue range { lo, hi } (percent) or { power } (before the power mark) →
  // { v, n: questions read, answers: [name], types: [type per answer], cands: [[word, answer #,
  // times with that answer, times seen]] } — every word or phrase seen 2+ times whose top answer
  // has 60%+ of its sightings (the plugin's knobs filter from there). Cached per scope; it lets
  // other requests through every few thousand questions (the app's backend stays responsive).
  async buzzwordsApi(filters = {}, clue = {}) {
    const cv = { lo: Math.max(0, Math.min(100, parseInt(clue.lo, 10) || 0)), hi: Math.max(0, Math.min(100, clue.hi == null || clue.hi === "" ? 100 : parseInt(clue.hi, 10))), power: clue.power === true || clue.power === "1" || clue.power === "true" };
    if (isNaN(cv.hi)) cv.hi = 100;
    if (cv.lo > cv.hi) [cv.lo, cv.hi] = [cv.hi, cv.lo];
    const f = { ...filters }; delete f.limit; delete f.offset; delete f.random; delete f.sort;
    const scoped = !!((f.categoryIds && f.categoryIds.length) || (f.categories && f.categories.length));
    const key = JSON.stringify([BW_VERSION, f, cv, ...(scoped ? [CAT_RULE] : [])]);
    this._bwCache = this._bwCache || new Map();
    const hit = this._bwCache.get(key);
    if (hit) { this._bwCache.delete(key); this._bwCache.set(key, hit); return hit; }
    const disk = this._bwDisk(key);
    if (disk) { this._bwCache.set(key, Promise.resolve(disk)); return disk; }
    const appJs = join(this.rendererDir || join(__dirname, "..", "renderer"), "app.js");
    const fns = bwAppText(existsSync(appJs) ? appJs : join(__dirname, "..", "renderer", "app.js"));
    const p = this._buzzwords(f, cv, fns);
    p.then((r) => this._bwDisk(key, r), () => {});
    this._bwCache.set(key, p);
    p.catch(() => { if (this._bwCache.get(key) === p) this._bwCache.delete(key); });
    while (this._bwCache.size > 12) this._bwCache.delete(this._bwCache.keys().next().value);
    return p;
  }
  // a scan kept on disk (the app: userData/bw-cache; the website's workers: their cache folder)
  // for this question database build — the newest 40; another build's go
  _bwDisk(key, value) {
    if (!this.freqCacheDir) return null;
    const dir = join(this.freqCacheDir, "bw-cache");
    const build = String(this.getDbInfo().built || "v1").replace(/[^A-Za-z0-9_.-]/g, "_");
    const prefix = `${build}-`, name = prefix + createHash("sha1").update(key).digest("hex").slice(0, 20) + ".json";
    try {
      if (value === undefined) { const r = JSON.parse(readFileSync(join(dir, name), "utf8")); return r && r.v === BW_VERSION && Array.isArray(r.cands) ? r : null; }
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name + ".tmp"), JSON.stringify(value));
      renameSync(join(dir, name + ".tmp"), join(dir, name));
      const files = readdirSync(dir).filter((x) => x.endsWith(".json"));
      for (const x of files) if (!x.startsWith(prefix)) { try { unlinkSync(join(dir, x)); } catch {} }
      const mine = files.filter((x) => x.startsWith(prefix));
      if (mine.length > 40) mine.map((x) => ({ x, t: statSync(join(dir, x)).mtimeMs })).sort((a, b) => a.t - b.t).slice(0, mine.length - 40).forEach((o) => { try { unlinkSync(join(dir, o.x)); } catch {} });
    } catch { return null; }
    return null;
  }
  async _buzzwords(f, cv, fns) {
    const total = this.getCount("tossups", f);
    let slots = 1 << 20; while (slots < total * 48 && slots < (1 << 24)) slots <<= 1;
    // Q: the question a word was last counted in — each word counts once per question (the plugin
    // kept a Set per question for that)
    const H = new Uint32Array(slots), A = new Int32Array(slots), Q = new Int32Array(slots), MASK = slots - 1, LIMIT = Math.floor(slots * 0.75);
    let used = 0, aid = 0, qn = 0;
    const stats = new Map(), ansIds = new Map(), disp = [], types = [];
    const see = (g) => {
      const st = stats.get(g);
      if (st !== undefined) {
        if (st === 0 || st.q === qn) return;
        st.q = qn;
        st.t++;
        if (st.m === null) {
          if (st.ba === aid) { st.b++; return; }
          st.m = [st.ba, st.b, aid, 1];
        } else {
          const m = st.m; let i = 0;
          while (i < m.length && m[i] !== aid) i += 2;
          if (i < m.length) { const c = ++m[i + 1]; if (c > st.b) { st.b = c; st.ba = aid; } } else m.push(aid, 1);
        }
        if (st.t >= 12 && st.b * 3 < st.t) stats.set(g, 0);
        return;
      }
      const h = bwHash(g); let j = h & MASK;
      while (H[j] !== 0) {
        if (H[j] === h) {
          if (Q[j] === qn) return;
          const a0 = A[j]; stats.set(g, a0 === aid ? { t: 2, b: 2, ba: aid, m: null, q: qn } : { t: 2, b: 1, ba: a0, m: [a0, 1, aid, 1], q: qn }); return;
        }
        j = (j + 1) & MASK;
      }
      if (used < LIMIT) { H[j] = h; A[j] = aid; Q[j] = qn; used++; }
    };
    let n = 0;
    for (const q of this.questionDb.iterateTossupText(f)) {
      if (++n % 3000 === 0) await new Promise((r) => setImmediate(r));
      const full = bwMainAnswer(q.answer_sanitized);
      if (!full) continue;
      const k = full.toLowerCase(); let id = ansIds.get(k);
      if (id === undefined) { id = disp.length; ansIds.set(k, id); disp.push(full); types.push(null); }
      aid = id;
      const bt = bwType(q.tags);
      if (bt) { const tt = types[id] || (types[id] = {}); tt[bt] = (tt[bt] || 0) + 1; }
      qn++;
      bwGrams(bwSlice(q, cv, fns), new Set(bwTokens(q.answer_sanitized)), see);
    }
    const cands = [], used2 = new Map(), answers = [], atypes = [];
    stats.forEach((st, g) => {
      if (st === 0 || st.t < 2 || st.b < 0.6 * st.t) return;
      let ai = used2.get(st.ba);
      if (ai === undefined) {
        ai = answers.length; used2.set(st.ba, ai); answers.push(disp[st.ba]);
        const tt = types[st.ba]; let best = "thing", bn = 0;
        if (tt) for (const x in tt) if (tt[x] > bn) { bn = tt[x]; best = x; }
        atypes.push(tt ? best : "");
      }
      cands.push([g, ai, st.b, st.t]);
    });
    return { v: BW_VERSION, n, answers, types: atypes, cands };
  }

  // answerTypes: a JSON list (or a list) of answer types, "Work: *" for every work (database.js getAnswerLinesForFreq)
  frequentAnswersApi({ category, subcategory, alternateSubcategory, limit, qtype, nodeId, nodeIds, offset, answerTypes } = {}) {
    const lim = Math.max(1, Math.min(2000, parseInt(limit) || 50));
    const type = qtype === "bonus" || qtype === "both" ? qtype : "tossup";
    if (category || subcategory || alternateSubcategory) {
      return { answers: this.getFrequentAnswers(category || null, subcategory || null, alternateSubcategory || null, lim, type, nodeId || null) };
    }
    const ids = (Array.isArray(nodeIds) ? nodeIds : String(nodeIds || nodeId || "").split(",")).map(String).filter(Boolean);
    let at = answerTypes;
    if (typeof at === "string") { try { at = JSON.parse(at); } catch { at = []; } }
    at = [...new Set((Array.isArray(at) ? at : []).map((t) => String(t).trim().slice(0, 60)).filter(Boolean))].sort().slice(0, 40);
    return this.getFrequentAnswersPage({ qtype: type, nodeIds: ids, offset: parseInt(offset) || 0, limit: lim, answerTypes: at });
  }

  // ── Topic tags (the 2026-10-28 build, brief §5.1). The app shows them only with Settings → Tags → Topic tags on,
  // and never while a question is being played (they give answers away). Aliases are for finding tags only. ──
  topicSearch({ q, kinds, limit, offset } = {}) {
    const db = this.questionDb;
    if (!db.searchTopicTags) return { tags: [], total: 0 };
    return db.searchTopicTags(String(q || "").slice(0, 120), { kinds: listParam(kinds), limit: parseInt(limit) || 30, offset: parseInt(offset) || 0 });
  }
  topicTag({ id } = {}) {
    return { tag: this.questionDb.getTopicTag ? this.questionDb.getTopicTag(String(id || "")) : null };
  }
  topicsFor({ type, ids } = {}) {
    return { topics: this.questionDb.topicTagsFor ? this.questionDb.topicTagsFor(type === "bonus" ? "bonus" : "tossup", listParam(ids)) : {} };
  }
  topicClues({ id, qtype, role, offset, limit } = {}) {
    if (!this.questionDb.topicTagClues) return { clues: [], total: 0 };
    return this.questionDb.topicTagClues(String(id || ""), { qtype: qtype === "bonus" ? "bonus" : "tossup", role: ["about", "mention"].includes(role) ? role : "any", offset: parseInt(offset) || 0, limit: parseInt(limit) || 25 });
  }
  // The tags most questions carry in some categories, paged like the answer lists (the whole list is built once,
  // kept in memory and on disk per database build): { tags, total, max }
  topicFrequent({ qtype, nodeIds, role, kinds, offset, limit } = {}) {
    const db = this.questionDb;
    if (!db.topicTagCounts) return { tags: [], total: 0, max: 0 };
    const type = qtype === "bonus" || qtype === "both" ? qtype : "tossup";
    const r = ["about", "answer", "theme", "mention"].includes(role) ? role : "any";
    const ks = listParam(kinds).filter((k) => /^[a-z ]{2,20}$/.test(k)).sort();
    const ids = [...new Set(listParam(nodeIds))].sort();
    const name = `topics-${type}-${r}${ks.length ? "-" + ks.join("+").replace(/ /g, "_") : ""}`;
    const key = name + "|" + ids.join(",");
    const cache = db._topicFreqCache || (db._topicFreqCache = new Map());
    let list = cache.get(key);
    if (list) { cache.delete(key); cache.set(key, list); }
    else {
      list = this._freqDisk(name, undefined, ids);
      if (!list) { list = db.topicTagCounts({ qtype: type, nodeIds: ids, role: r, kinds: ks.length ? ks : null, limit: 2000 }); this._freqDisk(name, list, ids); }
      cache.set(key, list);
      while (cache.size > 24) cache.delete(cache.keys().next().value);
    }
    const off = Math.max(0, parseInt(offset) || 0), lim = Math.max(1, Math.min(200, parseInt(limit) || 50));
    return { tags: list.slice(off, off + lim), total: list.length, max: list.length ? list[0].count : 0 };
  }
  // This profile's tossups by topic: how it does on the answers' tags (about) and the themes, and by canon tier:
  // { tiers: [{ tier, heard, correct, powers }], strong, weak, themesStrong, themesWeak, missedCanon }
  topicStats() {
    const db = this.questionDb;
    if (!db.hasTopics) return { available: false };
    const per = new Map();   // question id -> { heard, correct, powers, lastWrong }
    for (const e of this._historyAll()) {
      if (!e || e.type !== "tossup" || !e.question_id || e.skipped || e.given_answer === "(skipped)") continue;
      const o = per.get(e.question_id) || { heard: 0, correct: 0, powers: 0, last: 0, lastWrong: false };
      o.heard++; if (e.correct) o.correct++; if (e.correct && e.points >= 15) o.powers++;
      const t = Number(e.timestamp) || 0; if (t >= o.last) { o.last = t; o.lastWrong = !e.correct; }
      per.set(e.question_id, o);
    }
    const ids = [...per.keys()];
    if (!ids.length) return { available: true, heard: 0 };
    const tiers = new Map(), canonOf = db.topicCanonOf ? db.topicCanonOf(ids) : new Map();
    for (const [qid, o] of per) {
      const tier = canonOf.get(qid); if (!tier) continue;
      const a = tiers.get(tier) || { tier, heard: 0, correct: 0, powers: 0 };
      a.heard += o.heard; a.correct += o.correct; a.powers += o.powers; tiers.set(tier, a);
    }
    const pairs = db.topicPairsRoles ? db.topicPairsRoles("tossup", ids, ["about", "theme", "answer"]) : null;
    const tally = (role) => {
      const acc = new Map();
      for (const [qid, tid] of pairs ? pairs[role] : db.topicPairs("tossup", ids, role)) {
        const o = per.get(qid); if (!o) continue;
        const a = acc.get(tid) || { tid, heard: 0, correct: 0, powers: 0, questions: 0 };
        a.heard += o.heard; a.correct += o.correct; a.powers += o.powers; a.questions++; acc.set(tid, a);
      }
      return [...acc.values()].filter((a) => a.questions >= 3);
    };
    const name = (list) => { const m = db._tagsByTid(list.map((a) => a.tid)); return list.map((a) => ({ ...m.get(a.tid), heard: a.heard, correct: a.correct, powers: a.powers, questions: a.questions })).filter((x) => x.id); };
    const rate = (a) => a.correct / a.heard;
    const about = tally("about"), themes = tally("theme");
    // strongest: right at least two times in three; weakest: under that, and never the same tag in both
    const best = (l) => name(l.filter((a) => rate(a) >= 2 / 3).sort((a, b) => rate(b) - rate(a) || b.heard - a.heard).slice(0, 8));
    const worst = (l) => name(l.filter((a) => rate(a) < 2 / 3).sort((a, b) => rate(a) - rate(b) || b.heard - a.heard).slice(0, 8));
    // canon answers still missed (last time wrong), most common answers first
    const missedIds = ids.filter((id) => per.get(id).lastWrong && canonOf.get(id) && ["core", "common"].includes(canonOf.get(id)));
    const missed = new Map();
    const missedSet = new Set(missedIds);
    for (const [qid, tid] of pairs ? pairs.answer.filter((p) => missedSet.has(p[0])) : db.topicPairs("tossup", missedIds, "answer")) { const a = missed.get(tid) || { tid, misses: 0 }; a.misses++; missed.set(tid, a); }
    const mm = db._tagsByTid([...missed.keys()]);
    return { available: true, heard: ids.length, tiers: ["core", "common", "uncommon", "rare", "unique"].map((t) => tiers.get(t) || { tier: t, heard: 0, correct: 0, powers: 0 }),
      strong: best(about), weak: worst(about), themesStrong: best(themes), themesWeak: worst(themes),
      missedCanon: [...missed.values()].sort((a, b) => b.misses - a.misses).slice(0, 24).map((a) => ({ ...mm.get(a.tid), misses: a.misses })).filter((x) => x.id) };
  }

  // The whole merged list for (qtype, subtrees) is built once (~2 s over every
  // tossup) and kept on the open database, so every later page is instant.
  getFrequentAnswersPage({ qtype = "tossup", nodeIds = [], offset = 0, limit = 50, answerTypes = [] } = {}) {
    const db = this.questionDb;
    const ids = [...new Set(nodeIds.map(String).filter(Boolean))].sort();
    const at = answerTypes || [];
    // an answer type's list is a list of its own (memory and disk: "tossup-at<its hash>")
    const name = at.length ? qtype + "-at" + createHash("sha1").update(at.join("\u0001")).digest("hex").slice(0, 10) : qtype;
    const key = name + "|" + ids.join(",");
    const cache = db._freqCache || (db._freqCache = new Map());
    let list = cache.get(key);
    if (list) { cache.delete(key); cache.set(key, list); }
    else {
      // a list takes 1–3 s to build (much longer on the website's small server), so
      // every one built is kept on disk per database build — the whole-database ones
      // and each category pick — for every later page, process and restart
      list = this._freqDisk(name, undefined, ids);
      if (!list) {
        list = this._frequencyRows(null, null, null, qtype, ids.length ? ids : null, FREQ_MAX, at);
        this._freqDisk(name, list, ids);
      }
      cache.set(key, list);
      while (cache.size > 12) cache.delete(cache.keys().next().value);
    }
    const off = Math.max(0, offset | 0);
    return { answers: list.slice(off, off + limit), total: list.length, max: list.length ? list[0].count : 0 };
  }

  // read (list omitted) or write the on-disk copy of a whole-database list
  _freqDisk(qtype, list, ids = []) {
    if (!this.freqCacheDir) return null;
    const FREQ_VERSION = 1;   // bump when the list-building rules change
    const dir = join(this.freqCacheDir, "freq-cache");
    const build = String(this.getDbInfo().built || "v1").replace(/[^A-Za-z0-9_.-]/g, "_");
    const prefix = `${FREQ_VERSION}-${build}-`;
    const pick = ids && ids.length ? "-" + createHash("sha1").update(ids.join(",") + "|" + CAT_RULE).digest("hex").slice(0, 16) : "";
    const name = `${prefix}${qtype}${pick}.json`;
    try {
      if (!list) { const l = JSON.parse(readFileSync(join(dir, name), "utf8")); return Array.isArray(l) ? l : null; }
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name + ".tmp"), JSON.stringify(list));
      renameSync(join(dir, name + ".tmp"), join(dir, name));
      // another database build's lists go; category picks: the newest 600 stay
      const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
      for (const f of files) if (!f.startsWith(prefix)) { try { unlinkSync(join(dir, f)); } catch {} }
      const picks = files.filter((f) => f.startsWith(prefix) && /-[0-9a-f]{16}\.json$/.test(f));
      if (picks.length > 600) picks.map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs })).sort((a, b) => a.t - b.t).slice(0, picks.length - 600).forEach((x) => { try { unlinkSync(join(dir, x.f)); } catch {} });
    } catch { return null; }
    return null;
  }

  getFrequentAnswers(category, subcategory, alternateSubcategory, limit = 50, qtype = "tossup", nodeId = null) {
    return this._frequencyRows(category, subcategory, alternateSubcategory, qtype, nodeId, limit);
  }

  _frequencyRows(category, subcategory, alternateSubcategory, qtype, nodeId, limit, answerTypes) {
    let rows = [];
    const at = answerTypes && answerTypes.length ? answerTypes : null;
    const isType = (v) => at.some((t) => (t.endsWith("*") ? String(v).startsWith(t.slice(0, -1)) : v === t));
    if (qtype !== "bonus") {
      rows = this.questionDb.getAnswerLinesForFreq(category, subcategory, alternateSubcategory, nodeId, at);
    }
    if (qtype === "bonus" || qtype === "both") {
      for (const r of this.questionDb.getBonusAnswerLinesForFreq(category, subcategory, alternateSubcategory, nodeId, at)) {
        let raw, sani;
        try { raw = JSON.parse(r.answers || "[]"); } catch { raw = []; }
        try { sani = JSON.parse(r.answers_sanitized || "[]"); } catch { sani = []; }
        // a bonus's answer types go part by part: only its parts of the type count (when the list doesn't line up
        // with the parts, which part is which isn't known, so none)
        let types = null;
        if (at) { try { types = (JSON.parse(r.tags || "{}") || {}).answer_type; } catch { types = null; } if (!Array.isArray(types) || types.length !== sani.length) continue; }
        for (let i = 0; i < sani.length; i++) {
          if (sani[i] && (!types || isType(types[i]))) rows.push({ answer: raw[i] || "", answer_sanitized: sani[i] });
        }
      }
    }
    // people by name: a person's required part is the surname, so "Williams" was Tennessee, William Carlos and Roger
    // at once. Listing people only, each goes by the name its line starts with ("Tennessee Williams")
    return this._countPrimaryAnswers(rows, limit, { fullNames: !!at && at.length === 1 && at[0] === "Person" });
  }

  // the name an answer line starts with ("Giacomo (Antonio …) Puccini [or …]" → "Giacomo Puccini") when it holds
  // the required part (`req`) and is a name's length; else ""
  _leadName(sani, req) {
    const lead = String(sani || "").split(/[\[;]/)[0].replace(/\([^)]*\)/g, " ").replace(/["\u201c\u201d]/g, "").replace(/\s+/g, " ").trim().replace(/[;:,.]+$/, "");
    const words = lead.split(" ");
    if (!lead || words.length < 2 || words.length > 5 || lead.length > 40 || /\b(prompt|accept|or|do not)\b/i.test(lead)) return "";
    const last = String(req || "").toLowerCase().split(" ").pop();
    return last && lead.toLowerCase().split(" ").includes(last) ? lead : "";
  }

  _countPrimaryAnswers(rows, limit, opts = {}) {
    const JUNK = /\b(word ?forms?|equivalents?|underlined|synonyms?|obvious|either|etc|portions?|reasonable|anything|spellings?|pronunciations?|descriptions?|abbreviations?|partial|answers?|orders?|variants?|the above|any of)\b/i;
    const counts = new Map();
    for (const r of rows) {
      const sani = r.answer_sanitized || "";
      let display;
      try { display = primaryAnswer(r.answer || "", sani); } catch { display = ""; }
      if (!display) display = sani.split(/[\[(]/)[0].trim();
      display = display.replace(/[;:,.]+$/, "").trim();
      if (opts.fullNames && display) display = this._leadName(sani, display) || display;
      if (!display || display.length > 80 || JUNK.test(display)) continue;
      const key = frequencyKey(display);
      if (!key) continue;
      const e = counts.get(key) || { display, count: 0 };
      e.count++;
      counts.set(key, e);
    }
    const sorted = [...counts.values()].sort((a, b) => b.count - a.count);
    const cand = sorted.slice(0, Math.min(sorted.length, limit + 400));
    const buckets = new Map();
    const merged = [];
    for (const e of cand) {
      const keys = similarityKeys(e.display);
      const bk = keys.k.slice(0, 2);
      let reps = buckets.get(bk);
      if (!reps) { reps = []; buckets.set(bk, reps); }
      // compared against each group's FIRST answer, as before (keys fixed at creation)
      const rep = reps.find((r) => similarKeysMatch(r.keys, keys));
      if (rep) { if (e.count > rep.count) rep.display = e.display; rep.count += e.count; }
      else { const ne = { display: e.display, count: e.count, keys }; reps.push(ne); merged.push(ne); }
    }
    return merged.sort((a, b) => b.count - a.count).slice(0, limit).map((e) => ({ answer: e.display, count: e.count }));
  }

  getCategories(type) {
    return this.questionDb.getCategories(type);
  }

  getSubcategories(type, category) {
    return this.questionDb.getSubcategories(type, category);
  }

  getAlternateSubcategories(type, category, subcategory) {
    return this.questionDb.getAlternateSubcategories(type, category, subcategory);
  }

  getCount(type, filters) {
    const resolved = this._resolveStarredFilter(filters, type === "tossups" ? "tossup" : "bonus");
    if (resolved === null) return 0;
    if (type === "tossups") return this.questionDb.getTossupCount(resolved);
    return this.questionDb.getBonusCount(resolved);
  }

  checkTossupAnswer(userAnswer, tossup) {
    return checkAnswer(
      userAnswer,
      tossup.answer,
      tossup.answer_sanitized
    );
  }

  checkBonusParts(userAnswers, bonus) {
    return checkBonus(userAnswers, bonus);
  }

  // Extra judging inputs from the new database (brief §6, §7): pieces that
  // together form ONE required answer, and the hidden answer key. The key is
  // read here, in the main process, and never leaves it.
  _judgeOpts(q, part = null) {
    const out = {};
    try {
      const flags = typeof q.flags === "string" ? JSON.parse(q.flags || "[]") : (q.flags || []);
      const joint = [];
      for (const f of flags) {
        if (!f || f.code !== "JOINTLY_REQUIRED_PIECES") continue;
        const m = /pieces '(.+?)' \+ '(.+?)' in the (?:part (\d+) )?answer line/.exec(f.detail || "");
        if (m && (m[3] ? Number(m[3]) : null) === (part == null ? null : part + 1)) joint.push([m[1], m[2]]);
      }
      if (joint.length) out.jointPieces = joint;
    } catch { /* no flags */ }
    try {
      const h = this.questionDb.getHiddenAnswers ? this.questionDb.getHiddenAnswers(q.id) : null;
      let slot = h;
      if (part != null) {
        // aligned with the bonus's answers; a length mismatch means skip (brief §7)
        const n = Array.isArray(q.answers) ? q.answers.length : JSON.parse(q.answers || "[]").length;
        slot = Array.isArray(h) && h.length === n ? h[part] : null;
      }
      if (slot && typeof slot === "object" && !Array.isArray(slot)) out.hidden = slot;
    } catch { /* none */ }
    Object.assign(out, answerContext(q, part));   // J12 "too general": a name / title? the other parts' answers
    out.otherName = (text) => this._isOtherName(q, part, text);   // J10 at strictness 20
    return out;
  }

  // Extra words at strictness 20 are fine when they're another name for this same answer: accepted on at least two
  // other answer lines whose main answer is this one, and on at least 15% of all its lines ("magnitude" for absolute
  // value, 3 of 15; not "cranes" for birds, 2 of 223, a more specific answer some lines take). Only asked when the
  // extra words are all that stands between the response and an accept.
  _isOtherName(q, part, text) {
    const list = (v) => { if (Array.isArray(v)) return v; try { const a = JSON.parse(v || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
    const al = part == null ? q.answer : list(q.answers)[part], sa = part == null ? q.answer_sanitized : list(q.answers_sanitized)[part];
    let main = "";
    try { main = normalizeText(primaryAnswer(al || "", sa || "")); } catch { return false; }
    const want = normalizeText(String(text || ""));
    if (!main || !want || want === main) return false;
    const key = main + "\u0000" + want;
    const memo = (this._otherNames ||= new Map());
    if (memo.has(key)) return memo.get(key);
    let lines = 1, n = 0;   // this line, and the others with this main answer; how many of them accept `want`
    for (const r of this.questionDb.answerLinesWith ? this.questionDb.answerLinesWith([main], 3000) : []) {
      if (r.id === q.id) continue;
      try {
        const low = normalizeText(r.sanitized);
        if (!low.startsWith(main) && !low.includes(" " + main)) continue;
        if (normalizeText(primaryAnswer(r.answer, r.sanitized)) !== main) continue;
        lines++;
        if (low.includes(want) && parseDirectives(r.answer, r.sanitized).accept.some((x) => normalizeText(x) === want)) n++;
      } catch { /* an odd line */ }
    }
    const ok = n >= 2 && n / lines >= 0.15;
    if (memo.size > 5000) memo.clear();
    memo.set(key, ok);
    return ok;
  }

  // One bonus part, judged exactly as check-bonus judges it (the part's hidden
  // answers / joint pieces included) — the per-part reveal and prompt round.
  // `previous` = the answer that drew a prompt, for the follow-up judgement.
  evaluateBonusPart(userAnswer, bonus, part, strictness = 10, previous = null) {
    let answers = [], san = [];
    try { answers = JSON.parse(bonus.answers || "[]"); } catch {}
    try { san = JSON.parse(bonus.answers_sanitized || "[]"); } catch {}
    if (!(part >= 0 && part < answers.length)) return null;
    return evaluateAnswer(userAnswer, answers[part], san[part] || "", strictness,
      { ...this._bonusPartPos(bonus, part), ...this._judgeOpts(bonus, part), ...(previous ? { previous } : {}) });
  }

  // A bonus part is judged as read to its end: the leadin plus that part.
  _bonusPartPos(bonus, part) {
    let parts = [];
    try { parts = JSON.parse(bonus.parts_sanitized || "[]"); } catch {}
    const fullText = [bonus.leadin_sanitized || "", parts[part] || ""].filter(Boolean).join(" ");
    return { readText: fullText, fullText, readLen: fullText.length };
  }

  evaluateTossup(userAnswer, tossup, strictness = 10, buzzPosition = null, previous = null) {
    const pos = this._readPos(tossup, buzzPosition);
    return evaluateAnswer(userAnswer, tossup.answer, tossup.answer_sanitized, strictness,
      { ...pos, ...this._judgeOpts(tossup), ...(previous ? { previous } : {}) });
  }

  // buzzPosition indexes question_sanitized AS STORED, "(*)" included (the
  // renderer, power scoring and recorded buzz_position all count that way);
  // the judge reads the text with the mark removed. No position = read to the
  // end; fullText is always given so timing markers ("until X is read") resolve.
  _readPos(tossup, buzzPosition) {
    const raw = tossup.question_sanitized || tossup.question || "";
    let n = buzzPosition == null ? raw.length : Math.max(0, Math.min(raw.length, buzzPosition));
    const mark = n > 0 ? raw.lastIndexOf("(*)", n - 1) : -1;
    if (mark >= 0 && n < mark + 3) n = mark;   // a buzz inside the mark is at it
    const readText = raw.slice(0, n).replace(/\(\*\)/g, "");
    return { readText, fullText: raw.replace(/\(\*\)/g, ""), readLen: readText.length };
  }

  evaluateAnswerLine(userAnswer, answerline, sanitized, strictness = 10, previous = null) {
    return evaluateAnswer(userAnswer, answerline, sanitized, strictness, previous ? { previous } : undefined);
  }

  _normManual(list) {
    return (list || []).map((m) => (typeof m === "string" ? { id: m, type: "tossup", at: 0 } : m));
  }
  addReviewManual(questionId, type) {
    const ids = this._normManual(this.userData.getReviewManual());
    const dAt = (this.userData.getReviewDismissedMap() || {})[questionId] || 0;
    const at = Math.max(Date.now(), dAt + 1);
    if (!ids.some((m) => m.id === questionId)) ids.unshift({ id: questionId, type: type || "tossup", at });
    this.userData.setReviewManual(ids.slice(0, 1000));
    return { ok: true, count: ids.length };
  }

  removeReviewManual(questionId) {
    this.userData.setReviewManual(this._normManual(this.userData.getReviewManual()).filter((m) => m.id !== questionId));
    return { ok: true };
  }

  clearReview() {
    // (the powered-mode queue holds the other one: "Remove all" clears either)
    const q = this.getReviewQueue({ limit: Infinity, power: true });
    this.userData.setReviewDismissed(q.items.map((it) => it.id));
    this.userData.setReviewManual([]);
    return { ok: true, cleared: q.items.length };
  }

  dismissReview(questionId) {
    this.removeReviewManual(questionId);
    return this.userData.dismissReview(questionId);
  }

  pluginSql(pluginId, sql, params) {
    return this.userData.pluginSql(pluginId, sql, params);
  }

  getPluginData(pluginId, key) {
    return this.userData.getPluginData(pluginId, key);
  }

  setPluginData(pluginId, key, value) {
    return this.userData.setPluginData(pluginId, key, value);
  }

  getProfileSettings() {
    return this.userData.getProfileSettings();
  }

  saveProfileSettings(obj) {
    return this.userData.saveProfileSettings(obj);
  }

  




  // opts.power (15.27, Review's "Remove when powered"): a missed tossup stays until it's powered, not just until
  // the next right answer: due while no power came after its latest miss (that miss is what it shows, and what a
  // dismissal is weighed against). Without it, the latest attempt decides, as before.
  getReviewQueue(opts = {}) {
    const powerMode = !!opts.power;
    const wantNegs = opts.negs !== false;
    const wantUnanswered = opts.unanswered !== false;
    const wantWrongEnd = opts.wrongEnd !== false;
    const entries = this._historyAll();
    const byQ = new Map();
    for (const e of entries) {
      if (e.type !== "tossup" || !e.question_id) continue;
      const cur = byQ.get(e.question_id) || { last: 0, lastWrong: false, category: "", path: "", given: "", buzz: null, lastPoints: 0, lastGiven: "", difficulty: null, missAt: 0, miss: null, powerAt: 0 };
      const t = new Date(e.timestamp).getTime() || 0;
      if (!e.correct) { if (t >= cur.missAt) { cur.missAt = t; cur.miss = { points: e.points != null ? e.points : 0, given: e.given_answer || "", buzz: e.buzz_position != null ? e.buzz_position : null }; } }
      else if (e.points >= 15 && t > cur.powerAt) cur.powerAt = t;
      if (t >= cur.last) {
        cur.last = t; cur.lastWrong = !e.correct;
        cur.lastPoints = e.points != null ? e.points : 0;
        cur.lastGiven = e.given_answer || "";
        cur.category = e.category || cur.category;
        cur.path = e.category_path || cur.path;
        cur.given = e.given_answer || "";
        cur.buzz = e.buzz_position != null ? e.buzz_position : null;
        if (e.difficulty != null) cur.difficulty = e.difficulty;
      }
      byQ.set(e.question_id, cur);
    }
    const now = Date.now();
    const dismissedMap = this.userData.getReviewDismissedMap();
    const items = [];
    const manual = this._normManual(this.userData.getReviewManual()).filter((m) => {
      const dAt = dismissedMap[m.id];
      return !(dAt != null && dAt >= (m.at || 0));
    });
    const manualSet = new Set(manual.map((m) => m.id));
    for (const m of manual) {
      let cat = "", path = "", diff = null;
      let typ = m.type || "tossup";
      try { const hit = this.getQuestionAny(m.id, typ); if (!hit) continue; typ = hit.type; cat = hit.question.category || ""; path = hit.question.category_path || [hit.question.category, hit.question.subcategory, hit.question.alternate_subcategory].filter(Boolean).join(" > "); diff = hit.question.difficulty != null ? hit.question.difficulty : null; } catch {}
      items.push({ id: m.id, type: typ, category: cat, path, difficulty: diff, given: "", buzzPosition: null, manual: true, ageMs: Math.max(0, now - (m.at || 0)) });
    }
    for (const [qid, st0] of byQ) {
      if (manualSet.has(qid)) continue;
      if (powerMode ? !st0.miss || st0.powerAt > st0.missAt : !st0.lastWrong) continue;
      // (powered mode: the latest miss, though a right answer may have come since)
      const st = powerMode ? { ...st0, last: st0.missAt, lastPoints: st0.miss.points, lastGiven: st0.miss.given, given: st0.miss.given, buzz: st0.miss.buzz } : st0;
      const dAt = dismissedMap[qid];
      if (dAt != null && dAt >= st.last) continue;
      let kind;
      if (st.lastPoints < 0) kind = "neg";
      else if ((st.lastGiven || "").trim()) kind = "wrongEnd";
      else kind = "unanswered";
      if (kind === "neg" && !wantNegs) continue;
      if (kind === "wrongEnd" && !wantWrongEnd) continue;
      if (kind === "unanswered" && !wantUnanswered) continue;
      items.push({ id: qid, type: "tossup", category: st.category || "", path: st.path || st.category || "", difficulty: st.difficulty, given: st.given || "", buzzPosition: st.buzz, ageMs: Math.max(0, now - st.last) });
    }
    // A missed tossup whose id is no longer a tossup (moved to bonuses, or gone)
    // cannot be replayed from the tossup queue.
    {
      const tIds = items.filter((it) => it.type === "tossup" && !it.manual).map((it) => it.id);
      const live = tIds.length ? this.questionDb.getCategoryInfo("tossups", tIds) : new Map();
      for (let i = items.length - 1; i >= 0; i--) if (items[i].type === "tossup" && !items[i].manual && !live.has(items[i].id)) items.splice(i, 1);
    }
    items.sort((a, b) => a.ageMs - b.ageMs);
    const limit = opts.limit || 400;
    const top = items.slice(0, limit);
    return { count: items.length, ids: top.map((i) => i.id), items: top };
  }

  parseAnswerline(answerline, sanitized) {
    return parseDirectives(typeof answerline === "string" ? answerline : "", typeof sanitized === "string" ? sanitized : "");
  }

  scoreTossupResult(userAnswer, tossup, buzzCharIndex, fullyRead, strictness, previous = null) {
    const pos = this._readPos(tossup, fullyRead ? null : buzzCharIndex);
    let unsure = false;   // open-class line ("accept equivalents") and nothing matched
    const res = scoreTossup(
      {
        userAnswer,
        answerline: tossup.answer,
        sanitizedAnswer: tossup.answer_sanitized,
        buzzCharIndex,
        questionText: tossup.question_sanitized || tossup.question,
        fullyRead,
      },
      (ua, al, sa) => {
        const ev = evaluateAnswer(ua, al, sa, strictness, { ...pos, ...this._judgeOpts(tossup), ...(previous ? { previous } : {}) });
        unsure = ev.status !== "accept" && !!ev.unsure;
        return { correct: ev.status === "accept" };
      }
    );
    if (unsure) res.unsure = true;
    return res;
  }

  // previous[i] = the answer that drew part i's prompt (the follow-up round).
  scoreBonusResult(userAnswers, bonus, strictness = 10, overrides = null, previous = null) {
    let partOpts = null, values = [];
    try {
      const n = JSON.parse(bonus.answers || "[]").length;
      partOpts = Array.from({ length: n }, (_, i) => ({
        ...this._bonusPartPos(bonus, i), ...this._judgeOpts(bonus, i),
        ...(Array.isArray(previous) && previous[i] ? { previous: previous[i] } : {}),
      }));
    } catch { partOpts = null; }
    try { values = JSON.parse(bonus.point_values || "[]"); } catch { values = []; }
    const result = checkBonus(userAnswers, bonus, strictness, partOpts);
    // Manual per-part overrides (mark up / mark down): null keeps the judged
    // verdict, true/false replaces it; the score is recomputed from the mix at
    // each part's own value.
    let parts = result.parts;
    if (Array.isArray(overrides)) {
      parts = parts.map((pt, i) => {
        if (overrides[i] == null) return pt;
        const v = Number.isFinite(+values[i]) && +values[i] > 0 ? +values[i] : 10;
        return { ...pt, correct: !!overrides[i], points: overrides[i] ? v : 0 };
      });
    }
    return {
      ...scoreBonus(parts),
      parts,
    };
  }

  starQuestion(questionId, type) {
    return this.userData.starQuestion(questionId, type);
  }

  unstarQuestion(questionId, type) {
    return this.userData.unstarQuestion(questionId, type);
  }

  isStarred(questionId, type) {
    return this.userData.isStarred(questionId, type);
  }

  getStarredQuestions(type) {
    return this.userData.getStarredQuestions(type);
  }


  getProfiles() {
    return this.userData.getProfiles();
  }

  createProfile(name) {
    return this.userData.createProfile(name);
  }

  deleteProfile(id) {
    return this.userData.deleteProfile(id);
  }

  getActiveProfile() {
    return this.userData.getActiveProfile();
  }

  setActiveProfile(id) {
    return this.userData.setActiveProfile(id);
  }


  recordOverride(entry) {
    return this.userData.recordOverride(entry);
  }

  addSessionEntry(entry) {
    return this.userData.addSessionEntry(entry);
  }

  getSessionHistory(filters) {
    return this.userData.getSessionHistory(filters);
  }

  getSessionEntries(sessionId) {
    return this._relabel(this.userData.getSessionEntries(sessionId));
  }

  // Every recorded attempt for the active profile (question_id, given_answer,
  // buzz_position, points, category…). Plugins that need cross-session history
  // would otherwise have to fan out one request per session.
  //
  // opts.answers resolves each entry's answer here rather than making the
  // caller re-request one question at a time — the same normalization
  // getAnswerPowers uses, so callers can compare against it directly.
  // answer_norms is a list because a bonus carries one answer per part.
  // opts.fields ("type,answer,correct" or a list): only those of each entry. 100,000 answers are 54 MB whole
  // (60 with answers), and a plugin seldom needs more than a few of them
  getAllSessionEntries(opts = {}) {
    const fields = opts && opts.fields ? (Array.isArray(opts.fields) ? opts.fields : String(opts.fields).split(",")).map((f) => String(f).trim()).filter(Boolean) : null;
    const pick = (list) => (fields && fields.length ? list.map((e) => { const o = {}; for (const f of fields) if (e[f] !== undefined) o[f] = e[f]; return o; }) : list);
    const entries = this._historyAll();
    if (!opts || !opts.answers) return pick(entries);

    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const cache = new Map();
    const resolve = (type, qid) => {
      const key = type + ":" + qid;
      if (cache.has(key)) return cache.get(key);
      let out = { answer: "", answer_norms: [] };
      try {
        if (type === "bonus") {
          const b = this.questionDb.getBonus(qid);
          if (b) {
            const raw = JSON.parse(b.answers || "[]");
            const sani = JSON.parse(b.answers_sanitized || "[]");
            const heads = (Array.isArray(raw) ? raw : []).map((a, i) => {
              try { return primaryAnswer(a || "", (sani && sani[i]) || ""); } catch { return ""; }
            });
            out = { answer: heads.filter(Boolean).join(" / "), answer_norms: heads.map(norm).filter(Boolean) };
          }
        } else {
          const t = this.questionDb.getTossup(qid);
          if (t) {
            let head = "";
            try { head = primaryAnswer(t.answer || "", t.answer_sanitized || ""); } catch { head = ""; }
            if (!head) head = t.answer_sanitized || t.answer || "";
            out = { answer: head, answer_norms: [norm(head)].filter(Boolean) };
          }
        }
      } catch {
        /* a missing or malformed row just means no answer for this entry */
      }
      cache.set(key, out);
      return out;
    };

    return pick(entries.map((e) => {
      if (!e.question_id) return e;
      const r = resolve(e.type === "bonus" ? "bonus" : "tossup", e.question_id);
      return { ...e, answer: r.answer, answer_norms: r.answer_norms };
    }));
  }

  // categories per session in the CURRENT tree (rows store the old labels)
  // the Streaks page: practice per day in the viewer's time zone, the streaks
  getActivity(tz, zone) {
    return this.userData.activityDays(Number(tz) || 0, Date.now(), typeof zone === "string" ? zone : "");
  }

  getSessionList() {
    const list = this.userData.getSessionList();
    try {
      const bySession = new Map();
      for (const e of this._historyAll()) {
        if (!e.session_id) continue;
        const set = bySession.get(e.session_id) || new Set();
        if (e.category) set.add(e.category);
        bySession.set(e.session_id, set);
      }
      return list.map((s) => (bySession.has(s.session_id) ? { ...s, categories: [...bySession.get(s.session_id)].join(",") } : s));
    } catch { return list; }
  }

  deleteSession(sessionId) {
    return this.userData.deleteSession(sessionId);
  }

  deleteSessionsOlderThan(days) {
    return this.userData.deleteSessionsOlderThan(days);
  }

  // zone (15.110): the player's time zone, for the days the daily and streak achievements count. The desktop app's
  // is this machine's; the website passes the visitor's (their page sends it) or an account's own
  getOverallStats(since, categoryIds, zone) {
    let entries = this._historyAll();
    if (since) entries = entries.filter((e) => (e.timestamp || 0) >= since);
    return computeStats(this._inCategories(entries, categoryIds), zone || LOCAL_ZONE);
  }

  // Every answer of the active profile, relabeled. Statistics' requests (stats, sessions, breakdown, topics, review)
  // each read all of it: 0.6 s apiece on 100,000 answers. The desktop app keeps it 20 s, until anything is written
  // (the connection's total_changes, another's data_version) or the question database changes; the website (many
  // profiles, one memory budget) doesn't (server.js: historyCache false). Readers never change the entries
  _historyAll() {
    const ud = this.userData;
    if (this.historyCache === false) return this._relabel(ud.getAllSessionEntries());
    let key = null;
    try { key = ud.getActiveProfileId() + "|" + ud.db.prepare("SELECT total_changes() AS n").get().n + "|" + ud.db.prepare("PRAGMA data_version").get().data_version; } catch { key = null; }
    const c = this._histCache;
    if (key && c && c.key === key && c.ud === ud && c.qdb === this.questionDb && Date.now() - c.at < 20e3) return c.entries;
    const entries = this._relabel(ud.getAllSessionEntries());
    this._histCache = key ? { key, ud, qdb: this.questionDb, at: Date.now(), entries } : null;
    if (this._histCache) { clearTimeout(this._histT); this._histT = setTimeout(() => { this._histCache = null; }, 21e3); if (this._histT.unref) this._histT.unref(); }
    return entries;
  }

  // Relabeled entries inside the picked category subtrees (node ids, array or
  // "a,b"); none picked = all of them.
  _inCategories(entries, categoryIds) {
    const ids = (Array.isArray(categoryIds) ? categoryIds : String(categoryIds || "").split(",")).map(String).filter(Boolean);
    if (!ids.length) return entries;
    const paths = this.questionDb.expandCategoryIds(ids).map((id) => this.questionDb.getCategoryNode(id)).filter(Boolean).map((n) => n.path);
    if (!paths.length) return entries;
    return entries.filter((e) => { const p = e.category_path || e.category || ""; return paths.some((u) => p === u || p.startsWith(u + " > ")); });
  }

  // Recorded answers store the category the question had WHEN it was played.
  // Every reader (stats, achievements, breakdowns, review, plugins) goes
  // through this instead, so history always shows the CURRENT category tree:
  // switching question databases relabels nothing on disk. A question that is
  // no longer in the database keeps its stored labels. Ids are looked up in
  // both tables (28 old tossup ids now live in bonuses).
  _relabel(entries) {
    if (!Array.isArray(entries) || !entries.length || !this.questionDb) return entries;
    const ids = entries.map((e) => e && e.question_id).filter(Boolean);
    if (!ids.length) return entries;
    let t, b;
    try {
      t = this.questionDb.getCategoryInfo("tossups", ids);
      b = this.questionDb.getCategoryInfo("bonuses", ids);
    } catch { return entries; }
    return entries.map((e) => {
      if (!e || !e.question_id) return e;
      const q = (e.type === "bonus" ? (b.get(e.question_id) || t.get(e.question_id)) : (t.get(e.question_id) || b.get(e.question_id)));
      if (!q) return e;
      let partCount;
      if (q.part_count != null) partCount = q.part_count;
      else if (q.parts != null) { try { partCount = JSON.parse(q.parts).length; } catch { partCount = undefined; } }
      // an older skip: no answer, no points, and the reading stopped well before the end
      // (a dead question was read out — its position is at the end)
      const oldSkip = e.type !== "bonus" && !e.correct && !e.points && !e.given_answer && q.qlen > 0 && e.buzz_position != null && e.buzz_position < q.qlen - 15;
      return {
        ...e,
        ...(oldSkip ? { skipped: true } : {}),
        category: q.category || e.category,
        subcategory: q.subcategory || "",
        alternate_subcategory: q.alternate_subcategory || "",
        // v1 file: the three level names joined, so path matching works on both
        category_path: q.category_path !== undefined ? (q.category_path || "") : [q.category, q.subcategory, q.alternate_subcategory].filter(Boolean).join(" > "),
        ...(q.category_id !== undefined ? { category_id: q.category_id || "" } : {}),
        ...(partCount != null && e.type === "bonus" ? { part_count: partCount } : {}),
      };
    });
  }

  getSessionStats(sessionId) {
    const entries = this.userData.getSessionEntries(sessionId);
    return computeStats(this._relabel(entries));
  }

  // ── Trials (14.88): ten power-marked tossups of one category at one level; power all ten (no neg) for the
  // badge ("Mythology I"). Starting one marks it: a fail — or a quit — waits out the cooldown, unless a pass
  // came after that start. Kept in the profile's "trials" key (synced, merged per trial: userData.mergeTrials).
  _trialsOf() {
    const pid = this.userData.getActiveProfileId();
    let t = {}; try { t = JSON.parse(this.userData.getConfig("trials:" + pid) || "{}") || {}; } catch { t = {}; }
    return { pid, t: t && typeof t === "object" && !Array.isArray(t) ? t : {} };
  }
  getTrials() {
    return { trials: this._trialsOf().t, cats: TRIAL_CATS.map(([key, name, path]) => ({ key, name, path })), subs: TRIAL_SUBS.map(([key, name, cat]) => (TRIAL_RETIRED.has(key) ? { key, name, cat, retired: true } : { key, name, cat })),
      cooldowns: Array.from({ length: 11 }, (_, l) => trialCooldownMs(l)), length: TRIAL_LEN, subLength: SUB_LEN, now: Date.now(), api: 4 };   // api 2: categories by node id (14.99); 3: XP and "finish" (15.0); 4: subcategories (15.58)
  }
  trialAction(action, category, level, powers, instance) {
    const sub = TRIAL_SUBS.find((c) => c[0] === category);
    const cat = sub ? [sub[0], sub[1], null, sub[3]] : TRIAL_CATS.find((c) => c[0] === category); level = parseInt(level, 10);
    if (!cat || !(level >= 1 && level <= 10)) throw Object.assign(new Error("No such trial."), { status: 400 });
    const LEN = sub ? SUB_LEN : TRIAL_LEN, xpOf = sub ? subTrialXp : trialXp, cooldown = (lv) => (sub ? 0 : trialCooldownMs(lv));
    const { pid, t: all } = this._trialsOf(), key = cat[0] + "|" + level, t = all[key] || {}, now = Date.now();
    const save = () => { all[key] = t; this.userData.setConfig("trials:" + pid, JSON.stringify(all)); };
    if (action === "start") {
      // progressive (14.95): a level opens once the one below is passed — or any above it (a badge from before keeps its level)
      const best = Object.entries(all).reduce((b, [k, v]) => { const [c, l] = k.split("|"); return c === cat[0] && v && v.p && +l > b ? +l : b; }, 0);
      if (level > best + 1) return { ok: false, locked: true, error: "Pass " + cat[1] + " " + ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"][best + 1] + " first." };
      // one run of a trial at a time (15.5): another window (or the app and the website, once synced) can't start it
      // while it runs — an attempt not finished counts as running for 20 minutes (a window closed mid-trial)
      const me = String(instance || "").slice(0, 40);
      if (t.s && !(Number(t.e) >= t.s) && now - t.s < TRIAL_RUN_MS && t.run && me && t.run !== me)
        return { ok: false, busy: true, error: "This trial is running in another window. Finish it there first." };
      const since = Math.max(Number(t.s) || 0, Number(t.e) || 0), cd = cooldown(level);
      if (cd && since && now - since < cd) return { ok: false, cooldownUntil: since + cd };
      const tree = this.questionDb._loadTree().nodes || [];
      const node = this.questionDb.getCategoryNode(cat[3]) || (sub ? null : tree.find((n) => n.path === cat[2]) || tree.find((n) => n.name === cat[2] && /^(Science and Math|Pop Culture Sports) > /.test(n.path)));
      if (!node) return { ok: false, error: "This category isn't in the question database." };
      // a trial is that category alone: every category a question covers lies inside it (catMode "pure"). Where
      // that's short (Miscellaneous II: most Misc questions also carry a second category), questions whose main
      // category is this one fill the rest, shuffled in
      // ten different answers (a level's ten had Jason twice and Poseidon twice): a few more drawn, one of each answer kept
      const seen = new Set();
      const answerKey = (q) => { let a = ""; try { a = primaryAnswer(q.answer || "", q.answer_sanitized || ""); } catch {} return frequencyKey(a || String(q.answer_sanitized || "").split(/[\[(]/)[0]) || String(q.id); };
      const pick = (catMode, difficulties = [level]) => ((this.questionDb.queryTossups({ categoryIds: [node.id], catMode, difficulties, powermarkOnly: true, cleanOnly: true, random: true, limit: LEN * 3 }) || {}).rows || [])
        .filter((q) => { if (!q.id) return false; const k = answerKey(q); if (seen.has(k)) return false; seen.add(k); return true; }).map((q) => q.id).slice(0, LEN);
      const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
      let ids = pick("pure");
      if (ids.length < LEN) ids = shuffle([...new Set([...ids, ...pick("home")])].slice(0, LEN));
      // a branch short at its level borrows from the levels next to it, then the ones beside those, one step further
      // each time until it has its five (15.119: the small myth branches). Never difficulty 0: that's unrated, not
      // easiest (15.128), so level I reads difficulty 1 and borrows only from above (Mesopotamian myth's 1–4 are
      // nearly all Gilgamesh, so its level I takes its last answers from 5)
      if (sub) for (let k = 1; k <= 9 && ids.length < LEN; k++) {
        const ds = [level - k, level + k].filter((x) => x >= 1 && x <= 10);
        if (!ds.length) continue;
        // the nearer levels' questions stay; the new ones fill what's left (in a random order), and the five are read
        // in a random order
        ids = [...new Set([...ids, ...shuffle([...pick("pure", ds), ...pick("home", ds)])])].slice(0, LEN);
        if (ids.length >= LEN) ids = shuffle(ids);
      }
      if (ids.length < LEN) return { ok: false, error: "There aren't enough power-marked questions for this trial yet." };
      t.s = now; t.run = me; save();
      return { ok: true, ids, startedAt: now };
    }
    // the end of an attempt: its powers → XP (kept by the attempt's start, so a repeat or a sync never counts it twice).
    // "pass" / "fail" are what apps before 15.0 send.
    if (action === "finish" || action === "pass" || action === "fail") {
      if (!t.s || now - t.s > 3 * 3600e3) return { ok: false, error: "Start the trial first." };
      const p = action === "pass" ? LEN : Math.max(0, Math.min(LEN, parseInt(powers, 10) || 0));
      t.a = t.a && typeof t.a === "object" && !Array.isArray(t.a) ? t.a : {};
      const cd = cooldown(level);
      if (t.a[t.s] != null) return { ok: true, xp: t.a[t.s], passed: !!(t.l >= t.s), trials: all, cooldownUntil: cd ? (Number(t.e) || now) + cd : 0 };
      const xp = xpOf(level, p);
      t.a[t.s] = xp; t.e = now;
      if (p >= LEN) { t.l = now; if (!t.p) t.p = now; }
      save();
      return { ok: true, xp, passed: p >= LEN, trials: all, cooldownUntil: cd ? now + cd : 0 };
    }
    throw Object.assign(new Error("Unknown trial action."), { status: 400 });
  }

  // ── Regrades (15.12): answers the checker marked wrong that it accepts now (a checker fix, a corrected answer
  // line, a new alternate name). Once per REGRADE_V and question database, on this profile's saved tossups marked
  // wrong with a typed answer (negs, and wrong answers at the end of the question): each is judged again at its own
  // buzz (the profile's strictness; a trial's at 10, as trials play), and one that's right now is written right with
  // the points it earns there (synced like any change). Never a downgrade, never an answer marked by hand
  // (userData overriddenKeys), never multiplayer (not saved here). A trial that ended on such an answer counts it
  // as powered and ends there: the attempt's XP becomes one more power's, and a tenth passes the level.
  // → { ok, already? , regraded, points, negs, powers, trials: [{ key, name, level, xp, passed }], xp }
  // The window that says what came back stays owed until it's seen: a run that changed something keeps its summary
  // (config regrade_note:<profile>, { summary, seen }) and an "already" answer carries it (`note`) until the page
  // says it was seen (opts.seen). A run from before the note existed is summed up from its log.
  async regrade(opts = {}) {
    const pid = this.userData.getActiveProfileId(), noteKey = "regrade_note:" + pid, refundKey = "refund_note:" + pid;
    const readNote = () => { try { return JSON.parse(this.userData.getConfig(noteKey) || "null"); } catch { return null; } };
    // 15.20: an admin's refund (manualRefund) owes the same window, in its own synced note (the app shows it too)
    const readRefund = () => { try { return JSON.parse(this.userData.getConfig(refundKey) || "null"); } catch { return null; } };
    const owed = (n) => { const r = readRefund(), a = n && !n.seen ? n.summary : null, b = r && !r.seen ? r.summary : null; return a && b ? mergeRegrade(a, b) : a || b; };
    if (opts.seen) {
      const n = readNote(); if (n && !n.seen) { n.seen = true; this.userData.setConfig(noteKey, JSON.stringify(n)); }
      const r = readRefund(); if (r && !r.seen) { r.seen = true; this.userData.setConfig(refundKey, JSON.stringify(r)); }
      return { ok: true };
    }
    let built = "0"; try { built = String((this.questionDb.getMeta && this.questionDb.getMeta("built_at")) || "0"); } catch {}
    const doneKey = "regrade:" + pid, stamp = REGRADE_V + "|" + built;
    if (!opts.force && this.userData.getConfig(doneKey) === stamp) {
      let n = readNote();
      if (!n) { const sum = this._regradeFromLog(pid); if (sum) { n = { summary: sum, seen: false }; this.userData.setConfig(noteKey, JSON.stringify(n)); } }
      const o = owed(n);
      return o ? { ok: true, already: true, note: o } : { ok: true, already: true };
    }
    if (this._regradeP) return this._regradeP;
    this._regradeP = this._regradeRun(pid, doneKey, stamp).then((out) => {
      // a run that changed something is added to a window still owed (never over it)
      const prev = readNote(), unseen = prev && !prev.seen ? prev.summary : null;
      if (out && (out.regraded > 0 || (out.trials || []).length)) this.userData.setConfig(noteKey, JSON.stringify({ summary: unseen ? mergeRegrade(unseen, out) : out, seen: false }));
      const o = owed(readNote());
      return o ? { ...o, ok: true } : out;
    }).finally(() => { this._regradeP = null; });
    return this._regradeP;
  }
  // a regrade that ran before notes were kept: its log (rows and points) and the trial attempts one of them ended
  // (the logged row is the attempt's last power, and the attempt's XP is that power count's)
  _regradeFromLog(pid) {
    let log = []; try { log = JSON.parse(this.userData.getConfig("regrade_log:" + pid) || "[]") || []; } catch {}
    if (!Array.isArray(log) || !log.length) return null;
    const out = { ok: true, regraded: log.length, points: 0, negs: 0, powers: 0, trials: [], xp: 0, fromLog: true };
    const powered = new Set();
    for (const e of log) { out.points += (Number(e.to) || 0) - (Number(e.from) || 0); if (Number(e.from) < 0) out.negs++; if (Number(e.to) >= 15) { out.powers++; powered.add(Number(e.id)); } }
    const { t: trials } = this._trialsOf(), U = this.userData, tu = new Map();
    const tossupOf = (id) => { if (!tu.has(id)) { let q = null; try { q = this.questionDb.getTossup(id) || null; } catch {} tu.set(id, q); } return tu.get(id); };
    for (const [key, tr] of Object.entries(trials)) {
      const [ck, lv] = key.split("|"), level = parseInt(lv, 10), spec = this._trialSpec(ck);
      if (!spec || !tr || !tr.a) continue;
      for (const [ts, xp] of Object.entries(tr.a)) {
        const p = Array.from({ length: spec.len + 1 }, (_, i) => i).find((i) => spec.xpOf(level, i) === Number(xp));
        if (!(p >= 1)) continue;
        const fits = (r) => { const q = tossupOf(r.question_id); return !!q && spec.fits(q, level); };
        const after = U.tossupsBetween(Number(ts), Number(ts) + 3 * 3600e3), first = after.find(fits); if (!first) continue;
        const run = after.filter((r) => r.session_id === first.session_id).slice(0, spec.len);
        if (!run.every(fits) || !run[p - 1] || !powered.has(Number(run[p - 1].id))) continue;
        if (run.slice(0, p).some((r) => !(Number(r.points) >= 15))) continue;
        const gain = spec.xpOf(level, p) - spec.xpOf(level, p - 1);
        out.trials.push({ key, name: spec.name, level, xp: gain, passed: p >= spec.len });
        out.xp += gain;
      }
    }
    return out;
  }
  // ── A manual refund (15.20, an admin on a question report): the reporter's attempt counts as right whatever the
  // checker says (a typo it didn't take, a form the answer line missed). The attempt is the one the report was
  // about (its typed answer when the report kept it, else the latest before the report). Never twice: a tossup that
  // already counts, or any attempt refunded before (config refunds:<profile>, by its sync key), is refused. A
  // tossup gets the points a right answer earns at its buzz (a power before the mark), and a trial it ended counts
  // it as powered, as a regrade does; a bonus gets one more part right (its value). The window says so
  // (refund_note, synced, so the app shows it too). → { ok, regraded, points, negs, powers, trials, xp, manual }
  manualRefund({ type = "tossup", qid = "", before = Date.now(), text = "", system = false } = {}) {
    const U = this.userData, pid = U.getActiveProfileId();
    type = type === "bonus" ? "bonus" : "tossup";
    const row = U.attemptRow(type, qid, before, text);
    if (!row) return { error: "There's no answer of theirs to refund." };
    const key = U.sessionKeyOf(row), doneKey = "refunds:" + pid;
    let done = []; try { done = JSON.parse(U.getConfig(doneKey) || "[]") || []; } catch {}
    if (!Array.isArray(done)) done = [];
    if (done.includes(key)) return { error: "That answer was refunded already." };
    // (15.77: or the refund scan, after the question or the checker was fixed: `system`, said so in the window)
    const out = { ok: true, regraded: 1, points: 0, negs: 0, powers: 0, trials: [], xp: 0, manual: true, ...(system ? { system: true } : {}) };
    const attempt = { at: Number(row.timestamp) || 0, text: String(row.given_answer || "") };   // which one (other reports about it)
    if (type === "bonus") {
      let b = null; try { b = this.questionDb.getBonus(qid); } catch {}
      if (!b) return { error: "That question isn't in the database." };
      let values = []; try { values = JSON.parse(b.point_values || "[]"); } catch {}
      const parts = Number(b.part_count) || values.length || 3, got = Number(row.bonus_parts_correct) || 0;
      if (got >= parts) return { error: "Every part of that bonus already counts." };
      const add = Number(values[got]) > 0 ? Number(values[got]) : 10;
      if (!U.applyBonusRefund(row.id, add, parts).changes) return { error: "Couldn't refund that answer." };
      out.points = add;
    } else {
      // (15.125) a right answer counts unless it was a power at its buzz (scored 10 between "(*)" and the next word)
      const right = !!Number(row.correct);
      if (right && !(Number(row.points) < 15)) return { error: "That answer already counts." };
      let q = null; try { q = this.questionDb.getTossup(qid); } catch {}
      if (!q) return { error: "That question isn't in the database." };
      const was = Number(row.points) || 0, text0 = String(q.question_sanitized || q.question || ""), len = text0.length, fullyRead = !right && was === 0;
      const pos = row.buzz_position != null ? Number(row.buzz_position) : len;
      // the trial this answer ended, found before it's written right (written, it no longer ends anything)
      const { trials, trialRow } = this._trialEnders(), trial = trialRow.get(row.id);
      // right at its own buzz: the scoring a right answer gets there (no checker)
      const res = scoreTossup({ userAnswer: String(row.given_answer || ""), answerline: q.answer, sanitizedAnswer: q.answer_sanitized, buzzCharIndex: fullyRead ? len : pos, questionText: text0, fullyRead }, () => ({ correct: true }));
      if (right ? !(Number(res.points) > was) || !U.applyPowerUp(row.id, res.points, res.celerity).changes : !U.applyRegrade(row.id, res.points, res.celerity).changes) return { error: "That answer already counts." };
      out.points = Number(res.points) - was; if (was < 0) out.negs = 1; if (res.isPower) out.powers = 1;
      if (trial && res.isPower) {
        const c = this._creditTrial(trials, trial, Number(row.timestamp) || Date.now());
        if (c) { out.trials.push(c); out.xp += c.xp; U.setConfig("trials:" + pid, JSON.stringify(trials)); }
      }
    }
    U.setConfig(doneKey, JSON.stringify(done.concat(key).slice(-5000)));
    const noteKey = "refund_note:" + pid;
    let n = null; try { n = JSON.parse(U.getConfig(noteKey) || "null"); } catch {}
    U.setConfig(noteKey, JSON.stringify({ summary: n && !n.seen && n.summary ? mergeRegrade(n.summary, out) : out, seen: false }));
    return { ...out, attempt };
  }
  // a trial's rules by its key: a category's ten at its level (the category by name, as before), or a subcategory's
  // five (15.58), whose questions lie under its node and may come from the levels beside it (as far as it takes to
  // find five answers; never difficulty 0, unrated, 15.128)
  _trialSpec(ck) {
    const sub = TRIAL_SUBS.find((c) => c[0] === ck);
    if (sub) {
      let node = null; try { node = this.questionDb.getCategoryNode(sub[3]); } catch {}
      if (!node) return null;
      return { name: sub[1], len: SUB_LEN, xpOf: subTrialXp, fits: (q, level) => Number(q.difficulty) >= 1 && Number(q.category_ord) >= node.ord && Number(q.category_ord) <= node.ord_end };
    }
    const cat = TRIAL_CATS.find((c) => c[0] === ck);
    return cat ? { name: cat[1], len: TRIAL_LEN, xpOf: trialXp, fits: (q, level) => Number(q.difficulty) === level && (q.category === cat[2] || String(q.category_path || "").split(" > ")[0] === cat[2]) } : null;
  }
  // every recorded attempt that ended before its last question, with its answers: the first session after its start
  // whose answers belong to the trial, the first `len` of them → { trials, attempts: [{ key, name, level, start,
  // powers, len, xpOf, run }] }
  _trialAttempts() {
    const U = this.userData, tossups = new Map(), tossupOf = (id) => { if (!tossups.has(id)) { let t = null; try { t = this.questionDb.getTossup(id) || null; } catch {} tossups.set(id, t); } return tossups.get(id); };
    const { t: trials } = this._trialsOf(), attempts = [];
    for (const [key, tr] of Object.entries(trials)) {
      const [ck, lv] = key.split("|"), level = parseInt(lv, 10), spec = this._trialSpec(ck);
      if (!spec || !(level >= 1) || !tr || !tr.a || typeof tr.a !== "object") continue;
      const starts = Object.keys(tr.a).map(Number).sort((x, y) => x - y);
      for (const [ts, xp] of Object.entries(tr.a)) {
        const powers = Array.from({ length: spec.len + 1 }, (_, p) => p).find((p) => spec.xpOf(level, p) === Number(xp));
        if (powers == null || powers >= spec.len) continue;
        const start = Number(ts), fits = (r) => { const q = tossupOf(r.question_id); return !!q && spec.fits(q, level); };
        const next = starts.find((x) => x > start);   // (the next attempt's answers are its own)
        const after = U.tossupsBetween(start, Math.min(start + 3 * 3600e3, next ? next - 1 : Infinity));
        const first = after.find(fits); if (!first) continue;
        const run = after.filter((r) => r.session_id === first.session_id).slice(0, spec.len);
        if (!run.every(fits)) continue;
        attempts.push({ key, name: spec.name, level, start, powers, len: spec.len, xpOf: spec.xpOf, run });
      }
    }
    return { trials, attempts };
  }
  // the trial attempts that ended on a wrong answer: the trials, and each ending answer's row → its attempt (the
  // attempt as recorded: `powers` powers, then the answer that ended it)
  _trialEnders() {
    const { trials, attempts } = this._trialAttempts(), trialRow = new Map();
    for (const a of attempts) {
      const lead = a.run.findIndex((r) => !(Number(r.points) >= 15));
      if (lead === a.powers && a.run[lead]) trialRow.set(a.run[lead].id, a);
    }
    return { trials, trialRow };
  }
  // an attempt that ended on an answer counted a power now: one more power, and it ends there (its last question
  // passes the level, which opens the next) → what it gave, or null
  _creditTrial(trials, a, when) {
    const tr = trials[a.key], p = a.powers + 1, before = Number(tr.a[a.start]) || 0, xp = a.xpOf(a.level, p);
    if (!(xp > before)) return null;
    tr.a[a.start] = xp;
    const passed = p >= a.len;
    if (passed) { tr.l = Math.max(Number(tr.l) || 0, when); tr.p = tr.p ? Math.min(Number(tr.p), when) : when; }
    return { key: a.key, name: a.name, level: a.level, xp: xp - before, passed };
  }
  // 15.61: refunds and regrades before subcategory trials counted (they looked up categories only, so @wrn's refunded
  // fifth question gave no XP and didn't open the next level): an attempt whose ending answer was refunded or
  // regraded to a power gets that power now, once (afterwards the attempt's XP says it, so it isn't found again)
  _trialRepair(pid) {
    const U = this.userData;
    let refunds = [], log = [];
    try { refunds = JSON.parse(U.getConfig("refunds:" + pid) || "[]") || []; } catch {}
    try { log = JSON.parse(U.getConfig("regrade_log:" + pid) || "[]") || []; } catch {}
    const keys = new Set(Array.isArray(refunds) ? refunds : []), ids = new Set((Array.isArray(log) ? log : []).map((e) => Number(e && e.id)));
    if (!keys.size && !ids.size) return [];
    const { trials, attempts } = this._trialAttempts(), out = [];
    for (const a of attempts) {
      const end = a.run[a.powers];
      if (!end || !(Number(end.points) >= 15) || a.run.slice(0, a.powers).some((r) => !(Number(r.points) >= 15))) continue;
      if (!keys.has(U.sessionKeyOf(end)) && !ids.has(Number(end.id))) continue;
      const c = this._creditTrial(trials, a, Number(end.timestamp) || Date.now()); if (c) out.push(c);
    }
    if (out.length) U.setConfig("trials:" + pid, JSON.stringify(trials));
    return out;
  }
  async _regradeRun(pid, doneKey, stamp) {
    const U = this.userData, skip = U.overriddenKeys();
    const tossups = new Map(), tossupOf = (id) => {
      if (!tossups.has(id)) { let t = null; try { t = this.questionDb.getTossup(id) || null; } catch {} tossups.set(id, t); if (tossups.size > 20000) tossups.clear(); }
      return tossups.get(id);
    };
    let strict = 10;
    try { const ps = U.getProfileSettings(); const v = Number(ps && ps.settings && ps.settings.strictness); if (v >= 0 && v <= 20) strict = v; } catch {}
    // the trial attempts that ended on a wrong answer: which answer, at which powers (a category's or a subcategory's)
    const { trials, trialRow } = this._trialEnders();
    // a cheap look first: an answer sharing nothing with the answer line or its alternate names can't be right now
    const near = (resp, q) => {
      const r = normalizeText(String(resp || ""));
      if (!r) return false;
      if (/\d/.test(r)) return true;
      let hidden = ""; try { const h = this.questionDb.getHiddenAnswers ? this.questionDb.getHiddenAnswers(q.id) : null; hidden = h ? JSON.stringify(h) : ""; } catch {}
      const L = normalizeText(String(q.answer_sanitized || "") + " " + hidden);
      return r.split(" ").some((w) => w.length >= 2 && L.includes(w.slice(0, 4)));
    };
    const out = { ok: true, regraded: 0, points: 0, negs: 0, powers: 0, trials: [], xp: 0, version: stamp };
    const log = [];
    let n = 0;
    for (const r of U.regradeCandidates()) {
      if (++n % 150 === 0) await new Promise((res) => setImmediate(res));   // the website stays responsive
      if (skip.has(U.sessionKeyOf(r))) continue;
      const q = tossupOf(r.question_id); if (!q) continue;
      if (!near(r.given_answer, q)) continue;
      const trial = trialRow.get(r.id);
      const was = Number(r.points) || 0, fullyRead = was === 0;
      const len = String(q.question_sanitized || q.question || "").length;
      const pos = r.buzz_position != null ? Number(r.buzz_position) : len;
      let res;
      try { res = this.scoreTossupResult(String(r.given_answer), q, fullyRead ? len : pos, fullyRead, trial ? 10 : strict, null); } catch { continue; }
      if (!res || !res.isCorrect || !(Number(res.points) > was)) continue;
      if (!U.applyRegrade(r.id, res.points, res.celerity).changes) continue;
      out.regraded++; out.points += Number(res.points) - was; if (was < 0) out.negs++; if (res.isPower) out.powers++;
      log.push({ id: r.id, q: r.question_id, from: was, to: Number(res.points), at: Date.now() });
      // a trial that ended here: one more power, and it ends there (the tenth passes)
      if (trial && res.isPower) {
        const c = this._creditTrial(trials, trial, Number(r.timestamp) || Date.now());
        if (c) { out.trials.push(c); out.xp += c.xp; }
      }
    }
    // (15.125) right answers scored 10 whose buzz fell between "(*)" and the next word's first letter: powers now (an
    // answer marked right by hand too: only where it was buzzed changes)
    for (const r of U.powerGapCandidates()) {
      if (++n % 150 === 0) await new Promise((res) => setImmediate(res));
      const q = tossupOf(r.question_id); if (!q) continue;
      const text0 = String(q.question_sanitized || q.question || ""), mark = text0.indexOf("(*)"), pos = Number(r.buzz_position);
      if (mark < 0 || !(pos > mark) || !isPowerBuzz(pos, text0).isPower) continue;
      const res = scoreTossup({ userAnswer: String(r.given_answer || ""), answerline: q.answer, sanitizedAnswer: q.answer_sanitized, buzzCharIndex: pos, questionText: text0, fullyRead: false }, () => ({ correct: true }));
      if (!(Number(res.points) > 10) || !U.applyPowerUp(r.id, res.points, res.celerity).changes) continue;
      out.regraded++; out.points += Number(res.points) - 10; out.powers++;
      log.push({ id: r.id, q: r.question_id, from: 10, to: Number(res.points), at: Date.now() });
      const trial = trialRow.get(r.id);
      if (trial) {
        const c = this._creditTrial(trials, trial, Number(r.timestamp) || Date.now());
        if (c) { out.trials.push(c); out.xp += c.xp; }
      }
    }
    if (out.trials.length) U.setConfig("trials:" + pid, JSON.stringify(trials));
    // refunds and regrades from before a subcategory's trials counted them (15.61)
    for (const c of this._trialRepair(pid)) { out.trials.push(c); out.xp += c.xp; }
    if (log.length) {
      let old = []; try { old = JSON.parse(U.getConfig("regrade_log:" + pid) || "[]") || []; } catch {}
      U.setConfig("regrade_log:" + pid, JSON.stringify((Array.isArray(old) ? old : []).concat(log).slice(-5000)));
    }
    U.setConfig(doneKey, stamp);
    return out;
  }

  getAnswerPowers() {
    const ids = this.userData.getPoweredAnswerIds();
    const counts = {};
    const classes = {};
    // norm -> { "cat|sub|alt": [question ids] } so an achievement described as
    // "N different <topic> QUESTIONS" can count distinct questions rather than
    // distinct names (ten powers on Thor are one Norse figure but may be ten
    // questions) — see computeAchievementData distinct:"questions".
    const questions = {};
    // 15.5: every other name the answer line gives ("normal distribution [Gaussian distribution; accept bell curve]"):
    // an answer power counts when the line names its target, not only by its required part ("normal")
    const alts = {}, altsWas = {};
    if (_apQDb !== this.questionDb) { _apQ.clear(); _apQDb = this.questionDb; }
    for (const qid of ids) {
      let q = _apQ.get(qid);
      if (q === undefined) {
        q = null;
        let t;
        try { t = this.questionDb.getTossup(qid); } catch (e) { t = null; }
        if (t) {
          let head;
          try { head = primaryAnswer(t.answer || "", t.answer_sanitized || ""); } catch (e) { head = ""; }
          const norm = apFold(head || t.answer_sanitized || t.answer || "");
          if (norm) {
            let names;
            // (15.86) only names for the same thing (answerChecker achievementNames): a part of it ("Emma" of Emma Bovary),
            // an early-only accept, or a common link's titles counted for other targets
            try { names = [...new Set(achievementNames(t.answer || "", t.answer_sanitized || "").map(apFold).filter((n) => n && n !== norm))].slice(0, 12); } catch (e) { names = []; }
            // and every name the line accepted, as achievements went by before 15.86, where that differs: the page takes
            // back an achievement those earned and these don't (once, app.js achRevoke)
            let was = null;
            try { const w = [...new Set((parseDirectives(t.answer || "", t.answer_sanitized || "").accept || []).map(apFold).filter((n) => n && n !== norm))].slice(0, 12); if (w.join("\u0001") !== names.join("\u0001")) was = w; } catch (e) { was = null; }
            // class = the question's category PATH (achievements match by prefix)
            q = { norm, names, was, ck: t.category_path || [t.category, t.subcategory, t.alternate_subcategory].filter(Boolean).join(" > ") };
          }
        }
        if (_apQ.size > 60000) _apQ.clear();
        _apQ.set(qid, q);
      }
      if (!q) continue;
      const { norm, names, was, ck } = q;
      if (names.length) alts[qid] = names;
      if (was) altsWas[qid] = was;
      counts[norm] = (counts[norm] || 0) + 1;
      const cm = classes[norm] || (classes[norm] = {});
      cm[ck] = (cm[ck] || 0) + 1;
      const qm = questions[norm] || (questions[norm] = {});
      const list = qm[ck] || (qm[ck] = []);
      if (!list.includes(qid)) list.push(qid);
    }
    let poweredAt = {}, event = null;
    try { poweredAt = this.userData.getPowerTimes(); } catch { poweredAt = {}; }
    // event: Halloween's, by its old shape (older pages read it); events: every event begun, with its items
    let events = [];
    try { event = { id: EVENT.id, start: EVENT.start, end: EVENT.end, goal: EVENT.goal, on: eventOn() && Date.now() < EVENT.end, pumpkins: this.userData.eventPumpkins() }; } catch { event = null; }
    try { const now = Date.now(); events = EVENTS.filter((ev) => now >= ev.start).map((ev) => ({ id: ev.id, key: ev.key, name: ev.name, item: ev.item, start: ev.start, end: ev.end, goal: ev.goal, on: now < ev.end, items: this.userData.eventItems(ev) })); } catch { events = []; }
    return { answer_counts: counts, answer_classes: classes, answer_questions: questions, answer_alts: alts, answer_alts_was: altsWas, powered_at: poweredAt, event, events, ach_at: shownAchDates(this.getAchievementDates()) };
  }

  // ── Achievement dates (15.25): when each achievement was unlocked, kept with the profile ("ach_at", synced, the
  // earliest time wins). The page works them out (app.js achUnlockTimes): live as one pops up, and once from the
  // history for older ones, replaying this timeline.
  getAchievementDates() {
    try { return mergeAchDates(JSON.parse(this.userData.getConfig("ach_at:" + this.userData.getActiveProfileId()) || "{}")); } catch { return {}; }
  }
  saveAchievementDates(dates) {
    const key = "ach_at:" + this.userData.getActiveProfileId(), had = this.getAchievementDates(), merged = mergeAchDates(had, dates);
    if (JSON.stringify(merged) !== JSON.stringify(had)) this.userData.setConfig(key, JSON.stringify(merged));
    return { ok: true, dates: shownAchDates(merged) };
  }
  // the profile's answers in time order, as stats.js counts them: { cats: [[category, path]], rows: [[t, flags,
  // cat index]] }, flags 1 a bonus, 2 a power, 4 a neg
  getAchievementTimeline() {
    const cats = [], idx = new Map(), rows = [];
    for (const e of this._historyAll()) {
      if (!e || !(Number(e.timestamp) > 0)) continue;
      const k = (e.category || "") + "\u0001" + (e.category_path || "");
      let i = idx.get(k);
      if (i === undefined) { i = cats.length; idx.set(k, i); cats.push([e.category || "", e.category_path || ""]); }
      const tu = e.type === "tossup";
      rows.push([Number(e.timestamp), (tu ? 0 : 1) | (tu && e.correct && e.points === 15 ? 2 : 0) | (tu && !e.correct && e.points < 0 ? 4 : 0), i]);
    }
    rows.sort((a, b) => a[0] - b[0]);
    return { cats, rows, dates: shownAchDates(this.getAchievementDates()) };
  }

  getSessionBreakdown(category, difficulty, categoryIds) {
    const sessions = this.userData.getSessionList();
    const allEntries = this._inCategories(this._historyAll(), categoryIds);
    return computeSessionBreakdown(sessions, allEntries, { category, difficulty });
  }


  // Question-database updates come from GitHub (src/main/updater.js): the
  // version is the open database's build stamp (meta built_at; 0 on an old
  // QBReader-format database, so any published release is newer).
  async checkForUpdate() {
    const current = (this.questionDb && this.questionDb.getMeta && this.questionDb.getMeta("built_at")) || "0";
    return updater.checkForUpdate({ currentVersion: current });
  }

  // Background job: download + verify the newest database NEXT TO the install
  // path while the open one keeps serving; commitDbUpdate() then swaps it in.
  // state: idle | checking | downloading | ready | error.
  dbUpdateStatus() {
    return { ...this._dbUpd };
  }

  startDbUpdate() {
    if (this._dbJob || this._dbUpd.state === "ready") return this.dbUpdateStatus();
    this._dbUpd = { state: "checking", pct: 0, label: "Checking…" };
    this._dbJob = (async () => {
      try {
        const info = await this.checkForUpdate();
        if (!info.available || !info.latest) { this._dbUpd = { state: "idle", needsAppUpdate: !!info.needsAppUpdate }; return; }
        const { id: version, name, size } = info.latest;
        const pending = updater.pendingUpdate(this.dbInstallPath);
        if (!pending || String(pending.version) !== version) {
          this._dbUpd = { state: "downloading", pct: 0, label: "Starting…", version, name, size };
          await updater.prepareUpdate(version, this.dbInstallPath, (p) => { this._dbUpd.pct = p.pct; this._dbUpd.label = p.label; });
        }
        this._dbUpd = { state: "ready", version, name };
      } catch (e) {
        this._dbUpd = { state: "error", error: e.message || String(e) };
      } finally {
        this._dbJob = null;
      }
    })();
    return this.dbUpdateStatus();
  }

  // Instant swap of a ready download (the renderer reloads afterwards).
  commitDbUpdate() {
    if (this._dbUpd.state !== "ready") return { ok: false, error: "no downloaded database is waiting" };
    if (this.questionDb) { this.questionDb.close(); this.questionDb = null; }
    let r = null;
    try {
      r = updater.commitUpdate(this.dbInstallPath);
      if (r) this.dbPath = this.dbInstallPath;
    } finally {
      this.questionDb = this._openQuestions();
    }
    this._dbUpd = { state: "idle" };
    return r ? { ok: true, result: r } : { ok: false, error: "the downloaded database could not be installed" };
  }

  // "Download & install" in Settings: the same job, waited on, then the swap.
  async applyUpdate(_version, onProgress) {
    this.startDbUpdate();
    const tick = setInterval(() => { const s = this._dbUpd; if (onProgress && s.state === "downloading") onProgress({ pct: s.pct, label: s.label }); }, 250);
    try { if (this._dbJob) await this._dbJob; } finally { clearInterval(tick); }
    if (this._dbUpd.state === "error") throw new Error(this._dbUpd.error);
    if (this._dbUpd.state !== "ready") throw new Error("no newer question database is published");
    const c = this.commitDbUpdate();
    if (!c.ok) throw new Error(c.error);
    return c.result;
  }

  // ── account + sync (desktop app) ──
  // The renderer calls the same /api/account/*, /api/friends* paths as on the
  // website; here they are forwarded to the account server with this profile's
  // token (which never reaches the renderer or its plugins). runtime.js sets
  // this.cloudFetch to Electron's net.fetch (the system's certificates, so it
  // works behind school filters that inspect HTTPS); plain fetch otherwise.
  _cloudKey() { return "cloud:" + this.userData.getActiveProfileId(); }
  _cloud() { try { return JSON.parse(this.userData.getConfig(this._cloudKey()) || "null"); } catch { return null; } }
  _setCloud(c) { if (c) this.userData.setConfig(this._cloudKey(), JSON.stringify(c)); else this.userData.deleteConfig(this._cloudKey()); }
  _deviceId() {
    let d = this.userData.getConfig("cloud_device");
    if (!d) { d = randomBytes(16).toString("base64url"); this.userData.setConfig("cloud_device", d); }
    return d;
  }
  async _cloudFetch(method, path, body, token) {
    const f = this.cloudFetch || fetch;
    let r;
    try {
      r = await f(CLOUD_URL + path, {
        method,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: method === "GET" ? undefined : JSON.stringify(body || {}),
        signal: AbortSignal.timeout(path === "/api/sync" ? 90000 : 20000),
      });
    } catch (e) { return { error: CLOUD_OFFLINE, offline: true }; }
    let data = null;
    try { data = await r.json(); } catch {}
    if (r.status === 401 && token) {
      // the sign-in ended (signed out elsewhere, password reset, expired)
      const c = this._cloud(); if (c && c.token === token) this._setCloud(null);
      return { error: "You were signed out. Sign in again.", signedOut: true };
    }
    if (!data) return { error: CLOUD_OFFLINE, offline: true };
    return data;
  }
  async cloudRoute(method, path, body) {
    body = body || {};
    const c = this._cloud();
    const key = method + " " + path;
    if (key === "GET /api/account/me") {
      if (!c) {
        // signed out: are accounts open on the server yet? (unreachable: let them try)
        const r = await this._cloudFetch("GET", "/api/account/me");
        return { available: r.error ? true : r.available !== false, app: true, google: !!r.google, user: null, required: false, ...(r.error ? { offline: true } : {}) };
      }
      const r = await this._cloudFetch("GET", "/api/account/me", null, c.token);
      if (r.signedOut) return { available: true, app: true, user: null, required: false, signedOutNote: r.error };
      if (r.error) return { available: true, app: true, user: c.user || null, required: false, offline: true, lastSync: c.lastSync || null, syncError: c.syncError || null };
      const now = this._cloud();
      if (now && r.user) { now.user = r.user; this._setCloud(now); }
      return { available: r.available !== false, app: true, google: !!r.google, user: r.user || null, required: false, lastSync: (now && now.lastSync) || null, syncError: (now && now.syncError) || null };
    }
    if (key === "POST /api/account/login") {
      const r = await this._cloudFetch("POST", "/api/account/login", { email: body.email, password: body.password, client: "app" });
      if (!r.ok || !r.token) return r.ok ? { error: "The server didn't sign this app in. Try again." } : r;
      // another account on this profile before: start its sync from scratch
      const same = c && c.user && r.user && c.user.email === r.user.email;
      this._setCloud({ token: r.token, user: r.user, pulled: same ? c.pulled || 0 : 0, pushed: same ? c.pushed || 0 : 0, lastSync: same ? c.lastSync || null : null });
      this._cloudFetch("POST", "/api/account/profile", { tz: body.tz, zone: body.zone, avatar: body.avatar }, r.token).catch(() => {});
      return { ok: true, user: r.user };
    }
    if (key === "POST /api/account/logout") {
      if (c) { await this._cloudFetch("POST", "/api/account/logout", {}, c.token).catch(() => {}); this._setCloud(null); }
      return { ok: true };
    }
    if (["POST /api/account/signup", "POST /api/account/resend", "POST /api/account/forgot"].includes(key)) return this._cloudFetch("POST", path, body);
    if (key === "POST /api/cloud/sync") return this.syncNow();
    // Sign in through the browser (Continue with Google): the server gives a code
    // and a poll secret (kept here), the browser page approves the code, and the
    // poll returns this app's token.
    if (key === "POST /api/account/app-link/start") {
      const r = await this._cloudFetch("POST", "/api/account/app-link/start", {});
      if (!r.ok) return r;
      this._appLink = { code: r.code, poll: r.poll, at: Date.now() };
      const url = r.url + (body.google ? "&google=1" : "");
      this._openExternal(url);
      return { ok: true, code: r.code, url };
    }
    if (key === "POST /api/account/app-link/poll") {
      const l = this._appLink;
      if (!l || Date.now() - l.at > 10 * 60e3) return { error: "This sign-in expired. Try again.", expired: true };
      const r = await this._cloudFetch("POST", "/api/account/app-link/poll", { code: l.code, poll: l.poll });
      if (!r.ok || !r.token) return r.error ? r : { pending: true };
      this._appLink = null;
      const same = c && c.user && r.user && c.user.email === r.user.email;
      this._setCloud({ token: r.token, user: r.user, pulled: same ? c.pulled || 0 : 0, pushed: same ? c.pushed || 0 : 0, lastSync: same ? c.lastSync || null : null });
      this._cloudFetch("POST", "/api/account/profile", { tz: body.tz, zone: body.zone }, r.token).catch(() => {});
      return { ok: true, user: r.user };
    }
    if (key === "POST /api/cloud/open") { this._openExternal(String(body.url || "")); return { ok: true }; }
    // the global leaderboard is public; the rest needs the account
    if (key === "GET /api/leaderboards") return this._cloudFetch("GET", path + (body.qs ? "?" + body.qs : ""), null, c && c.token);
    if (key === "GET /api/users/profile") return this._cloudFetch("GET", path + (body.qs ? "?" + body.qs : ""), null, c && c.token);
    // the shop (a room of your own) and room tickets: the account's, through the website
    if (key === "GET /api/shop/info") return this._cloudFetch("GET", path, null, c && c.token);
    // the Plugin Store's numbers (15.61): downloads and likes, kept by the website
    if (key === "GET /api/plugin-stats" || key === "POST /api/plugin-stats") return this._cloudFetch(method, path, method === "GET" ? null : body, c && c.token);
    if (key === "GET /api/shop/owned") return this._cloudFetch("GET", path, null, c && c.token);
    if (/^GET \/api\/shop\/(room-available|order|rooms)$/.test(key) || key === "POST /api/shop/checkout" || key === "POST /api/mp/ticket") {
      if (!c) return { error: "Sign in first.", authRequired: true };
      return this._cloudFetch(method, path + (method === "GET" && body.qs ? "?" + body.qs : ""), method === "GET" ? null : body, c.token);
    }
    // Clubs and team diagnostics (organizations, teams, reports) and the Teams / Organizations
    // leaderboards: the account's, through the website
    // (the Teams / Organizations rankings are public, as the global leaderboard is)
    if (key === "GET /api/leaderboards/groups") return this._cloudFetch("GET", path + (body.qs ? "?" + body.qs : ""), null, c && c.token);
    // share links: anyone may look at one; making one, or befriending / joining through one, is the account's
    if (key === "GET /api/links/view") return this._cloudFetch("GET", path + (body.qs ? "?" + body.qs : ""), null, c && c.token);
    if (key === "POST /api/links" || key === "POST /api/links/accept") {
      if (!c) return { error: "Sign in first.", authRequired: true };
      return this._cloudFetch("POST", path, body, c.token);
    }
    // reporting a question: to the site's admins, as this account (or a guest when signed out)
    if (key === "POST /api/reports") {
      // what you answered: the page's (the question on screen), else your latest attempt on this computer (15.19)
      let answer = body.answer && typeof body.answer === "object" ? body.answer : null;
      if (!answer) { try { answer = this.userData.lastAttempt(body.type === "bonus" ? "bonus" : "tossup", String(body.questionId || "")); } catch { answer = null; } }
      return this._cloudFetch("POST", path, { type: body.type, questionId: body.questionId, reason: body.reason, note: body.note, source: "app", answer, strictness: body.strictness }, c && c.token);
    }
    if (/^(GET|POST) \/api\/(clubs|diag)(\/[a-z-]+)*$/.test(key)) {
      if (!c) return { error: "Sign in first.", authRequired: true };
      return this._cloudFetch(method, path + (method === "GET" && body.qs ? "?" + body.qs : ""), method === "GET" ? null : body, c.token);
    }
    // (15.171) the quiz formats beyond quizbowl (testers): played on the account, so the website and the app keep one
    // set of stats and one XP
    if (/^(GET|POST) \/api\/fmt\/[a-z]+$/.test(key)) {
      if (!c) return { error: "Sign in first.", authRequired: true };
      return this._cloudFetch(method, path + (method === "GET" && body.qs ? "?" + body.qs : ""), method === "GET" ? null : body, c.token);
    }
    if (key === "POST /api/account/profile" || key === "GET /api/friends" || /^POST \/api\/friends\/(request|respond|remove)$/.test(key)
      || key === "GET /api/leaderboards/board" || /^POST \/api\/leaderboards\/(create|invite|respond|leave|remove|rename|delete)$/.test(key)) {
      if (!c) return { error: "Sign in first.", authRequired: true };
      return this._cloudFetch(method, path + (method === "GET" && body.qs ? "?" + body.qs : ""), method === "GET" ? null : body, c.token);
    }
    return { error: "Not available in the app" };
  }
  // Open an onlinequiz.net page in the person's own browser (Google won't sign
  // in inside an app window). Only the account server's own pages.
  _openExternal(url) {
    if (typeof url !== "string" || !url.startsWith(CLOUD_URL + "/")) return false;
    if (process.env.QB_NO_EXTERNAL_OPEN === "1") { this._lastOpened = url; return true; }   // tests
    const cmd = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url.replace(/&/g, "^&")]] : ["xdg-open", [url]];
    try { execFile(cmd[0], cmd[1], { windowsHide: true }, () => {}); return true; } catch { return false; }
  }

  // Two-way sync of the active profile with its account: push what changed
  // here, apply what changed there, in batches until both sides are done. One
  // run at a time; a change made meanwhile goes in the next run.
  syncNow() {
    if (!this._syncP) this._syncP = this._syncRun().finally(() => { this._syncP = null; });
    return this._syncP;
  }
  async _syncRun() {
    const pid = this.userData.getActiveProfileId();
    let c = this._cloud();
    if (!c) return { ok: false, signedOut: true };
    const device = this._deviceId(), t0 = Date.now();
    let pushed = 0, pulled = 0;
    for (let round = 0; round < 1000; round++) {
      const out = this.userData.exportChanges(c.pushed || 0, 1500);
      const r = await this._cloudFetch("POST", "/api/sync", { device, since: c.pulled || 0, changes: out.changes, limit: 2000 }, c.token);
      const cur = this._cloud();
      if (this.userData.getActiveProfileId() !== pid || !cur || cur.token !== c.token) return { ok: false, error: "The profile or account changed during the sync." };
      if (!r || !r.ok) {
        cur.syncError = (r && r.error) || "The sync didn't finish.";
        this._setCloud(cur);
        return { ok: false, error: cur.syncError, offline: !!(r && r.offline), signedOut: !!(r && r.signedOut) };
      }
      this.userData.applyChanges(r.changes, { assignSeq: false });
      c = { ...cur, pushed: out.cursor, pulled: r.cursor };
      this._setCloud(c);
      pushed += out.changes.length; pulled += (r.changes || []).length;
      if (!out.more && !r.more) break;
    }
    c.lastSync = Date.now(); c.syncError = null;
    this._setCloud(c);
    return { ok: true, pushed, pulled, lastSync: c.lastSync, ms: Date.now() - t0 };
  }

  async importQuestions(setsData, tossupsData, bonusesData) {
    // Writes QBReader-format rows; on the new database they would lack the tree,
    // flags and playable columns (and be hidden from practice).
    if (this.questionDb && this.questionDb.v2) throw new Error("Importing QBReader dumps is not supported on this question database");
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(this.dbPath);
    try {
      const insertSet = db.prepare(
        "INSERT OR IGNORE INTO sets (id, name, year, difficulty, standard) VALUES (?, ?, ?, ?, ?)"
      );
      const insertTossup = db.prepare(`
        INSERT OR IGNORE INTO tossups (id, question, question_sanitized, answer, answer_sanitized,
          category, subcategory, alternate_subcategory, difficulty, set_id, set_name, set_year,
          packet_id, packet_name, packet_number, question_number, standard)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertBonus = db.prepare(`
        INSERT OR IGNORE INTO bonuses (id, leadin, leadin_sanitized, parts, parts_sanitized,
          answers, answers_sanitized, category, subcategory, alternate_subcategory, difficulty,
          set_id, set_name, set_year, packet_id, packet_name,
          packet_number, question_number, point_values, standard)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      let imported = 0;
      for (const s of setsData) {
        insertSet.run(s.id, s.name, s.year, s.difficulty || 0, s.standard ? 1 : 0);
      }
      for (const t of tossupsData) {
        insertTossup.run(
          t.id, t.question || "", t.question_sanitized || "", t.answer || "", t.answer_sanitized || "",
          t.category || "", t.subcategory || "", t.alternate_subcategory || "", t.difficulty || 0, t.set_id || "", t.set_name || "",
          t.set_year || 0, t.packet_id || "", t.packet_name || "", t.packet_number || 0,
          t.question_number || 0, t.standard ? 1 : 0
        );
        imported++;
      }
      for (const b of bonusesData) {
        insertBonus.run(
          b.id, b.leadin || "", b.leadin_sanitized || "", JSON.stringify(b.parts || []),
          JSON.stringify(b.parts_sanitized || []), JSON.stringify(b.answers || []),
          JSON.stringify(b.answers_sanitized || []), b.category || "", b.subcategory || "",
          b.alternate_subcategory || "", b.difficulty || 0, b.set_id || "", b.set_name || "", b.set_year || 0,
          b.packet_id || "", b.packet_name || "", b.packet_number || 0,
          b.question_number || 0, JSON.stringify(b.values || [10,10,10]), b.standard ? 1 : 0
        );
        imported++;
      }

      db.exec("DELETE FROM tossups_fts");
      db.exec("DELETE FROM bonuses_fts");
      db.exec(`
        INSERT INTO tossups_fts(rowid, question_sanitized, answer_sanitized, category, subcategory, set_name)
        SELECT rowid, question_sanitized, answer_sanitized, category, subcategory, set_name FROM tossups
      `);
      db.exec(`
        INSERT INTO bonuses_fts(rowid, leadin_sanitized, parts_sanitized, answers_sanitized, category, subcategory, set_name)
        SELECT rowid, leadin_sanitized, parts_sanitized, answers_sanitized, category, subcategory, set_name FROM bonuses
      `);

      return { success: true, imported };
    } finally {
      db.close();
      if (this.questionDb) this.questionDb.close();
      this.questionDb = this._openQuestions();
    }
  }
}

const main = import.meta.url === `file://${process.argv[1]}`;
if (main) {
  const app = new App().init();

  console.log("QBReader Offline backend initialized.");
  console.log(`  Questions DB: ${app.dbPath}`);
  console.log(`  User Data DB: ${app.userDbPath}`);

  const tossupCount = app.getCount("tossups", {});
  const bonusCount = app.getCount("bonuses", {});
  const sets = app.getSets();

  console.log(`\n  Tossups: ${tossupCount}`);
  console.log(`  Bonuses: ${bonusCount}`);
  console.log(`  Sets: ${sets.length}`);

  const categories = app.getCategories("tossups");
  console.log(`\n  Top 5 Categories:`);
  categories.slice(0, 5).forEach((c) => {
    console.log(`    ${c.category}: ${c.count}`);
  });

  if (tossupCount > 0) {
    const randomTossup = app.getRandomTossup({});
    console.log(`\n  Random tossup: ${randomTossup.question_sanitized?.substring(0, 100)}...`);
    console.log(`  Answer: ${randomTossup.answer_sanitized}`);

    const checkResult = app.checkTossupAnswer(
      randomTossup.answer_sanitized,
      randomTossup
    );
    console.log(`  Self-check: ${checkResult.correct ? "CORRECT" : "INCORRECT"}`);
  }

  app.close();
}
