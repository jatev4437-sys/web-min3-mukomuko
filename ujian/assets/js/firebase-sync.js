import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js';
import {
  getFirestore,
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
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

const SYNCED_STATE_KEYS = new Set([
  'soalExtra',
  'soalDeleted',
  'soalSiswa',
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

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

let knownAttemptIds = new Set();
let isApplyingRemote = false;
let cloudConnected = false;

function shortKey(fullKey) {
  return String(fullKey || '').replace(/^eujian\./, '');
}

function makeAttemptDocId(rec) {
  const raw = (rec && (rec.id || ((rec.studentId || rec.nama || 'siswa') + '__' + (rec.mapel || 'ujian')))) || ('att_' + Date.now());
  return String(raw).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
}

function safeParse(str, fallback) {
  try {
    return typeof str === 'string' ? JSON.parse(str) : fallback;
  } catch (e) {
    return fallback;
  }
}

function applyStateSnap(snap) {
  isApplyingRemote = true;
  try {
    snap.forEach((d) => {
      if (!SYNCED_STATE_KEYS.has(d.id)) return;
      const data = d.data();
      if (data && typeof data.payload === 'string') {
        try {
          localStorage.setItem('eujian.' + d.id, data.payload);
        } catch (e) { /* ignore quota */ }
      }
    });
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
          items.push(parsed);
          nextIds.add(d.id);
        }
      }
    });
    knownAttemptIds = nextIds;
    items.sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0));
    try {
      localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(items));
    } catch (e) { /* ignore quota */ }
  } finally {
    isApplyingRemote = false;
  }
}

async function pushAttempts(list) {
  if (!Array.isArray(list)) return;
  const currentMap = new Map();
  for (const rec of list) {
    if (!rec || typeof rec !== 'object') continue;
    const docId = makeAttemptDocId(rec);
    currentMap.set(docId, rec);
  }

  const ops = [];
  for (const [docId, rec] of currentMap.entries()) {
    ops.push(
      setDoc(doc(db, 'eujian_attempts', docId), {
        id: docId,
        payload: JSON.stringify(rec),
        updatedAt: serverTimestamp()
      })
    );
  }
  for (const oldId of knownAttemptIds) {
    if (!currentMap.has(oldId)) {
      ops.push(deleteDoc(doc(db, 'eujian_attempts', oldId)));
    }
  }
  knownAttemptIds = new Set(currentMap.keys());
  await Promise.all(ops);
}

async function pushState(fullKey, value) {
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

let resolveReady;
const readyPromise = new Promise((res) => { resolveReady = res; });

window.EUJIAN_CLOUD = {
  ready: readyPromise,
  isConnected: () => cloudConnected,
  push(fullKey, value) {
    if (isApplyingRemote) return;
    if (fullKey === ATTEMPTS_KEY) {
      pushAttempts(value).catch((err) => {
        console.error('[E-Ujian Cloud] Gagal menyimpan hasil ujian:', err);
      });
      return;
    }
    const sk = shortKey(fullKey);
    if (SYNCED_STATE_KEYS.has(sk)) {
      pushState(fullKey, value).catch((err) => {
        console.error('[E-Ujian Cloud] Gagal menyimpan ' + sk + ':', err);
      });
    }
  },
  remove(fullKey) {
    if (isApplyingRemote) return;
    if (fullKey === ATTEMPTS_KEY) {
      pushAttempts([]).catch((err) => console.error('[E-Ujian Cloud] Gagal hapus hasil:', err));
      return;
    }
    const sk = shortKey(fullKey);
    if (SYNCED_STATE_KEYS.has(sk)) {
      pushState(fullKey, null).catch((err) => console.error('[E-Ujian Cloud] Gagal hapus ' + sk + ':', err));
    }
  }
};

async function initCloudSync() {
  try {
    const [stateSnap, attemptsSnap] = await Promise.all([
      getDocs(collection(db, 'eujian_state')),
      getDocs(collection(db, 'eujian_attempts'))
    ]);
    applyStateSnap(stateSnap);
    applyAttemptsSnap(attemptsSnap);
    cloudConnected = true;

    onSnapshot(collection(db, 'eujian_state'), (snap) => {
      applyStateSnap(snap);
    }, (err) => console.warn('[E-Ujian Cloud] state listener error:', err));

    onSnapshot(collection(db, 'eujian_attempts'), (snap) => {
      applyAttemptsSnap(snap);
    }, (err) => console.warn('[E-Ujian Cloud] attempts listener error:', err));
  } catch (err) {
    console.warn('[E-Ujian Cloud] Mode offline / belum terhubung Firestore:', err);
    cloudConnected = false;
  } finally {
    resolveReady(cloudConnected);
    setTimeout(() => {
      updateBadge(cloudConnected ? 'Cloud Terhubung' : 'Mode Offline', cloudConnected);
    }, 150);
  }
}

initCloudSync();
