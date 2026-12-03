import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut as fbSignOut,
  updatePassword as fbUpdatePassword
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  query,
  where,
  limit,
  getDocs,
  setDoc,
  deleteDoc,
  writeBatch,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyBDGPRskvHysaHwnhcvux0WHH7zs5zNka0',
  authDomain: 'web-min3-mukomuko.firebaseapp.com',
  projectId: 'web-min3-mukomuko',
  storageBucket: 'web-min3-mukomuko.firebasestorage.app',
  messagingSenderId: '770409585438',
  appId: '1:770409585438:web:3b4b511189a26fff14870f'
};

const STAFF_EMAIL_MAP = {
  admin: 'admin@min3mukomuko.sch.id',
  guru: 'guru@min3mukomuko.sch.id',
  kepala: 'kepala@min3mukomuko.sch.id'
};
const STAFF_EMAIL_SET = new Set(Object.values(STAFF_EMAIL_MAP));

const SYNCED_STATE_KEYS = new Set([
  'soalDeleted',
  'schedulesExtra',
  'schedulesDeleted',
  'absensiUjian',
  'studentsExtra',
  'studentsDeleted',
  'teachersExtra',
  'teachersDeleted',
  'akun',
  'passwords',
  'profiles',
  'profilMadrasah',
  'settings',
  'resultsDeleted'
]);

const ATTEMPTS_KEY = 'eujian.attempts';
const QUESTIONS_KEY = 'eujian.soalExtra';

window.EUJIAN_MEM = window.EUJIAN_MEM || Object.create(null);

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let knownAttemptIds = new Set();
let knownQuestionIds = new Set();
let knownQuestionHashes = new Map();
let pendingWrites = new Set();
let isApplyingRemote = false;
let cloudConnected = false;
let unsubState = null;
let unsubQuestions = null;
let unsubAttempts = null;

function trackWrite(promise) {
  const p = Promise.resolve(promise);
  pendingWrites.add(p);
  p.finally(() => pendingWrites.delete(p));
  return p;
}

function shortKey(fullKey) {
  return String(fullKey || '').replace(/^eujian\./, '');
}

function isStaffUser(user) {
  return Boolean(
    user &&
    !user.isAnonymous &&
    user.email &&
    STAFF_EMAIL_SET.has(String(user.email).toLowerCase())
  );
}

function resolveStaffEmail(usernameOrEmail) {
  const clean = String(usernameOrEmail || '').trim().toLowerCase();
  if (STAFF_EMAIL_MAP[clean]) return STAFF_EMAIL_MAP[clean];
  if (STAFF_EMAIL_SET.has(clean)) return clean;
  return null;
}

function makeAttemptDocId(rec, uid) {
  const raw = (rec && (rec.id || ((rec.studentId || rec.nama || 'siswa') + '__' + (rec.mapel || 'ujian')))) || ('att_' + Date.now());
  const base = String(raw).replace(/[^a-zA-Z0-9_-]/g, '_');
  const suffix = uid ? '_' + String(uid).slice(0, 8) : '';
  return (base.endsWith(suffix) ? base : (base + suffix)).slice(0, 120);
}

function makeQuestionDocId(q, idx) {
  const raw = (q && q.id) ? String(q.id) : ('q_' + Date.now() + '_' + idx);
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
}

function safeParse(str, fallback) {
  try {
    return typeof str === 'string' ? JSON.parse(str) : fallback;
  } catch (e) {
    return fallback;
  }
}

function writeCache(fullKey, rawJson) {
  window.EUJIAN_MEM[fullKey] = rawJson;
  try {
    localStorage.setItem(fullKey, rawJson);
  } catch (e) {
    /* localStorage > 5MB fallback: kept safely in EUJIAN_MEM */
  }
}

function applyStateSnap(snap) {
  isApplyingRemote = true;
  try {
    snap.forEach((d) => {
      if (!SYNCED_STATE_KEYS.has(d.id)) return;
      const data = d.data();
      if (data && typeof data.payload === 'string') {
        writeCache('eujian.' + d.id, data.payload);
      }
    });
  } finally {
    isApplyingRemote = false;
  }
}

