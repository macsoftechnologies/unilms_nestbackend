import { BadRequestException } from '@nestjs/common';
import { parseVideoLink } from '../../modules/lms/studio.service';

export const ALLOWED_ASSESSMENT_SUBMISSION_TYPES = [
  'TEXT',
  'FILE',
  'BOTH',
  'CBT_QUIZ',
  'INTERACTIVE_VIDEO',
] as const;

export interface AssessmentMcqItem {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  marks: number;
  pauseAtSeconds?: number | null;
}

/** Validates and normalizes MCQ items (and video-pause timestamps for INTERACTIVE_VIDEO). */
export function normalizeQuizConfig(
  rawItems: any,
  submissionType: string,
): AssessmentMcqItem[] {
  const list = Array.isArray(rawItems) ? rawItems : [];
  if (submissionType === 'CBT_QUIZ' || submissionType === 'INTERACTIVE_VIDEO') {
    if (list.length === 0) {
      throw new BadRequestException(
        submissionType === 'INTERACTIVE_VIDEO'
          ? 'Add at least one video-pause MCQ checkpoint.'
          : 'Add at least one MCQ question for CBT Online Quiz.',
      );
    }
  } else {
    return [];
  }

  const normalized = list.map((item, idx) => {
    const question = String(item?.question || item?.questionText || '').trim();
    if (!question) {
      throw new BadRequestException(`Question ${idx + 1} text is required.`);
    }

    const rawOptions = Array.isArray(item?.options) ? item.options : [];
    const options = rawOptions.map((o: any) => String(o || '').trim()).filter(Boolean);
    if (options.length < 2 || options.length > 6) {
      throw new BadRequestException(`Question ${idx + 1} must have 2 to 6 non-empty options.`);
    }

    const correctIndex = Number(
      item?.correctIndex !== undefined ? item.correctIndex : item?.correctOption,
    );
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
      throw new BadRequestException(`Select a valid correct option for Question ${idx + 1}.`);
    }

    const marksNum = item?.marks !== undefined && item?.marks !== '' ? Number(item.marks) : 1;
    if (!Number.isFinite(marksNum) || marksNum <= 0) {
      throw new BadRequestException(`Question ${idx + 1} marks must be greater than 0.`);
    }

    let pauseAtSeconds: number | null = null;
    if (submissionType === 'INTERACTIVE_VIDEO') {
      const rawSec = Number(item?.pauseAtSeconds ?? item?.timestampSec ?? 0);
      if (!Number.isFinite(rawSec) || rawSec < 1) {
        throw new BadRequestException(
          `Checkpoint ${idx + 1} must have a valid pause timestamp (at least 1 second).`,
        );
      }
      pauseAtSeconds = Math.round(rawSec);
    }

    return {
      id: String(item?.id || `q-${idx + 1}`),
      question,
      options,
      correctIndex,
      marks: marksNum,
      ...(pauseAtSeconds !== null ? { pauseAtSeconds } : {}),
    };
  });

  if (submissionType === 'INTERACTIVE_VIDEO') {
    normalized.sort((a, b) => (a.pauseAtSeconds || 0) - (b.pauseAtSeconds || 0));
  }

  return normalized;
}

/** Validates and normalizes videoUrl when modality is INTERACTIVE_VIDEO. */
export function normalizeAssessmentVideoUrl(
  rawUrl: any,
  submissionType: string,
): string | null {
  if (submissionType !== 'INTERACTIVE_VIDEO') return null;
  const parsed = parseVideoLink(String(rawUrl || ''));
  return parsed.embedUrl;
}

/** Strips answer keys before returning an ungraded or unpublished MCQ / Video assessment to a student. */
export function sanitizeQuizConfigForStudent(
  quizConfigJson: any,
  includeAnswers: boolean,
): any[] {
  const list = Array.isArray(quizConfigJson) ? quizConfigJson : [];
  if (includeAnswers) return list;
  return list.map(({ correctIndex: _omit, correctOption: _omit2, ...rest }: any) => rest);
}

/** Extracts clean { [questionId]: selectedIndex } draft/answer map from raw client or stored answersJson. */
export function extractStudentAnswerMap(raw: any): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw) return out;
  if (raw.myAnswers && typeof raw.myAnswers === 'object' && !Array.isArray(raw.myAnswers)) {
    for (const [k, v] of Object.entries(raw.myAnswers)) {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 0) out[String(k)] = n;
    }
    return out;
  }
  const source = Array.isArray(raw.answers) ? raw.answers : Array.isArray(raw) ? raw : raw.answers || raw;
  if (Array.isArray(source)) {
    for (const entry of source) {
      if (entry && entry.questionId !== undefined && entry.selectedIndex !== null && entry.selectedIndex !== undefined) {
        const n = Number(entry.selectedIndex);
        if (Number.isInteger(n) && n >= 0) out[String(entry.questionId)] = n;
      }
    }
  } else if (source && typeof source === 'object') {
    for (const [k, v] of Object.entries(source)) {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 0) out[String(k)] = n;
    }
  }
  return out;
}

