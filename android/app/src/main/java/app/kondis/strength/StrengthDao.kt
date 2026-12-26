package app.kondis.strength

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Query
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

@Entity(tableName = "strength_cache", primaryKeys = ["accountKey"])
data class StrengthCache(
    val accountKey: String,
    val document: String?,
    val catalog: String,
)

@Entity(tableName = "pending_strength_op", primaryKeys = ["accountKey", "workoutId", "opId"])
data class PendingStrengthOp(
    val accountKey: String,
    val workoutId: String,
    val opId: String,
    val sequence: Long,
    val payload: String,
)

@Dao
interface StrengthDao {
    @Query("SELECT * FROM strength_cache WHERE accountKey = :accountKey")
    fun observe(accountKey: String): Flow<StrengthCache?>

    @Query("SELECT * FROM strength_cache WHERE accountKey = :accountKey")
    suspend fun get(accountKey: String): StrengthCache?

    @Upsert
    suspend fun save(cache: StrengthCache)

    @Upsert
    suspend fun enqueue(ops: List<PendingStrengthOp>)

    @Query(
        "SELECT * FROM pending_strength_op WHERE accountKey = :accountKey AND workoutId = :workoutId ORDER BY sequence, opId",
    )
    suspend fun pending(
        accountKey: String,
        workoutId: String,
    ): List<PendingStrengthOp>

    @Query("SELECT EXISTS(SELECT 1 FROM pending_strength_op WHERE accountKey = :accountKey)")
    suspend fun hasPending(accountKey: String): Boolean

    @Query(
        "DELETE FROM pending_strength_op WHERE accountKey = :accountKey AND workoutId = :workoutId AND opId IN (:opIds)",
    )
    suspend fun acknowledge(
        accountKey: String,
        workoutId: String,
        opIds: List<String>,
    )

    @Query("DELETE FROM pending_strength_op WHERE accountKey = :accountKey AND workoutId = :workoutId")
    suspend fun clear(
        accountKey: String,
        workoutId: String,
    )
}