function applyQuestionsSnap(snap) {
  isApplyingRemote = true;
  try {
    const items = [];
    const nextIds = new Set();
    const nextHashes = new Map();
    snap.forEach((d) => {
      const data = d.data();
      if (data && typeof data.payload === 'string') {
        const parsed = safeParse(data.payload, null);
        if (parsed && typeof parsed === 'object') {
          if (!parsed.id) parsed.id = d.id;
          items.push(parsed);
          nextIds.add(d.id);
          nextHashes.set(d.id, data.payload);
        }
      }
    });
    knownQuestionIds = nextIds;
    knownQuestionHashes = nextHashes;
    writeCache(QUESTIONS_KEY, JSON.stringify(items));
  } finally {
    isApplyingRemote = false;
  }
}

function applyAttemptsSnap(snap) {
  isApplyingRemote = true;
  try {
    const items = [];
    const nextIds = new Set();
    snap.forEach((d) => {
      const data = d.data();
      if (data && typeof data.payload === 'string') {
        const parsed = safeParse(data.payload, null);
        if (parsed && typeof parsed === 'object') {
          if (!parsed.id) parsed.id = d.id;
          if (!parsed.uid && data.uid) parsed.uid = data.uid;
          items.push(parsed);
          nextIds.add(d.id);
        }
      }
    });
    knownAttemptIds = nextIds;
    items.sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
    writeCache(ATTEMPTS_KEY, JSON.stringify(items));
  } finally {
    isApplyingRemote = false;
  }
}

async function pushQuestions(list) {
  const user = auth.currentUser;
  if (!isStaffUser(user)) {
    throw new Error('Sesi Firebase Auth staf belum aktif. Klik Keluar lalu login ulang sebagai admin/guru.');
  }
  if (!Array.isArray(list)) return;
  const currentMap = new Map();

  for (let i = 0; i < list.length; i++) {
    const q = list[i];
    if (!q || typeof q !== 'object') continue;
    const docId = makeQuestionDocId(q, i);
    q.id = docId;
    currentMap.set(docId, JSON.stringify(q));
  }

  const actions = [];
  for (const [docId, payload] of currentMap.entries()) {
    if (knownQuestionHashes.get(docId) === payload) continue;
    actions.push({ type: 'set', docId, payload });
  }
  for (const oldId of knownQuestionIds) {
    if (!currentMap.has(oldId)) {
      actions.push({ type: 'del', docId: oldId });
    }
  }

  const CHUNK = 400;
  for (let i = 0; i < actions.length; i += CHUNK) {
    const batch = writeBatch(db);
    const slice = actions.slice(i, i + CHUNK);
    for (const act of slice) {
      const ref = doc(db, 'eujian_questions', act.docId);
      if (act.type === 'set') {
        batch.set(ref, { id: act.docId, payload: act.payload, updatedAt: serverTimestamp() });
      } else {
        batch.delete(ref);
      }
    }
    await batch.commit();
  }
  knownQuestionIds = new Set(currentMap.keys());
  knownQuestionHashes = currentMap;
}

async function pushAttempts(list) {
  const user = auth.currentUser;
  if (!user || !Array.isArray(list)) return;
  const staff = isStaffUser(user);
  const currentMap = new Map();

  for (const rec of list) {
    if (!rec || typeof rec !== 'object') continue;
    const ownerUid = rec.uid || user.uid;
    if (!staff && ownerUid !== user.uid) continue;
    const docId = rec.id && knownAttemptIds.has(rec.id) ? rec.id : makeAttemptDocId(rec, ownerUid);
    rec.id = docId;
    rec.uid = ownerUid;
    currentMap.set(docId, rec);
  }

  const ops = [];
  for (const [docId, rec] of currentMap.entries()) {
    ops.push(
      setDoc(doc(db, 'eujian_attempts', docId), {
        id: docId,
        uid: rec.uid,
        payload: JSON.stringify(rec),
        updatedAt: serverTimestamp()
      })
    );
  }
  if (staff) {
    for (const oldId of knownAttemptIds) {
      if (!currentMap.has(oldId)) {
        ops.push(deleteDoc(doc(db, 'eujian_attempts', oldId)));
      }
    }
  }
  knownAttemptIds = new Set(currentMap.keys());
  if (ops.length) await Promise.all(ops);
}

