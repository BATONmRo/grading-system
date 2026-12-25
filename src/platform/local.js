const base = import.meta.url.startsWith('file:') ? '/api' : new URL('../../api', import.meta.url).pathname;

export async function request(path, data) {
  let response;
  let body;
  try {
    response = await fetch(base + path, {
      method: data === undefined ? 'GET' : 'POST',
      credentials: 'same-origin', cache: 'no-store',
      headers: data === undefined ? {} : { 'Content-Type': 'application/json', 'X-Grading-Request': '1' },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    body = await response.json();
  } catch {
    throw Object.assign(new Error('Не удалось связаться с сервером. Повторите попытку.'),
      { code: 'NETWORK' });
  }
  if (!response.ok) throw Object.assign(new Error(body.message || 'Ошибка сервера.'), { code: body.code });
  return body;
}

export function createLocalPlatform() {
  return {
    getSession: () => request('/session'),
    signIn: async () => { window.location.assign('./login.html'); },
    signOut: () => request('/logout', {}),
    loadJournal: () => request('/admin/journal'),
    loadAttendance: () => request('/admin/attendance-marks'),
    saveStages: data => request('/admin/stages', data),
    loadProgress: () => request('/progress'),
    importStudents: data => request('/admin/students', data),
    updateStudent: data => request('/admin/student', data),
    saveTeam: data => request('/admin/team', data),
  };
}
