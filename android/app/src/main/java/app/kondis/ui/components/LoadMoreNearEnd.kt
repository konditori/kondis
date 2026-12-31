package app.kondis.ui.components

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * Asks for the next page of a list when its end comes near. [shown] is how many of its things are on the list, and
 * [nextCursor] is null while there is no page to ask for: the list is whole, is loading, or could not load the page.
 */
@Composable
internal fun LoadMoreNearEnd(
    listState: LazyListState,
    shown: Int,
    nextCursor: String?,
    onLoadMore: () -> Unit,
) {
    LaunchedEffect(listState, shown, nextCursor) {
        if (nextCursor == null) return@LaunchedEffect
        snapshotFlow {
            val info = listState.layoutInfo
            (info.visibleItemsInfo.lastOrNull()?.index ?: -1) to info.totalItemsCount
        }.distinctUntilChanged()
            .collect { (lastVisible, total) ->
                // The list may not have been laid out since the last page came.
                if (total > shown && lastVisible >= total - 6) onLoadMore()
            }
    }
}