async function pushState(fullKey, value) {
  const user = auth.currentUser;
  if (!isStaffUser(user)) return;
  const sk = shortKey(fullKey);
  if (!SYNCED_STATE_KEYS.has(sk)) return;
  const payload = JSON.stringify(value == null ? null : value);
  await setDoc(doc(db, 'eujian_state', sk), {
    payload,
    updatedAt: serverTimestamp()
  });
}

function updateBadge(statusText, ok) {
  let el = document.getElementById('eujianCloudBadge');
  if (!el) {
    const target = document.querySelector('.topbar-actions') || document.querySelector('.topbar');
    if (!target) return;
    el = document.createElement('span');
    el.id = 'eujianCloudBadge';
    el.style.cssText = 'font-size:12px;padding:4px 10px;border-radius:999px;font-weight:600;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;';
    target.prepend(el);
  }
  el.textContent = (ok ? '● ' : '○ ') + statusText;
  el.style.background = ok ? 'rgba(15,122,99,0.12)' : 'rgba(180,83,9,0.12)';
  el.style.color = ok ? '#0f7a63' : '#b45309';
}

function detachListeners() {
  if (unsubState) { try { unsubState(); } catch (e) {} unsubState = null; }
  if (unsubQuestions) { try { unsubQuestions(); } catch (e) {} unsubQuestions = null; }
  if (unsubAttempts) { try { unsubAttempts(); } catch (e) {} unsubAttempts = null; }
}

async function attachAndHydrate(user) {
  detachListeners();
  if (!user) return;
  const staff = isStaffUser(user);
  const stateQuery = query(collection(db, 'eujian_state'), limit(50));
  const questionsQuery = query(collection(db, 'eujian_questions'), limit(5000));
  const attemptsQuery = staff
    ? query(collection(db, 'eujian_attempts'), limit(10000))
    : query(collection(db, 'eujian_attempts'), where('uid', '==', user.uid), limit(200));

  const [stateSnap, questionsSnap, attemptsSnap] = await Promise.all([
    getDocs(stateQuery),
    getDocs(questionsQuery),
    getDocs(attemptsQuery)
  ]);
  applyStateSnap(stateSnap);
  applyQuestionsSnap(questionsSnap);
  applyAttemptsSnap(attemptsSnap);
  cloudConnected = true;

  unsubState = onSnapshot(stateQuery, (snap) => {
    applyStateSnap(snap);
  }, (err) => console.warn('[E-Ujian Cloud] state listener error:', err));

  unsubQuestions = onSnapshot(questionsQuery, (snap) => {
    applyQuestionsSnap(snap);
  }, (err) => console.warn('[E-Ujian Cloud] questions listener error:', err));

  unsubAttempts = onSnapshot(attemptsQuery, (snap) => {
    applyAttemptsSnap(snap);
  }, (err) => console.warn('[E-Ujian Cloud] attempts listener error:', err));

  setTimeout(() => {
    updateBadge(staff ? 'Firebase Auth · Staf' : 'Firebase Auth · Siswa', true);
  }, 150);
}

let resolveReady;
const readyPromise = new Promise((res) => { resolveReady = res; });

