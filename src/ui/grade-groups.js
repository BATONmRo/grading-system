export function groupByTeam(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.teamKey ?? row.currentTeamId ?? row.teamName ?? null;
    if (!groups.has(key)) groups.set(key, { key, name: row.teamName ?? 'Без команды', rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].sort((a, b) => {
    if (a.key === null) return b.key === null ? 0 : 1;
    if (b.key === null) return -1;
    return a.name.localeCompare(b.name, 'ru');
  }).map(group => ({ ...group, rows: group.rows.sort((a, b) => a.name.localeCompare(b.name, 'ru')) }));
}
