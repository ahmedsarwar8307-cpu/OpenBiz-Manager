#!/usr/bin/env node
/* global Buffer, console, process */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';

/**
 * OpenBiz Manager — Private Supabase Storage Backup / Verify / Restore CLI
 *
 * Keeps all three buckets private (never changes bucket visibility).
 * Reads SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY strictly
 * from CLI process environment variables (NEVER used by browser app or server.ts).
 *
 * Usage:
 *   export SUPABASE_URL="https://<project-ref>.supabase.co"
 *   export SUPABASE_SERVICE_ROLE_KEY="<service-role-key>"
 *
 *   node scripts/backup_storage.mjs --mode=backup  --dir=./backups/storage [--business-id=<uuid>]
 *   node scripts/backup_storage.mjs --mode=verify  --dir=./backups/storage [--bundle=./openbiz-backup.json]
 *   node scripts/backup_storage.mjs --mode=restore --dir=./backups/storage [--bundle=./openbiz-backup.json]
 */

const PRIVATE_BUCKETS = ['business-assets', 'document-pdfs', 'expense-receipts'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseArgs(argv) {
  const args = {};
  for (const raw of argv) {
    if (!raw.startsWith('--')) continue;
    const eq = raw.indexOf('=');
    if (eq === -1) args[raw.slice(2)] = 'true';
    else args[raw.slice(2, eq)] = raw.slice(eq + 1);
  }
  return args;
}

function resolveConfinedPath(baseDir, ...segments) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Unsafe storage path rejected (escapes output directory): ${segments.join('/')}`);
  }
  return resolvedTarget;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function listBucketObjectsRecursive(sb, bucket, prefix = '') {
  const results = [];
  let offset = 0;
  const limit = 1000;
  while (true) {
    const { data, error } = await sb.storage.from(bucket).list(prefix, {
      limit,
      offset,
      sortBy: { column: 'name', order: 'asc' },
    });
    if (error) {
      throw new Error(`Failed listing bucket "${bucket}" prefix "${prefix}": ${error.message}`);
    }
    if (!Array.isArray(data) || data.length === 0) break;

    for (const item of data) {
      const fullPath = prefix ? `${prefix}/${item.name}` : item.name;
      // Supabase list() returns folders with id === null
      if (item.id === null) {
        const nested = await listBucketObjectsRecursive(sb, bucket, fullPath);
        results.push(...nested);
      } else {
        results.push({
          bucket,
          storagePath: fullPath,
          size: Number(item.metadata?.size ?? 0),
          mimeType: String(item.metadata?.mimetype ?? 'application/octet-stream'),
        });
      }
    }
    if (data.length < limit) break;
    offset += data.length;
  }
  return results;
}

function loadBundleManifest(bundlePath) {
  const raw = fs.readFileSync(path.resolve(bundlePath), 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.storageManifest)) {
    throw new Error(`Backup bundle "${bundlePath}" is missing a valid storageManifest array.`);
  }
  return parsed.storageManifest;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const mode = args.mode || 'verify';
  const dir = path.resolve(args.dir || './backups/storage');
  const bundlePath = args.bundle || null;
  const businessId = args['business-id'] || null;

  if (!['backup', 'verify', 'restore'].includes(mode)) {
    throw new Error(`Unsupported --mode="${mode}". Expected backup, verify, or restore.`);
  }
  if (businessId && !UUID_RE.test(businessId)) {
    throw new Error(`Invalid --business-id UUID: "${businessId}".`);
  }

  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  const manifestFile = resolveConfinedPath(dir, 'storage_manifest.json');

  if (mode === 'verify' && (!supabaseUrl || !serviceKey)) {
    // Offline local-archive verification only
    if (!fs.existsSync(manifestFile)) {
      throw new Error(`Missing local storage manifest: ${manifestFile}`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const presentKeys = new Set();
    let verifiedCount = 0;

    for (const entry of manifest.objects || []) {
      const target = resolveConfinedPath(dir, entry.bucket, entry.storagePath);
      if (!fs.existsSync(target)) {
        throw new Error(`Missing backed-up storage object: ${entry.bucket}/${entry.storagePath}`);
      }
      const actualHash = sha256Buffer(fs.readFileSync(target));
      if (actualHash !== entry.sha256Hex) {
        throw new Error(
          `SHA-256 mismatch for ${entry.bucket}/${entry.storagePath}: expected ${entry.sha256Hex}, actual ${actualHash}`,
        );
      }
      presentKeys.add(`${entry.bucket}:${entry.storagePath}`);
      verifiedCount += 1;
    }

    if (bundlePath) {
      const dbManifest = loadBundleManifest(bundlePath);
      const missing = dbManifest.filter((e) => !presentKeys.has(`${e.bucket}:${e.storagePath}`));
      if (missing.length > 0) {
        throw new Error(
          `Bundle references ${missing.length} storage object(s) missing from backup archive: ${missing
            .slice(0, 5)
            .map((m) => `${m.bucket}/${m.storagePath}`)
            .join(', ')}`,
        );
      }
    }

    console.log(`Offline storage backup verified cleanly (${verifiedCount} objects with matching SHA-256).`);
    return;
  }

  if (!supabaseUrl || !serviceKey) {
    throw new Error(
      'SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY must be set in your CLI environment.',
    );
  }

  const sb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (mode === 'backup') {
    fs.mkdirSync(dir, { recursive: true });
    const objects = [];
    for (const bucket of PRIVATE_BUCKETS) {
      const prefix = businessId || '';
      const listed = await listBucketObjectsRecursive(sb, bucket, prefix);
      for (const item of listed) {
        const { data, error } = await sb.storage.from(bucket).download(item.storagePath);
        if (error || !data) {
          throw new Error(`Failed downloading ${bucket}/${item.storagePath}: ${error?.message || 'empty body'}`);
        }
        const buf = Buffer.from(await data.arrayBuffer());
        const outPath = resolveConfinedPath(dir, bucket, item.storagePath);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, buf);
        objects.push({
          bucket,
          storagePath: item.storagePath,
          mimeType: item.mimeType,
          fileSizeBytes: buf.length,
          sha256Hex: sha256Buffer(buf),
        });
      }
    }

    const payload = {
      formatVersion: 'openbiz-storage-backup-v1',
      exportedAt: new Date().toISOString(),
      buckets: PRIVATE_BUCKETS,
      businessId: businessId || null,
      totalObjects: objects.length,
      objects,
    };
    fs.writeFileSync(manifestFile, JSON.stringify(payload, null, 2));
    console.log(`Storage backup completed: ${objects.length} private object(s) -> ${dir}`);
    return;
  }

  if (mode === 'restore') {
    if (!fs.existsSync(manifestFile)) {
      throw new Error(`Missing local storage manifest: ${manifestFile}`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    let uploaded = 0;

    for (const entry of manifest.objects || []) {
      if (!PRIVATE_BUCKETS.includes(entry.bucket)) {
        throw new Error(`Unsupported bucket in manifest: ${entry.bucket}`);
      }
      const localFile = resolveConfinedPath(dir, entry.bucket, entry.storagePath);
      if (!fs.existsSync(localFile)) {
        throw new Error(`Missing local file required for restore: ${localFile}`);
      }
      const buf = fs.readFileSync(localFile);
      const actualHash = sha256Buffer(buf);
      if (entry.sha256Hex && actualHash !== entry.sha256Hex) {
        throw new Error(
          `SHA-256 mismatch before upload for ${entry.bucket}/${entry.storagePath}. Aborting restore.`,
        );
      }
      const { error } = await sb.storage.from(entry.bucket).upload(entry.storagePath, buf, {
        contentType: entry.mimeType || 'application/octet-stream',
        upsert: true,
      });
      if (error) {
        throw new Error(`Failed uploading ${entry.bucket}/${entry.storagePath}: ${error.message}`);
      }
      uploaded += 1;
    }

    if (bundlePath) {
      const dbManifest = loadBundleManifest(bundlePath);
      const missingRemote = [];
      for (const entry of dbManifest) {
        const { data, error } = await sb.storage.from(entry.bucket).download(entry.storagePath);
        if (error || !data) {
          missingRemote.push(`${entry.bucket}/${entry.storagePath}`);
        }
      }
      if (missingRemote.length > 0) {
        throw new Error(
          `Post-restore check FAILED: ${missingRemote.length} DB-referenced object(s) missing in target Storage: ${missingRemote
            .slice(0, 5)
            .join(', ')}`,
        );
      }
    }

    console.log(`Storage restore completed and verified: ${uploaded} private object(s) restored.`);
    return;
  }

  // mode === 'verify' with remote credentials checks both local archive AND target Supabase Storage
  const requiredObjects = bundlePath
    ? loadBundleManifest(bundlePath)
    : fs.existsSync(manifestFile)
      ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')).objects || []
      : [];

  if (requiredObjects.length === 0) {
    console.log('No storage objects listed to verify.');
    return;
  }

  const missingRemote = [];
  for (const entry of requiredObjects) {
    const { data, error } = await sb.storage.from(entry.bucket).download(entry.storagePath);
    if (error || !data) {
      missingRemote.push(`${entry.bucket}/${entry.storagePath}`);
      continue;
    }
    if (entry.sha256Hex) {
      const buf = Buffer.from(await data.arrayBuffer());
      const actualHash = sha256Buffer(buf);
      if (actualHash !== entry.sha256Hex) {
        throw new Error(`Remote SHA-256 mismatch for ${entry.bucket}/${entry.storagePath}`);
      }
    }
  }
  if (missingRemote.length > 0) {
    throw new Error(
      `Remote storage verification FAILED: ${missingRemote.length} object(s) missing: ${missingRemote
        .slice(0, 5)
        .join(', ')}`,
    );
  }
  console.log(`Remote private Storage verified cleanly (${requiredObjects.length} object(s) present).`);
}

main().catch((err) => {
  console.error('Storage backup/recovery error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
