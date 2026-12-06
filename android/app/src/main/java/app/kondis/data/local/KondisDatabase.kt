package app.kondis.data.local

import androidx.room.Database
import androidx.room.RoomDatabase
import app.kondis.strength.PendingStrengthOp
import app.kondis.strength.StrengthCache
import app.kondis.strength.StrengthDao

@Database(
    entities = [
        ActivityEntity::class,
        ActivityDetailEntity::class,
        QueuedWorkoutEntity::class,
        StrengthCache::class,
        PendingStrengthOp::class,
    ],
    version = 4,
    exportSchema = true,
)
abstract class KondisDatabase : RoomDatabase() {
    abstract fun activityDao(): ActivityDao

    abstract fun strengthDao(): StrengthDao
}
