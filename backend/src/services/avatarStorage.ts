import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { PutObjectCommand, DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';

type SaveInput = {
  characterId: string;
  mimeType: string;
  buffer: Buffer;
};

type SaveResult = {
  avatarUrl: string;
  storageKey: string;
};

type AvatarStorageProvider = {
  saveAvatar: (input: SaveInput) => Promise<SaveResult>;
  deleteAvatar: (storageKey: string | null, avatarUrl: string | null) => Promise<void>;
};

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

function extensionForMime(mimeType: string): string {
  const ext = EXTENSION_BY_MIME[mimeType];
  if (!ext) throw new Error(`Unsupported avatar mime type: ${mimeType}`);
  return ext;
}

function getUploadRoot(): string {
  return path.resolve(process.cwd(), process.env.UPLOADS_DIR ?? 'uploads');
}

function getDeployTarget(): 'local' | 'aws' {
  return process.env.DEPLOY_TARGET === 'aws' ? 'aws' : 'local';
}

function getPublicS3Url(bucket: string, key: string): string {
  if (process.env.AVATAR_PUBLIC_BASE_URL) {
    return `${process.env.AVATAR_PUBLIC_BASE_URL.replace(/\/+$/, '')}/${key}`;
  }
  const region = process.env.AWS_REGION ?? 'us-east-1';
  return `https://${bucket}.s3.${region}.amazonaws.com/${key}`;
}

const localProvider: AvatarStorageProvider = {
  async saveAvatar({ characterId, mimeType, buffer }: SaveInput): Promise<SaveResult> {
    const ext = extensionForMime(mimeType);
    const hash = crypto.randomBytes(8).toString('hex');
    const fileName = `${characterId}-${hash}.${ext}`;
    const relativePath = path.posix.join('avatars', fileName);
    const uploadRoot = getUploadRoot();
    const absoluteDir = path.join(uploadRoot, 'avatars');
    await fs.mkdir(absoluteDir, { recursive: true });
    await fs.writeFile(path.join(uploadRoot, relativePath), buffer);
    return {
      avatarUrl: `/uploads/${relativePath}`,
      storageKey: relativePath,
    };
  },
  async deleteAvatar(storageKey: string | null, avatarUrl: string | null): Promise<void> {
    const key =
      storageKey ??
      (avatarUrl?.startsWith('/uploads/')
        ? avatarUrl.replace('/uploads/', '')
        : null);
    if (!key) return;
    const uploadRoot = getUploadRoot();
    const absolutePath = path.join(uploadRoot, key);
    await fs.unlink(absolutePath).catch(() => undefined);
  },
};

const s3Client = new S3Client({ region: process.env.AWS_REGION });
const s3Provider: AvatarStorageProvider = {
  async saveAvatar({ characterId, mimeType, buffer }: SaveInput): Promise<SaveResult> {
    const bucket = process.env.AVATAR_S3_BUCKET;
    if (!bucket) {
      throw new Error('AVATAR_S3_BUCKET must be set in aws mode');
    }
    const ext = extensionForMime(mimeType);
    const key = `avatars/${characterId}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
    await s3Client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: buffer,
        ContentType: mimeType,
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );
    return {
      avatarUrl: getPublicS3Url(bucket, key),
      storageKey: key,
    };
  },
  async deleteAvatar(storageKey: string | null): Promise<void> {
    if (!storageKey) return;
    const bucket = process.env.AVATAR_S3_BUCKET;
    if (!bucket) return;
    await s3Client.send(
      new DeleteObjectCommand({
        Bucket: bucket,
        Key: storageKey,
      })
    );
  },
};

function provider(): AvatarStorageProvider {
  return getDeployTarget() === 'aws' ? s3Provider : localProvider;
}

export async function saveCharacterAvatar(input: SaveInput): Promise<SaveResult> {
  return provider().saveAvatar(input);
}

export async function deleteCharacterAvatar(storageKey: string | null, avatarUrl: string | null): Promise<void> {
  return provider().deleteAvatar(storageKey, avatarUrl);
}
