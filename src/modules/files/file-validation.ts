import * as path from 'path';
import { BadRequestException } from '@nestjs/common';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

const ALLOWED_EXTENSIONS: Record<string, { mime: string; kind: 'pdf' | 'png' | 'jpg' | 'zip' | 'ooxml' | 'text' }> = {
  '.pdf': { mime: 'application/pdf', kind: 'pdf' },
  '.png': { mime: 'image/png', kind: 'png' },
  '.jpg': { mime: 'image/jpeg', kind: 'jpg' },
  '.jpeg': { mime: 'image/jpeg', kind: 'jpg' },
  '.zip': { mime: 'application/zip', kind: 'zip' },
  '.docx': {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    kind: 'ooxml',
  },
  '.pptx': {
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    kind: 'ooxml',
  },
  '.xlsx': {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    kind: 'ooxml',
  },
  '.c': { mime: 'text/x-csrc', kind: 'text' },
  '.cpp': { mime: 'text/x-c++src', kind: 'text' },
  '.h': { mime: 'text/x-chdr', kind: 'text' },
  '.py': { mime: 'text/x-python', kind: 'text' },
  '.java': { mime: 'text/x-java-source', kind: 'text' },
  '.txt': { mime: 'text/plain', kind: 'text' },
  '.md': { mime: 'text/markdown', kind: 'text' },
  '.csv': { mime: 'text/csv', kind: 'text' },
  '.ipynb': { mime: 'application/x-ipynb+json', kind: 'text' },
};

const BLOCKED_EXTENSIONS = new Set([
  '.html', '.htm', '.xhtml', '.svg', '.xml', '.js', '.mjs', '.cjs',
  '.exe', '.dll', '.msi', '.bat', '.cmd', '.sh', '.ps1', '.vbs', '.jar', '.php',
]);

function startsWithBytes(buf: Buffer, bytes: number[]): boolean {
  if (buf.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buf[i] !== bytes[i]) return false;
  }
  return true;
}

function hasDisallowedMarkupOrExecutableSignature(buf: Buffer): boolean {
  // Executables: Windows PE (MZ), Linux ELF (\x7FELF), Mach-O, Shebang (#!)
  if (startsWithBytes(buf, [0x4d, 0x5a])) return true;
  if (startsWithBytes(buf, [0x7f, 0x45, 0x4c, 0x46])) return true;
  if (startsWithBytes(buf, [0x23, 0x21])) return true;

  const headText = buf.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  if (
    headText.startsWith('<!doctype html') ||
    headText.startsWith('<html') ||
    headText.startsWith('<svg') ||
    headText.startsWith('<script') ||
    (headText.startsWith('<?xml') && headText.includes('<svg'))
  ) {
    return true;
  }
  return false;
}

/**
 * Validates uploaded file extension AND actual binary magic bytes.
 * Refuses HTML, SVG, scripts, and executables even if renamed.
 */
export function validateUploadedFile(file: { originalname?: string; buffer?: Buffer; size?: number }): {
  ext: string;
  mimeType: string;
  safeOriginalName: string;
} {
  if (!file || !file.buffer || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new BadRequestException('Uploaded file is empty.');
  }
  if (file.buffer.length > MAX_UPLOAD_BYTES) {
    throw new BadRequestException('File exceeds the 20 MB upload limit.');
  }

  const rawName = path.basename(String(file.originalname || 'file')).replace(/[^\w.\- ()]/g, '_');
  const ext = path.extname(rawName).toLowerCase();

  if (BLOCKED_EXTENSIONS.has(ext) || !ALLOWED_EXTENSIONS[ext]) {
    throw new BadRequestException(
      'Unsupported file type. Allowed formats: PDF, DOCX, PPTX, XLSX, JPG, PNG, ZIP, C, CPP, PY, JAVA, TXT, IPYNB.',
    );
  }

  const buf = file.buffer;
  if (hasDisallowedMarkupOrExecutableSignature(buf)) {
    throw new BadRequestException('File content is not permitted (HTML, SVG, and executables are blocked).');
  }

  const spec = ALLOWED_EXTENSIONS[ext];
  if (spec.kind === 'pdf') {
    if (!buf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
      throw new BadRequestException('File content does not match PDF format.');
    }
  } else if (spec.kind === 'png') {
    if (!startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
      throw new BadRequestException('File content does not match PNG format.');
    }
  } else if (spec.kind === 'jpg') {
    if (!startsWithBytes(buf, [0xff, 0xd8, 0xff])) {
      throw new BadRequestException('File content does not match JPEG format.');
    }
  } else if (spec.kind === 'zip' || spec.kind === 'ooxml') {
    const isZip =
      startsWithBytes(buf, [0x50, 0x4b, 0x03, 0x04]) ||
      startsWithBytes(buf, [0x50, 0x4b, 0x05, 0x06]);
    if (!isZip) {
      throw new BadRequestException(`File content does not match ${ext.toUpperCase()} archive format.`);
    }
    if (spec.kind === 'ooxml' && !buf.includes(Buffer.from('[Content_Types].xml'))) {
      throw new BadRequestException(`File content is not a valid ${ext.toUpperCase()} document.`);
    }
  }

  return {
    ext,
    mimeType: spec.mime,
    safeOriginalName: rawName.slice(0, 200) || `file${ext}`,
  };
}
