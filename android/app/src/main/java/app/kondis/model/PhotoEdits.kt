package app.kondis.model

import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicReference

/** What saving the photo editor asks of the server. */
data class PhotoChanges(
    /** The photos the athlete removed. */
    val remove: List<String> = emptyList(),
    /** The photos whose place changed, each with its new sort order. */
    val reorder: List<Pair<String, Int>> = emptyList(),
) {
    val isEmpty: Boolean get() = remove.isEmpty() && reorder.isEmpty()
}

/**
 * The requests that turn the activity's photos into the ones the athlete kept, in the order they left them.
 * When the kept photos are still in their old order, the server's sort orders stand, gaps and all; once the
 * order changes, the kept photos are numbered from zero and only those whose number moved are sent.
 */
fun photoChanges(
    original: List<ActivityImage>,
    kept: List<String>,
): PhotoChanges {
    val keptIds = kept.toSet()
    val remove = original.map { it.id }.filterNot(keptIds::contains)
    val known = original.associateBy { it.id }
    val order = kept.filter(known::containsKey)
    val before = original.map { it.id }.filter(keptIds::contains)
    if (order == before) return PhotoChanges(remove = remove)
    val reorder =
        order.mapIndexedNotNull { sortOrder, id ->
            (id to sortOrder).takeIf { known.getValue(id).sortOrder != sortOrder }
        }
    return PhotoChanges(remove = remove, reorder = reorder)
}

/** How many photos are saved at once: enough to hide the round trips, and it leaves the server room for others. */
private const val AT_ONCE = 4

/**
 * Saves the changes, a few photos at a time: first every removal, then every move. Each request is about one photo
 * and names its final place, so the order they arrive in does not matter. After a failure no more are sent, and it
 * is thrown once the ones already on their way have ended, so that what the server has then stays as it is.
 */
suspend fun PhotoChanges.send(
    remove: suspend (id: String) -> Unit,
    reorder: suspend (id: String, sortOrder: Int) -> Unit,
) {
    this.remove.sendEach(remove)
    this.reorder.sendEach { (id, sortOrder) -> reorder(id, sortOrder) }
}

private suspend fun <T : Any> List<T>.sendEach(send: suspend (T) -> Unit) {
    val waiting = ConcurrentLinkedQueue(this)
    val failure = AtomicReference<Exception>()
    coroutineScope {
        repeat(minOf(AT_ONCE, size)) {
            launch {
                while (failure.get() == null) {
                    val item = waiting.poll() ?: break
                    try {
                        send(item)
                    } catch (error: Exception) {
                        // Leaving the screen stops the others too; a failed request must not.
                        currentCoroutineContext().ensureActive()
                        failure.compareAndSet(null, error)
                    }
                }
            }
        }
    }
    failure.get()?.let { throw it }
}

/** The list with the item at [from] moved to [to], the target clamped to the list. */
fun <T> List<T>.moved(
    from: Int,
    to: Int,
): List<T> {
    if (from !in indices) return this
    val next = toMutableList()
    val item = next.removeAt(from)
    next.add(to.coerceIn(0, next.size), item)
    return next
}
