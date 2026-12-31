export const INTERVIEW_CSV_HEADER =
  'domain,targetRoles,skillTags,type,difficulty,questionText,optionA,optionB,optionC,optionD,correctOption,modelAnswer,explanation';

export interface ParsedInterviewCsvRow {
  domain: string;
  targetRoles: string[];
  skillTags: string[];
  type: 'MCQ' | 'SHORT_ANSWER' | 'HR';
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  questionText: string;
  options: string[] | null;
  correctOptionIndex: number | null;
  modelAnswer: string | null;
  explanation: string | null;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseInterviewCsv(csvText: string, defaultDomain?: string): {
  rows: ParsedInterviewCsvRow[];
  errors: Array<{ row: number; message: string }>;
} {
  const lines = String(csvText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    return { rows: [], errors: [{ row: 1, message: 'CSV must include header row and at least one question row.' }] };
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const idxOf = (name: string) => headers.indexOf(name.toLowerCase());

  const rows: ParsedInterviewCsvRow[] = [];
  const errors: Array<{ row: number; message: string }> = [];

  for (let i = 1; i < lines.length; i++) {
    const rowNum = i + 1;
    const cols = parseCsvLine(lines[i]);
    const get = (name: string) => {
      const idx = idxOf(name);
      return idx >= 0 && idx < cols.length ? cols[idx].trim() : '';
    };

    // College questions sent to departments have no subject area; the caller passes GENERAL.
    const domain = (defaultDomain || get('domain')).toUpperCase();
    const type = get('type').toUpperCase() as any;
    const difficulty = (get('difficulty') || 'MEDIUM').toUpperCase() as any;
    const questionText = get('questionText');
    const targetRoles = get('targetRoles')
      ? get('targetRoles').split('|').map((s) => s.trim()).filter(Boolean)
      : [];
    const skillTags = get('skillTags')
      ? get('skillTags').split('|').map((s) => s.trim().toLowerCase()).filter(Boolean)
      : [];

    if (!domain) {
      errors.push({ row: rowNum, message: 'Missing domain' });
      continue;
    }
    if (!['MCQ', 'SHORT_ANSWER', 'HR'].includes(type)) {
      errors.push({ row: rowNum, message: `Invalid type "${type}" (use MCQ, SHORT_ANSWER, or HR)` });
      continue;
    }
    if (!['EASY', 'MEDIUM', 'HARD'].includes(difficulty)) {
      errors.push({ row: rowNum, message: `Invalid difficulty "${difficulty}" (use EASY, MEDIUM, or HARD)` });
      continue;
    }
    if (!questionText) {
      errors.push({ row: rowNum, message: 'Missing questionText' });
      continue;
    }

    let options: string[] | null = null;
    let correctOptionIndex: number | null = null;
    const modelAnswer = get('modelAnswer') || null;
    const explanation = get('explanation') || null;

    if (type === 'MCQ') {
      const optA = get('optionA');
      const optB = get('optionB');
      const optC = get('optionC');
      const optD = get('optionD');
      options = [optA, optB, optC, optD].filter(Boolean);
      if (options.length < 2) {
        errors.push({ row: rowNum, message: 'MCQ requires at least optionA and optionB' });
        continue;
      }
      const correctLetter = get('correctOption').toUpperCase();
      const mapIdx: Record<string, number> = { A: 0, B: 1, C: 2, D: 3 };
      if (!(correctLetter in mapIdx) || mapIdx[correctLetter] >= options.length) {
        errors.push({ row: rowNum, message: `Invalid correctOption "${correctLetter}" (use A-D)` });
        continue;
      }
      correctOptionIndex = mapIdx[correctLetter];
    } else if (!modelAnswer) {
      errors.push({ row: rowNum, message: `${type} requires modelAnswer` });
      continue;
    }

    rows.push({
      domain,
      targetRoles,
      skillTags,
      type,
      difficulty,
      questionText,
      options,
      correctOptionIndex,
      modelAnswer,
      explanation,
    });
  }

  return { rows, errors };
}