/**
 * Hides scores, feedback, correct counts, and grading breakdowns for CBT_QUIZ / INTERACTIVE_VIDEO
 * until the faculty has explicitly published results.
 */
export function canStudentViewQuizResults(
  assessment: { submissionType?: string; resultsPublished?: boolean } | null | undefined,
  submissionStatus?: string | null,
): boolean {
  const st = String(assessment?.submissionType || '').toUpperCase();
  if (st === 'CBT_QUIZ' || st === 'INTERACTIVE_VIDEO') {
    return Boolean(assessment?.resultsPublished) && submissionStatus === 'GRADED';
  }
  return submissionStatus === 'GRADED';
}

export function sanitizeStudentSubmission(
  assessment: { submissionType?: string; resultsPublished?: boolean },
  submission: any,
) {
  if (!submission) return null;
  const st = String(assessment?.submissionType || '').toUpperCase();
  const isQuizVideo = st === 'CBT_QUIZ' || st === 'INTERACTIVE_VIDEO';
  if (!isQuizVideo) return submission;

  const canSeeResults = canStudentViewQuizResults(assessment, submission.status);
  const myAnswers = extractStudentAnswerMap(submission.answersJson);
  const watched = Number(
    submission.videoWatchedSeconds ?? submission.answersJson?.videoWatchedSeconds ?? 0,
  );

  if (canSeeResults) {
    return {
      ...submission,
      score: submission.score !== null && submission.score !== undefined ? Number(submission.score) : null,
      answersJson: {
        ...(submission.answersJson && typeof submission.answersJson === 'object' ? submission.answersJson : {}),
        myAnswers,
        videoWatchedSeconds: watched,
      },
    };
  }

  return {
    ...submission,
    text: submission.status === 'IN_PROGRESS' ? null : 'Submitted — awaiting result publication',
    score: null,
    feedback: null,
    gradedAt: null,
    answersJson: {
      myAnswers,
      videoWatchedSeconds: watched,
      timedOut: Boolean(submission.answersJson?.timedOut),
    },
  };
}

/** Grades student's answers against quizConfigJson and scales to assessment maxMarks. */
export function gradeAssessmentQuizAnswers(
  quizConfigJson: any,
  rawAnswers: any,
  maxMarks: number,
) {
  const questions = Array.isArray(quizConfigJson) ? quizConfigJson : [];
  if (questions.length === 0) {
    throw new BadRequestException('This assessment has no configured questions.');
  }

  const answerMap: Record<string, number> = {};
  if (Array.isArray(rawAnswers)) {
    for (const entry of rawAnswers) {
      if (entry && entry.questionId !== undefined) {
        answerMap[String(entry.questionId)] = Number(entry.selectedIndex);
      }
    }
  } else if (rawAnswers && typeof rawAnswers === 'object') {
    for (const [k, v] of Object.entries(rawAnswers)) {
      answerMap[String(k)] = Number(v);
    }
  }

  let totalPossibleWeight = 0;
  let earnedWeight = 0;
  let correctCount = 0;

  const breakdown = questions.map((q: any, idx: number) => {
    const qId = String(q.id || `q-${idx + 1}`);
    const weight = Number(q.marks || 1);
    totalPossibleWeight += weight;

    const selected = answerMap[qId];
    const hasSelected = Number.isInteger(selected) && selected >= 0 && selected < (q.options?.length || 0);
    const correctIndex = Number(q.correctIndex);
    const isCorrect = hasSelected && selected === correctIndex;
    if (isCorrect) {
      earnedWeight += weight;
      correctCount += 1;
    }

    return {
      questionId: qId,
      selectedIndex: hasSelected ? selected : null,
      correctIndex,
      isCorrect,
      marksEarned: isCorrect ? weight : 0,
      maxWeight: weight,
    };
  });

  const scaledScore =
    totalPossibleWeight > 0
      ? Math.round((earnedWeight / totalPossibleWeight) * Number(maxMarks || 0) * 100) / 100
      : 0;

  return {
    score: scaledScore,
    correctCount,
    totalCount: questions.length,
    breakdown,
  };
}
