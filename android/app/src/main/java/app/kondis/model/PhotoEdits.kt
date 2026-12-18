package app.kondis.model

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
