import type { PrismaClient } from '@prisma/client';

const pilotOrigin = 'https://stu28-2.space.aiec.wflaiedu.com';
export const externalDeviceOriginsKey = 'external-device-origins';
export const classroomDocumentPath = /^\/classroom\/?$/;

export function normalizeExternalDeviceOrigin(value: string): string | null {
  const text = value.trim();
  if (text.length > 300 || !/^https:\/\/[a-z0-9.:[\]-]+\/?$/i.test(text)) return null;
  try { return new URL(text).origin; } catch { return null; }
}

export function trustedExternalCameraOrigins(raw = process.env.CLASSNODE_EXPLORE_CAMERA_ORIGINS): string[] {
  const values = raw === undefined ? [pilotOrigin] : raw.split(',');
  return [...new Set(values.map(value => value.trim()).filter(value => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.origin === value && /^https:\/\/[a-z0-9.:[\]-]+$/i.test(value);
    } catch {
      return false;
    }
  }))];
}

export async function externalDeviceOrigins(prisma: Pick<PrismaClient, 'setting'>): Promise<string[]> {
  const stored = await prisma.setting.findUnique({ where: { key: externalDeviceOriginsKey }, select: { value: true } });
  return trustedExternalCameraOrigins(stored?.value);
}

export async function saveExternalDeviceOrigins(prisma: Pick<PrismaClient, 'setting'>, origins: string[]): Promise<void> {
  const value = origins.join(',');
  const key = externalDeviceOriginsKey;
  await prisma.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
}

export function canUseExternalCamera(url: string, origins: readonly string[]): boolean {
  return origins.includes(new URL(url).origin);
}

export function localCameraOrigin(host: string | undefined, port: number | undefined): string | undefined {
  if (!host || !port || !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?$/i.test(host)) return;
  try {
    const url = new URL(`https://${host}`);
    url.port = String(port);
    return url.origin;
  } catch { return; }
}

function classroomDevicePolicy(origins: Array<string | undefined>): string {
  return `(self${[...new Set(origins.filter(Boolean))].map(origin => ` "${origin}"`).join('')})`;
}

export function devicePermissionsPolicy(
  path: string,
  cameraOrigins: Array<string | undefined> = [],
  microphoneOrigins: Array<string | undefined> = [],
): string {
  if (!classroomDocumentPath.test(path)) return 'camera=(), microphone=(self), geolocation=()';
  return `camera=${classroomDevicePolicy(cameraOrigins)}, microphone=${classroomDevicePolicy(microphoneOrigins)}, geolocation=()`;
}
