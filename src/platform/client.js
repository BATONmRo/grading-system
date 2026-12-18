const CLERK_VERSION = '5.120.0';

const messages = {
  UNAUTHORIZED: 'Войдите в кабинет преподавателя.',
  FORBIDDEN: 'У этой учётной записи нет доступа к журналу.',
  VALIDATION: 'Проверьте заполненные поля и состав участников.',
  CONFLICT: 'Журнал уже изменился. Обновите данные и повторите правку.',
  NETWORK: 'Не удалось связаться с сервисом. Повторите попытку.',
  CONFIG: 'Подключение к сервису ещё не настроено.',
};

export function platformError(code) {
  return Object.assign(new Error(messages[code]), { code });
}

function httpsUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw platformError('CONFIG');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw platformError('CONFIG');
  }
  return url;
}

async function loadClerk(key, signInUrl) {
  const match = /^pk_(?:test|live)_([A-Za-z0-9+/_=-]+)$/.exec(key);
  if (!match) throw platformError('CONFIG');
  let domain;
  try {
    const encoded = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const decoded = atob(encoded);
    if (!decoded.endsWith('$')) throw new Error();
    domain = decoded.slice(0, -1);
  } catch {
    throw platformError('CONFIG');
  }
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(domain)) {
    throw platformError('CONFIG');
  }

  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://' + domain + '/npm/@clerk/clerk-js@' + CLERK_VERSION + '/dist/clerk.browser.js';
    script.crossOrigin = 'anonymous';
    script.dataset.clerkPublishableKey = key;
    script.onload = resolve;
    script.onerror = () => {
      script.remove();
      reject(platformError('NETWORK'));
    };
    document.head.append(script);
  });

  const clerk = globalThis.Clerk;
  if (!clerk?.load) throw platformError('CONFIG');
  await clerk.load({ signInUrl });
  return clerk;
}

function classifyRpcFailure(status, postgresCode) {
  if (postgresCode === '40001') return 'CONFLICT';
  if (postgresCode === '42501' || status === 403) return 'FORBIDDEN';
  if (status === 401) return 'UNAUTHORIZED';
  if (postgresCode?.startsWith('22') || postgresCode?.startsWith('23') || postgresCode === '21000') return 'VALIDATION';
  if (status === 404 || postgresCode === 'PGRST202') return 'CONFIG';
  return 'NETWORK';
}

export function createPlatform(settings, dependencies = {}) {
  const fetchRequest = dependencies.fetch ?? ((...args) => fetch(...args));
  const initClerk = dependencies.loadClerk ?? loadClerk;
  const getLocation = dependencies.location ?? (() => globalThis.location);
  let clerkPromise;

  function getClerk() {
    if (!settings.clerkPublishableKey) throw platformError('CONFIG');
    clerkPromise ??= Promise.resolve()
      .then(() => initClerk(settings.clerkPublishableKey, httpsUrl(settings.clerkSignInUrl).href))
      .catch(error => {
        clerkPromise = undefined;
        throw error.code === 'CONFIG' ? error : platformError('NETWORK');
      });
    return clerkPromise;
  }

  async function getToken() {
    const clerk = await getClerk();
    if (!clerk.session) return null;
    try {
      return await clerk.session.getToken();
    } catch {
      throw platformError('NETWORK');
    }
  }

  async function rpc(name, payload = {}, token = null) {
    const url = httpsUrl(settings.supabaseUrl);
    const key = settings.supabasePublishableKey;
    if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) throw platformError('CONFIG');
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    let response, body;
    try {
      response = await fetchRequest(new URL('/rest/v1/rpc/' + name, url), {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        cache: 'no-store',
      });
      body = await response.json();
    } catch {
      throw platformError('NETWORK');
    }
    if (!response.ok) throw platformError(classifyRpcFailure(response.status, body?.code));
    return body;
  }

  async function privateRpc(name, payload) {
    const token = await getToken();
    if (!token) throw platformError('UNAUTHORIZED');
    return rpc(name, payload, token);
  }

  async function getSession() {
    const token = await getToken();
    if (!token) return { role: 'guest' };
    const permitted = await rpc('grading_is_teacher', {}, token);
    return { role: permitted === true ? 'teacher' : 'forbidden' };
  }

  async function signIn() {
    const clerk = await getClerk();
    const returnUrl = new URL('./teacher.html', getLocation().href).href;
    try {
      await clerk.redirectToSignIn({ signInForceRedirectUrl: returnUrl });
    } catch {
      throw platformError('NETWORK');
    }
  }

  async function signOut() {
    const clerk = await getClerk();
    try {
      await clerk.signOut();
    } catch {
      throw platformError('NETWORK');
    }
  }

  return {
    getSession,
    signIn,
    signOut,
    loadJournal: () => privateRpc('grading_journal'),
    saveStages: ({ expectedVersion, stages }) =>
      privateRpc('grading_save_stages', { expected_version: expectedVersion, changes: stages }),
    loadProgress: () => rpc('grading_progress'),
    importStudents: ({ expectedVersion, students }) =>
      privateRpc('grading_import_students', { expected_version: expectedVersion, rows: students }),
    saveTeam: ({ expectedVersion, teamId, name, memberIds }) =>
      privateRpc('grading_save_team', {
        expected_version: expectedVersion, target_id: teamId, team_name: name, member_ids: memberIds,
      }),
  };
}
