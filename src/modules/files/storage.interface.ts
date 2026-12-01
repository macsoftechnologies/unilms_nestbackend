import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

export interface StorageProvider {
  save(tenantId: string, ext: string, buffer: Buffer): Promise<{ storageKey: string }>;
  createReadStream(storageKey: string): fs.ReadStream;
  exists(storageKey: string): boolean;
  delete(storageKey: string): Promise<void>;
}

/**
 * Stores uploaded files outside any static-served directory, using random UUID filenames
 * inside a per-tenant subdirectory. Never trusts or writes the user's filename to disk.
 */
export class LocalDiskStorageProvider implements StorageProvider {
  private readonly baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = path.resolve(baseDir || path.join(process.cwd(), 'uploads'));
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  private resolveSafePath(storageKey: string): string {
    const resolved = path.resolve(this.baseDir, storageKey);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw new Error('Invalid storage path.');
    }
    return resolved;
  }

  async save(tenantId: string, ext: string, buffer: Buffer): Promise<{ storageKey: string }> {
    const safeTenant = String(tenantId).replace(/[^a-zA-Z0-9_-]/g, '');
    const cleanExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
    const storageKey = path.join(safeTenant, `${crypto.randomUUID()}${cleanExt}`);
    const fullPath = this.resolveSafePath(storageKey);
    await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.promises.writeFile(fullPath, buffer);
    return { storageKey };
  }

  exists(storageKey: string): boolean {
    try {
      const fullPath = this.resolveSafePath(storageKey);
      return fs.existsSync(fullPath);
    } catch {
      return false;
    }
  }

  createReadStream(storageKey: string): fs.ReadStream {
    const fullPath = this.resolveSafePath(storageKey);
    return fs.createReadStream(fullPath);
  }

  async delete(storageKey: string): Promise<void> {
    try {
      const fullPath = this.resolveSafePath(storageKey);
      if (fs.existsSync(fullPath)) {
        await fs.promises.unlink(fullPath);
      }
    } catch {}
  }
}
