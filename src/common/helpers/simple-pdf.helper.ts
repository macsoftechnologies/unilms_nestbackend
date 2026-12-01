/**
 * Minimal valid PDF 1.4 generator for official student certificates.
 * Uses standard Type1 fonts (Helvetica, Helvetica-Bold) with exact xref offsets.
 */

function escapePdfText(input: string): string {
  return String(input || '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function wrapLine(text: string, maxChars = 78): string[] {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if (current.length + 1 + w.length <= maxChars) {
      current += ` ${w}`;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export interface CertificatePdfInput {
  institutionName: string;
  certificateNumber: string;
  certificateType: string;
  studentName: string;
  rollNumber: string;
  programName: string;
  batchName?: string | null;
  sectionName?: string | null;
  purpose?: string | null;
  issuedDate: string;
  issuedByName?: string | null;
}

export function generateCertificatePdfBuffer(input: CertificatePdfInput): Buffer {
  const cmds: string[] = [];

  // Border frame
  cmds.push('0.15 0.25 0.45 RG 2 w 36 36 523 770 re S');
  cmds.push('0.70 0.75 0.85 RG 0.7 w 44 44 507 754 re S');

  const addText = (x: number, y: number, font: 'F1' | 'F2', size: number, text: string) => {
    cmds.push(`BT /${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${escapePdfText(text)}) Tj ET`);
  };

  cmds.push('0.10 0.16 0.30 rg');
  addText(64, 745, 'F2', 18, input.institutionName || 'University Campus');
  cmds.push('0.35 0.40 0.50 rg');
  addText(64, 722, 'F1', 10, 'OFFICE OF THE REGISTRAR & STUDENT ADMINISTRATION');

  cmds.push('0.10 0.16 0.30 rg');
  addText(64, 675, 'F2', 16, `${input.certificateType.toUpperCase()} CERTIFICATE`);
  addText(64, 650, 'F1', 10, `Certificate No: ${input.certificateNumber}`);
  addText(390, 650, 'F1', 10, `Issued Date: ${input.issuedDate}`);

  cmds.push('0.15 0.15 0.18 rg');
  const bodyParagraph = [
    `This is to certify that ${input.studentName} (Roll No: ${input.rollNumber})`,
    `is a bonafide student enrolled in ${input.programName}`,
    input.batchName ? `(${input.batchName}${input.sectionName ? `, Section ${input.sectionName}` : ''}).` : '.',
  ].join(' ');

  let y = 595;
  for (const line of wrapLine(bodyParagraph, 76)) {
    addText(64, y, 'F1', 12, line);
    y -= 20;
  }

  if (input.purpose) {
    y -= 10;
    for (const line of wrapLine(`Purpose: ${input.purpose}`, 76)) {
      addText(64, y, 'F1', 11, line);
      y -= 18;
    }
  }

  y -= 14;
  for (const line of wrapLine(
    'This certificate is issued upon request from the student for official purposes and bears a unique institutional reference number.',
    76,
  )) {
    addText(64, y, 'F1', 11, line);
    y -= 18;
  }

  // Signature footer
  cmds.push('0.15 0.25 0.45 rg');
  addText(64, 150, 'F2', 11, 'Authorized Signatory');
  cmds.push('0.35 0.40 0.50 rg');
  addText(64, 134, 'F1', 10, input.issuedByName || 'Registrar / Administration');
  addText(64, 118, 'F1', 9, `Verification Ref: ${input.certificateNumber}`);

  const streamContent = cmds.join('\n') + '\n';
  const streamLen = Buffer.byteLength(streamContent, 'utf8');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamContent}endstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

export interface ResumePdfInput {
  studentName: string;
  rollNumber: string;
  email?: string | null;
  programName: string;
  batchName?: string | null;
  cgpa: number;
  skills: string[];
  projects: Array<{ title?: string; summary?: string; tech?: string }>;
  experience: Array<{ role?: string; company?: string; duration?: string }>;
  certifications: Array<{ name?: string; issuer?: string }>;
}

export function generateResumePdfBuffer(input: ResumePdfInput): Buffer {
  const cmds: string[] = [];
  const addText = (x: number, y: number, font: 'F1' | 'F2', size: number, text: string) => {
    cmds.push(`BT /${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${escapePdfText(text)}) Tj ET`);
  };

  let y = 780;
  cmds.push('0.10 0.16 0.30 rg');
  addText(52, y, 'F2', 20, input.studentName || 'Student Resume');
  y -= 18;
  cmds.push('0.35 0.40 0.50 rg');
  addText(52, y, 'F1', 10, `Roll No: ${input.rollNumber}${input.email ? `  |  ${input.email}` : ''}`);
  y -= 16;
  addText(52, y, 'F1', 10, `${input.programName}${input.batchName ? ` (${input.batchName})` : ''}  |  CGPA: ${input.cgpa.toFixed(2)}`);
  y -= 14;
  cmds.push('0.75 0.80 0.88 RG 1 w 52 ' + y + ' m 543 ' + y + ' l S');
  y -= 22;

  const section = (title: string, items: string[]) => {
    if (items.length === 0 || y < 80) return;
    cmds.push('0.15 0.25 0.45 rg');
    addText(52, y, 'F2', 12, title);
    y -= 16;
    cmds.push('0.15 0.15 0.18 rg');
    for (const item of items) {
      for (const line of wrapLine(item, 84)) {
        if (y < 60) break;
        addText(60, y, 'F1', 10, line);
        y -= 14;
      }
    }
    y -= 8;
  };

  if (input.skills.length > 0) {
    section('SKILLS', [input.skills.join(', ')]);
  }
  section(
    'PROJECTS',
    input.projects.map((p) => `- ${p.title || 'Project'}${p.tech ? ` (${p.tech})` : ''}${p.summary ? `: ${p.summary}` : ''}`),
  );
  section(
    'EXPERIENCE & INTERNSHIPS',
    input.experience.map((e) => `- ${e.role || 'Intern'} at ${e.company || 'Organization'}${e.duration ? ` (${e.duration})` : ''}`),
  );
  section(
    'CERTIFICATIONS',
    input.certifications.map((c) => `- ${c.name || 'Certification'}${c.issuer ? ` - ${c.issuer}` : ''}`),
  );

  const streamContent = cmds.join('\n') + '\n';
  const streamLen = Buffer.byteLength(streamContent, 'utf8');
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamContent}endstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}
