export interface PickerQuestion {
  id: string;
  domain: string;
  targetRoles: string[];
  skillTags: string[];
  type: string; // MCQ | SHORT_ANSWER | HR
  difficulty: string; // EASY | MEDIUM | HARD
}

export interface PickerInput {
  domain: string;
  semester: number;
  skills: string[];
  targetRole: string;
  type: 'TECHNICAL' | 'HR' | 'MIXED';
  length: number;
  difficulty: 'AUTO' | 'EASY' | 'MEDIUM' | 'HARD';
  recentQuestionIds?: string[];
  pool: PickerQuestion[];
  shuffle?: boolean;
}

export interface PickerResult {
  questionIds: string[];
  gaps: string[];
  resolvedDifficulty: string;
}

function shuffleArr<T>(arr: T[], enabled = true): T[] {
  const copy = [...arr];
  if (!enabled) return copy;
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function extractProfileSkills(careerProfile: any): string[] {
  const raw = new Set<string>();
  const add = (val: unknown) => {
    const s = String(val || '').trim().toLowerCase();
    if (s) raw.add(s);
  };
  if (Array.isArray(careerProfile?.skillsJson)) {
    for (const s of careerProfile.skillsJson) {
      add(typeof s === 'string' ? s : s?.name || s?.label);
    }
  }
  if (Array.isArray(careerProfile?.projectsJson)) {
    for (const p of careerProfile.projectsJson) {
      const tech = p?.tech || p?.technologies || p?.stack;
      if (typeof tech === 'string') {
        tech.split(',').forEach((t) => add(t));
      } else if (Array.isArray(tech)) {
        tech.forEach((t) => add(t));
      }
    }
  }
  if (Array.isArray(careerProfile?.certificationsJson)) {
    for (const c of careerProfile.certificationsJson) {
      add(typeof c === 'string' ? c : c?.name || c?.title);
    }
  }
  return Array.from(raw);
}

export function pickInterviewQuestions(input: PickerInput): PickerResult {
  const {
    domain,
    semester,
    skills,
    targetRole,
    type,
    length,
    difficulty,
    recentQuestionIds = [],
    pool,
    shuffle = true,
  } = input;

  const year = Math.max(1, Math.ceil((semester || 1) / 2));
  let allowedDiffs: string[];
  let resolvedDifficulty: string;
  if (difficulty === 'AUTO') {
    if (year <= 2) {
      allowedDiffs = ['EASY'];
      resolvedDifficulty = 'EASY';
    } else if (year === 3) {
      allowedDiffs = ['MEDIUM'];
      resolvedDifficulty = 'MEDIUM';
    } else {
      allowedDiffs = ['MEDIUM', 'HARD'];
      resolvedDifficulty = 'MEDIUM_HARD';
    }
  } else {
    allowedDiffs = [difficulty];
    resolvedDifficulty = difficulty;
  }

  const recentSet = new Set(recentQuestionIds);
  const normSkills = skills.map((s) => s.toLowerCase().trim()).filter(Boolean);
  const skillSet = new Set(normSkills);
  const normRole = targetRole.toLowerCase().trim();

  const matchesDomainAndDiff = (q: PickerQuestion, ignoreDiff = false) => {
    const isHr = q.type === 'HR';
    const domainOk =
      q.domain === domain || (isHr && q.domain === 'GENERAL') || (type === 'HR' && q.domain === 'GENERAL');
    const diffOk = ignoreDiff || allowedDiffs.includes(q.difficulty);
    return domainOk && diffOk;
  };

  let candidates = pool.filter((q) => matchesDomainAndDiff(q, false));
  const nonRecent = candidates.filter((q) => !recentSet.has(q.id));
  if (nonRecent.length >= length) {
    candidates = nonRecent;
  } else if (candidates.length < length) {
    // Relax difficulty if pool is small so students still get questions
    const relaxed = pool.filter((q) => matchesDomainAndDiff(q, true));
    const relaxedNonRecent = relaxed.filter((q) => !recentSet.has(q.id));
    candidates = relaxedNonRecent.length >= length ? relaxedNonRecent : relaxed;
  }

  const pickTechnical = (techPool: PickerQuestion[], targetCount: number): string[] => {
    const picked: string[] = [];
    const used = new Set<string>();

    const addFrom = (list: PickerQuestion[], maxToTake: number) => {
      for (const q of shuffleArr(list, shuffle)) {
        if (picked.length >= targetCount || maxToTake <= 0) break;
        if (used.has(q.id)) continue;
        used.add(q.id);
        picked.push(q.id);
        maxToTake--;
      }
    };

    const skillMatched = techPool.filter((q) =>
      (q.skillTags || []).some((t) => skillSet.has(String(t).toLowerCase().trim())),
    );
    const roleMatched = techPool.filter((q) =>
      (q.targetRoles || []).some((r) => String(r).toLowerCase().trim() === normRole),
    );
    const domainCore = techPool;

    addFrom(skillMatched, Math.ceil(targetCount * 0.5));
    addFrom(roleMatched, Math.ceil(targetCount * 0.3));
    addFrom(domainCore, targetCount - picked.length);

    return picked;
  };

  let questionIds: string[] = [];
  const techCandidates = candidates.filter((q) => q.type !== 'HR' && q.domain === domain);
  const hrCandidates = candidates.filter((q) => q.type === 'HR');

  if (type === 'HR') {
    questionIds = shuffleArr(hrCandidates, shuffle)
      .slice(0, length)
      .map((q) => q.id);
  } else if (type === 'MIXED') {
    const hrTarget = Math.min(2, hrCandidates.length, length);
    const techTarget = Math.max(0, length - hrTarget);
    const techIds = pickTechnical(techCandidates, techTarget);
    const hrIds = shuffleArr(hrCandidates, shuffle)
      .slice(0, hrTarget)
      .map((q) => q.id);
    questionIds = [...techIds, ...hrIds];
    // Top up if either side had fewer
    if (questionIds.length < length) {
      const used = new Set(questionIds);
      for (const q of shuffleArr([...techCandidates, ...hrCandidates], shuffle)) {
        if (questionIds.length >= length) break;
        if (!used.has(q.id)) {
          used.add(q.id);
          questionIds.push(q.id);
        }
      }
    }
  } else {
    questionIds = pickTechnical(techCandidates, length);
  }

  // Record skill gaps where student had a skill with 0 matching questions in pool
  const gaps: string[] = [];
  for (const sk of normSkills) {
    const count = techCandidates.filter((q) =>
      (q.skillTags || []).some((t) => String(t).toLowerCase().trim() === sk),
    ).length;
    if (count === 0) gaps.push(sk);
  }

  return { questionIds, gaps, resolvedDifficulty };
}
