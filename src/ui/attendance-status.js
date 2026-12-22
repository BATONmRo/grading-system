export function attendanceStatus(records, studentId, lessonId) {
  const record = records.find(item => item.studentId === studentId && item.lessonId === lessonId);
  if (!record) return { state: 'missing', label: 'Нет отметки по QR' };
  if (!record.present) return { state: 'removed', label: 'Отметка снята' };
  if (record.source === 'qr') return { state: 'qr', label: 'Отметился по QR' };
  return { state: 'manual', label: 'Отмечен вручную' };
}
