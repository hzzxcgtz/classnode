import type { PrismaClient } from '@prisma/client';
import { isOpinionCloudPublished } from './opinion-cloud-publish.js';

interface PublishIo {
  to: (room: string) => { emit: (event: string, payload: unknown) => unknown };
}

/**
 * 归类结果写回后，若该题已向学生公布，立即通知这名学生刷新自己的分类。
 * 未公布时保持静默（返回 false），由学生的周期读取作为后备。
 */
export async function notifyPublishedOpinionCloud(
  deps: { prisma: Pick<PrismaClient, 'classroom'>; io?: PublishIo },
  info: { classroomId: string; worksheetId: string; questionId: string; participantId: string },
): Promise<boolean> {
  const classroom = await deps.prisma.classroom.findUnique({
    where: { id: info.classroomId },
    select: { opinionCloudPublished: true },
  });
  if (!isOpinionCloudPublished(classroom?.opinionCloudPublished, info.worksheetId, info.questionId)) return false;
  deps.io?.to(`participant:${info.classroomId}:${info.participantId}`).emit('opinion-cloud-published', {
    worksheetId: info.worksheetId,
    questionId: info.questionId,
    published: true,
  });
  return true;
}