window.EUJIAN_CLOUD = {
  ready: readyPromise,
  isConnected: () => cloudConnected,
  isStaff: () => isStaffUser(auth.currentUser),
  getUid: () => (auth.currentUser ? auth.currentUser.uid : null),
  async signInStaff(usernameOrEmail, password) {
    const email = resolveStaffEmail(usernameOrEmail);
    if (!email) {
      return { ok: false, notStaffEmail: true, message: 'Gunakan akun staf resmi (admin, guru, atau kepala).' };
    }
    try {
      const cred = await signInWithEmailAndPassword(auth, email, String(password || ''));
      await attachAndHydrate(cred.user);
      return { ok: true, user: cred.user };
    } catch (err) {
      return { ok: false, message: 'Kata sandi Firebase Auth salah atau akun tidak ditemukan.' };
    }
  },
  async signInStudent() {
    try {
      if (isStaffUser(auth.currentUser)) {
        await fbSignOut(auth);
      }
      if (!auth.currentUser) {
        await signInAnonymously(auth);
      }
      await attachAndHydrate(auth.currentUser);
      return { ok: true, user: auth.currentUser };
    } catch (err) {
      return { ok: false, message: 'Gagal membuat sesi Firebase Auth siswa.' };
    }
  },
  async signOut() {
    detachListeners();
    try {
      await fbSignOut(auth);
      await signInAnonymously(auth);
      await attachAndHydrate(auth.currentUser);
    } catch (err) {
      console.warn('[E-Ujian Cloud] signOut warning:', err);
    }
  },
  async changeStaffPassword(newPass) {
    if (!isStaffUser(auth.currentUser)) return { ok: false };
    try {
      await fbUpdatePassword(auth.currentUser, String(newPass || ''));
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err && err.message };
    }
  },
  async flush() {
    if (!pendingWrites.size) return { ok: true };
    const results = await Promise.allSettled(Array.from(pendingWrites));
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) return { ok: false, message: failed.reason && failed.reason.message ? failed.reason.message : 'Gagal menyimpan ke Firebase.' };
    return { ok: true };
  },
  push(fullKey, value) {
    if (isApplyingRemote) return Promise.resolve();
    if (fullKey === ATTEMPTS_KEY) {
      return trackWrite(pushAttempts(value)).catch((err) => {
        console.error('[E-Ujian Cloud] Gagal menyimpan hasil ujian:', err);
        throw err;
      });
    }
    if (fullKey === QUESTIONS_KEY) {
      return trackWrite(pushQuestions(value)).catch((err) => {
        console.error('[E-Ujian Cloud] Gagal menyimpan bank soal:', err);
        throw err;
      });
    }
    const sk = shortKey(fullKey);
    if (SYNCED_STATE_KEYS.has(sk)) {
      return trackWrite(pushState(fullKey, value)).catch((err) => {
        console.error('[E-Ujian Cloud] Gagal menyimpan ' + sk + ':', err);
        throw err;
      });
    }
    return Promise.resolve();
  },
  remove(fullKey) {
    if (isApplyingRemote) return;
    if (fullKey === ATTEMPTS_KEY) {
      pushAttempts([]).catch((err) => console.error('[E-Ujian Cloud] Gagal hapus hasil:', err));
      return;
    }
    if (fullKey === QUESTIONS_KEY) {
      pushQuestions([]).catch((err) => console.error('[E-Ujian Cloud] Gagal hapus soal:', err));
      return;
    }
    const sk = shortKey(fullKey);
    if (SYNCED_STATE_KEYS.has(sk)) {
      pushState(fullKey, null).catch((err) => console.error('[E-Ujian Cloud] Gagal hapus ' + sk + ':', err));
    }
  }
};

function waitForInitialAuth() {
  return new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (user) => {
      unsub();
      resolve(user);
    }, () => {
      unsub();
      resolve(null);
    });
  });
}

async function initCloudSync() {
  try {
    let user = await waitForInitialAuth();
    if (!user) {
      const cred = await signInAnonymously(auth);
      user = cred.user;
    }
    await attachAndHydrate(user);
  } catch (err) {
    console.warn('[E-Ujian Cloud] Mode offline / gagal inisialisasi Firebase Auth:', err);
    cloudConnected = false;
    setTimeout(() => updateBadge('Mode Offline', false), 150);
  } finally {
    resolveReady(cloudConnected);
  }
}

initCloudSync();
