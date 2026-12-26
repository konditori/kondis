import { sql } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';

import { IMAGE_MEDIUM_PROCESSING_VERSION } from 'src/constants';
import {
  ActivityImage,
  ActivityImageFile,
  ActivityImageUpdate,
  NewActivityImage,
  NewActivityImageFile,
} from 'src/db/schema';
import { activityVisibleTo } from 'src/repositories/social.repository';
import type { KondisDatabase, KondisExecutor } from 'src/types';
import { MEDIUM_MIME_TYPE, mediumPathBeside, type ServedMediaVariant } from 'src/utils/activity-media';

export class MediaRepository {
  constructor(private readonly db: KondisDatabase) {}

  create(input: NewActivityImage, executor: KondisExecutor = this.db): Promise<ActivityImage> {
    return executor.insertInto('activity_image').values(input).returningAll().executeTakeFirstOrThrow();
  }

  getById(id: string, userId?: string): Promise<ActivityImage | undefined> {
    return this.db
      .selectFrom('activity_image')
      .innerJoin('activity', 'activity.id', 'activity_image.activity_id')
      .selectAll('activity_image')
      .where('activity_image.id', '=', id)
      .$if(!!userId, (query) => query.where('activity.user_id', '=', userId!))
      .executeTakeFirst();
  }

  // Whether the photo or video is still there, asked of its own row and nothing else.
  async exists(id: string): Promise<boolean> {
    const row = await this.db.selectFrom('activity_image').select('id').where('id', '=', id).executeTakeFirst();
    return row !== undefined;
  }

  getByActivityChecksum(activityId: string, checksum: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('activity_image')
      .selectAll()
      .where('activity_id', '=', activityId)
      .where('checksum', '=', checksum)
      .executeTakeFirst();
  }

  listForActivity(activityId: string, userId?: string) {
    return this.db
      .selectFrom('activity_image')
      .innerJoin('activity', 'activity.id', 'activity_image.activity_id')
      .selectAll('activity_image')
      .$if(!!userId, (query) => query.where('activity.user_id', '=', userId!))
      .where('activity_image.activity_id', '=', activityId)
      .orderBy('activity_image.sort_order')
      .orderBy('activity_image.created_at')
      .execute();
  }

