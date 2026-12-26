import type { NewUserInput, ProfileChanges } from 'src/dtos/user.dto';
import type { KondisDatabase, KondisExecutor } from 'src/types';

export class UserRepository {
  constructor(private readonly db: KondisDatabase) {}

  count(executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('user')
      .select(({ fn }) => fn.countAll<number>().as('count'))
      .executeTakeFirstOrThrow();
  }

  findByEmail(email: string, executor: KondisExecutor = this.db) {
    return executor.selectFrom('user').selectAll().where('email', '=', email).executeTakeFirst();
  }
  findById(id: string) {
    return this.db.selectFrom('user').selectAll().where('id', '=', id).executeTakeFirst();
  }

  all() {
    return this.db.selectFrom('user').selectAll().orderBy('created_at', 'asc').execute();
  }

  getAvatar(id: string) {
    return this.db
      .selectFrom('user')
      .select(['id', 'avatar_path', 'avatar_mime_type', 'avatar_size'])
      .where('id', '=', id)
      .executeTakeFirst();
  }

  listAvatars() {
    return this.db
      .selectFrom('user')
      .select(['id', 'avatar_path', 'avatar_size'])
      .where('avatar_path', 'is not', null)
      .execute();
  }

  setAvatar(id: string, avatarPath: string, mimeType: string, size: number) {
    return this.db
      .updateTable('user')
      .set({ avatar_path: avatarPath, avatar_mime_type: mimeType, avatar_size: size })
      .where('id', '=', id)
      .returning(['avatar_path', 'avatar_mime_type', 'avatar_size'])
      .executeTakeFirstOrThrow();
  }

  /**
   * Saves the profile fields given; a field left out keeps its value.
   */
  updateProfile(id: string, changes: ProfileChanges) {
    const set = {
      ...(changes.firstName !== undefined && { first_name: changes.firstName }),
      ...(changes.lastName !== undefined && { last_name: changes.lastName }),
      ...(changes.unitSystem !== undefined && { unit_system: changes.unitSystem }),
    };
    if (Object.keys(set).length === 0) {
      return Promise.resolve(undefined);
    }
    return this.db.updateTable('user').set(set).where('id', '=', id).executeTakeFirst();
  }

  clearAvatar(id: string) {
    return this.db
      .updateTable('user')
      .set({ avatar_path: null, avatar_mime_type: null, avatar_size: null })
      .where('id', '=', id)
      .returning(['avatar_path', 'avatar_mime_type', 'avatar_size'])
      .executeTakeFirstOrThrow();
  }

  create(input: NewUserInput, executor: KondisExecutor = this.db) {
    return executor.insertInto('user').values(input).returningAll().executeTakeFirstOrThrow();
  }

  createInitialAdmin(input: NewUserInput, executor: KondisExecutor = this.db) {
    return executor
      .insertInto('user')
      .values(input)
      .onConflict((conflict) => conflict.doNothing())
      .returningAll()
      .executeTakeFirst();
  }
}
