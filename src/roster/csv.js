function parseRecords(source, delimiter) {
  const records = [];
  let fields = [];
  let value = '';
  let state = 'start';
  let line = 1;
  let recordLine = 1;
  let error = '';

  function finishField() {
    fields.push(value.trim());
    value = '';
    state = 'start';
  }

  function finishRecord() {
    finishField();
    if (fields.length > 1 || fields[0] || error) records.push({ line: recordLine, fields, error });
    fields = [];
    error = '';
  }

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '\n') {
      line += 1;
      if (state === 'quoted') {
        value += character;
      } else {
        finishRecord();
        recordLine = line;
      }
    } else if (character === '"' && (state === 'start' || state === 'quoted')) {
      if (state === 'start') {
        state = 'quoted';
      } else if (source[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        state = 'closed';
      }
    } else if (character === delimiter && state !== 'quoted') {
      finishField();
    } else if (state === 'closed') {
      if (character !== ' ' && character !== '\t') error = 'Лишний символ после закрывающей кавычки.';
    } else {
      if (character === '"' && state === 'plain') error = 'Кавычки должны охватывать поле целиком.';
      value += character;
      if (state === 'start') state = 'plain';
    }
  }

  if (state === 'quoted') error = 'Незакрытые кавычки.';
  finishRecord();
  return records;
}

function readHeader(source) {
  for (const delimiter of [',', ';']) {
    const [header, ...records] = parseRecords(source, delimiter);
    const columns = header?.fields.map(field => field.toLowerCase()) ?? [];
    const id = columns.indexOf('id');
    const name = columns.indexOf('name');
    if (!header?.error && columns.length === 2 && id >= 0 && name >= 0) {
      return { header, records, id, name };
    }
  }
  return null;
}

export function previewCsv(text, students) {
  const parsed = readHeader(text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
  const errors = [];
  const rows = [];
  const known = new Map(students.map(student => [student.externalId, student]));

  if (!parsed) return { rows, errors: ['Добавьте заголовки id и name. Разделитель — запятая или точка с запятой.'] };

  const seen = new Map();
  for (const { line, fields, error } of parsed.records) {
    const externalId = fields[parsed.id];
    const name = fields[parsed.name];
    let issue = error;
    if (!issue && (fields.length !== 2 || !externalId || !name)) {
      issue = 'Укажите ID и имя в двух отдельных полях.';
    }
    if (!issue && (Array.from(externalId).length > 160 || Array.from(name).length > 240)) {
      issue = 'ID слишком длинный (максимум 160 символов) или имя слишком длинное (максимум 240).';
    }
    if (!issue && seen.has(externalId)) issue = 'Этот ID уже указан в строке ' + seen.get(externalId) + '.';
    if (issue) {
      errors.push('Строка ' + line + '. ' + issue);
      continue;
    }
    seen.set(externalId, line);
    const previous = known.get(externalId);
    rows.push({ externalId, name, previousName: previous?.name ?? null });
  }
  if (!parsed.records.length) errors.push('Добавьте хотя бы одного студента.');
  return { rows, errors };
}