  /**
  The ready photos and videos of these activities, each with its stored files.
  */
  listReadyWithFiles(activityIds: readonly string[]) {
    return this.db
      .selectFrom('activity_image')
      .selectAll('activity_image')
      .select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom('activity_image_file')
            .select(['activity_image_file.variant', 'activity_image_file.storage_path'])
            .whereRef('activity_image_file.image_id', '=', 'activity_image.id'),
        ).as('files'),
      )
      .where('activity_image.activity_id', '=', sql<string>`ANY(${sql.val(activityIds)}::uuid[])`)
      .where('activity_image.status', '=', 'ready')
      .orderBy('activity_image.sort_order')
      .orderBy('activity_image.created_at')
      .execute();
  }

  async nextSortOrder(activityId: string, executor: KondisExecutor = this.db): Promise<number> {
    const row = await executor
      .selectFrom('activity_image')
      .select(({ fn }) => fn.max('sort_order').as('sort_order'))
      .where('activity_id', '=', activityId)
      .executeTakeFirstOrThrow();
    return (row.sort_order === null ? -1 : Number(row.sort_order)) + 1;
  }

  async getFiles(imageId: string, executor: KondisExecutor = this.db): Promise<ActivityImageFile[]> {
    return executor.selectFrom('activity_image_file').selectAll().where('image_id', '=', imageId).execute();
  }

  // One stored variant of an image, when the viewer may see the activity it belongs to.
  async getViewableFile(
    imageId: string,
    variant: ServedMediaVariant,
    viewerId: string,
  ): Promise<Pick<ActivityImageFile, 'storage_path' | 'mime_type'> | undefined> {
    const medium = variant === 'medium';
    const file = await this.db
      .selectFrom('activity_image_file')
      .innerJoin('activity_image', 'activity_image.id', 'activity_image_file.image_id')
      .innerJoin('activity', 'activity.id', 'activity_image.activity_id')
      .select(['activity_image_file.storage_path', 'activity_image_file.mime_type'])
      .where('activity_image_file.image_id', '=', imageId)
      .where('activity_image_file.variant', '=', medium ? 'preview' : variant)
      .$if(medium, (query) => query.where('activity_image.processing_version', '>=', IMAGE_MEDIUM_PROCESSING_VERSION))
      .where(activityVisibleTo(viewerId))
      .executeTakeFirst();
    return file && medium ? { storage_path: mediumPathBeside(file.storage_path), mime_type: MEDIUM_MIME_TYPE } : file;
  }

  upsertFile(input: NewActivityImageFile, executor: KondisExecutor = this.db): Promise<void> {
    return this.upsertFiles([input], executor);
  }

  // Stores the files of images in one statement. A file an image already has in a variant is replaced.
  async upsertFiles(inputs: NewActivityImageFile[], executor: KondisExecutor = this.db): Promise<void> {
    if (inputs.length === 0) {
      return;
    }
    await executor
      .insertInto('activity_image_file')
      .values(inputs)
      .onConflict((oc) =>
        oc.columns(['image_id', 'variant']).doUpdateSet((eb) => ({
          storage_path: eb.ref('excluded.storage_path'),
          mime_type: eb.ref('excluded.mime_type'),
          byte_size: eb.ref('excluded.byte_size'),
          width: eb.ref('excluded.width'),
          height: eb.ref('excluded.height'),
        })),
      )
      .execute();
  }

  update(
    id: string,
    input: ActivityImageUpdate,
    executor: KondisExecutor = this.db,
  ): Promise<ActivityImage | undefined> {
    return executor.updateTable('activity_image').set(input).where('id', '=', id).returningAll().executeTakeFirst();
  }

  // For a job that did not finish the photo: another job may have, and its photo stays ready.
  async updateUnlessReady(id: string, input: ActivityImageUpdate, executor: KondisExecutor = this.db): Promise<void> {
    await executor
      .updateTable('activity_image')
      .set(input)
      .where('id', '=', id)
      .where('status', '!=', 'ready')
      .execute();
  }

  delete(id: string, executor: KondisExecutor = this.db): Promise<void> {
    return executor
      .deleteFrom('activity_image')
      .where('id', '=', id)
      .execute()
      .then(() => {});
  }

  /**
  Records `length` more bytes of a video upload that has `offset` bytes. Nothing changes when another request got
  there first, and the result is then undefined.
  */
  advanceUpload(
    id: string,
    offset: number,
    length: number,
    executor: KondisExecutor = this.db,
  ): Promise<ActivityImage | undefined> {
    return executor
      .updateTable('activity_image')
      .set({ upload_received: offset + length })
      .where('id', '=', id)
      .where('status', '=', 'uploading')
      .where('upload_received', '=', offset)
      .returningAll()
      .executeTakeFirst();
  }

  // Video uploads nobody has sent a chunk to since `cutoff`.
  listAbandonedUploads(cutoff: Date, limit = 500): Promise<ActivityImage[]> {
    return this.db
      .selectFrom('activity_image')
      .selectAll()
      .where('status', '=', 'uploading')
      .where('updated_at', '<', cutoff)
      .orderBy('updated_at')
      .limit(limit)
      .execute();
  }

  /**
  A page of the photos without a thumbnail that no upload is working on.
  */
  async getIdsWithoutThumbnail({ after, limit }: { after?: string; limit: number }): Promise<string[]> {
    const rows = await this.db
      .selectFrom('activity_image')
      .select('id')
      .where('kind', '=', 'image')
      .where('status', 'in', ['ready', 'failed'] as const)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('activity_image_file')
              .select('image_id')
              .whereRef('image_id', '=', 'activity_image.id')
              .where('variant', '=', 'thumbnail'),
          ),
        ),
      )
      .$if(after !== undefined, (query) => query.where('id', '>', after!))
      .orderBy('id')
      .limit(limit)
      .execute();
    return rows.map(({ id }) => id);
  }

  /**
  A page of the ready photos that have a preview and no medium size.
  */
  async getIdsWithoutMedium({ after, limit }: { after?: string; limit: number }): Promise<string[]> {
    const rows = await this.db
      .selectFrom('activity_image')
      .innerJoin('activity_image_file', 'activity_image_file.image_id', 'activity_image.id')
      .select('activity_image.id')
      .where('activity_image.kind', '=', 'image')
      .where('activity_image.status', '=', 'ready')
      .where('activity_image.processing_version', '<', IMAGE_MEDIUM_PROCESSING_VERSION)
      .where('activity_image_file.variant', '=', 'preview')
      .$if(after !== undefined, (query) => query.where('activity_image.id', '>', after!))
      .orderBy('activity_image.id')
      .limit(limit)
      .execute();
    return rows.map(({ id }) => id);
  }
}
