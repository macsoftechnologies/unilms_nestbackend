import { pickInterviewQuestions, PickerQuestion } from './interview.picker';

describe('interview.picker', () => {
  const makeQ = (
    id: string,
    domain: string,
    type = 'MCQ',
    difficulty = 'MEDIUM',
    skillTags: string[] = [],
    targetRoles: string[] = [],
  ): PickerQuestion => ({
    id,
    domain,
    type,
    difficulty,
    skillTags,
    targetRoles,
  });

  it('picks HPLC/GMP skill questions first for B.Pharm student, then role, then core, never CSE', () => {
    const pool: PickerQuestion[] = [
      makeQ('ph-hplc-1', 'PHARMACY', 'MCQ', 'MEDIUM', ['hplc'], ['Quality Control Analyst']),
      makeQ('ph-gmp-1', 'PHARMACY', 'MCQ', 'MEDIUM', ['gmp'], []),
      makeQ('ph-role-1', 'PHARMACY', 'MCQ', 'MEDIUM', [], ['Quality Control Analyst']),
      makeQ('ph-core-1', 'PHARMACY', 'MCQ', 'MEDIUM', [], []),
      makeQ('ph-core-2', 'PHARMACY', 'SHORT_ANSWER', 'MEDIUM', [], []),
      makeQ('cse-1', 'CSE', 'MCQ', 'MEDIUM', ['react'], ['Software Engineer']),
    ];

    const res = pickInterviewQuestions({
      domain: 'PHARMACY',
      semester: 5,
      skills: ['HPLC', 'GMP', 'Chromatography'],
      targetRole: 'Quality Control Analyst',
      type: 'TECHNICAL',
      length: 5,
      difficulty: 'AUTO',
      pool,
      shuffle: false,
    });

    expect(res.resolvedDifficulty).toBe('MEDIUM');
    expect(res.questionIds).not.toContain('cse-1');
    expect(res.questionIds.slice(0, 2)).toEqual(['ph-hplc-1', 'ph-gmp-1']);
    expect(res.questionIds).toContain('ph-role-1');
    expect(res.gaps).toContain('chromatography');
  });

  it('picks React/SQL questions for CSE student', () => {
    const pool: PickerQuestion[] = [
      makeQ('cse-react', 'CSE', 'MCQ', 'EASY', ['react'], ['Frontend Developer']),
      makeQ('cse-sql', 'CSE', 'MCQ', 'EASY', ['sql'], ['Backend Developer']),
      makeQ('cse-core', 'CSE', 'MCQ', 'EASY', [], []),
      makeQ('hr-1', 'GENERAL', 'HR', 'EASY', [], []),
    ];

    const res = pickInterviewQuestions({
      domain: 'CSE',
      semester: 2,
      skills: ['React', 'SQL'],
      targetRole: 'Frontend Developer',
      type: 'MIXED',
      length: 4,
      difficulty: 'AUTO',
      pool,
      shuffle: false,
    });

    expect(res.resolvedDifficulty).toBe('EASY');
    expect(res.questionIds).toHaveLength(4);
    expect(res.questionIds).toContain('cse-react');
    expect(res.questionIds).toContain('cse-sql');
    expect(res.questionIds[3]).toBe('hr-1');
  });

  it('still picks role/core questions when student has no skills', () => {
    const pool: PickerQuestion[] = [
      makeQ('cse-1', 'CSE', 'MCQ', 'MEDIUM', [], ['Software Engineer']),
      makeQ('cse-2', 'CSE', 'MCQ', 'MEDIUM', [], []),
    ];

    const res = pickInterviewQuestions({
      domain: 'CSE',
      semester: 6,
      skills: [],
      targetRole: 'Software Engineer',
      type: 'TECHNICAL',
      length: 2,
      difficulty: 'AUTO',
      pool,
      shuffle: false,
    });

    expect(res.questionIds).toEqual(['cse-1', 'cse-2']);
    expect(res.gaps).toEqual([]);
  });

  it('handles empty question bank gracefully', () => {
    const res = pickInterviewQuestions({
      domain: 'PHARMACY',
      semester: 1,
      skills: ['hplc'],
      targetRole: 'Quality Control Analyst',
      type: 'TECHNICAL',
      length: 10,
      difficulty: 'AUTO',
      pool: [],
      shuffle: false,
    });

    expect(res.questionIds).toEqual([]);
    expect(res.gaps).toEqual(['hplc']);
  });
});
