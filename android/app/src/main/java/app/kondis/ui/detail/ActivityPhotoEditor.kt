package app.kondis.ui.detail

import android.graphics.Bitmap
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.DragHandle
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.zIndex
import app.kondis.model.ActivityImage
import app.kondis.model.moved
import app.kondis.ui.components.LoadImage
import app.kondis.ui.components.VideoPillOverlay
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import kotlin.math.roundToInt

private val PHOTO_ROW_HEIGHT = 176.dp
private val PHOTO_ROW_GAP = 12.dp
private val AUTO_SCROLL_EDGE = 72.dp
private const val AUTO_SCROLL_PX_PER_FRAME = 18f

/**
 * The photos section of the activity editor: the photos the athlete is keeping, in order, the cover first, and
 * the way into the list that removes and reorders them. Nothing reaches the server until the editor is saved.
 */
@Composable
internal fun EditorPhotos(
    photos: List<ActivityImage>,
    enabled: Boolean,
    onLoadImage: LoadImage,
    onEdit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier.fillMaxWidth().testTag("activity-editor-photos")) {
        Text(tr("photos"), style = MaterialTheme.typography.titleSmall)
        if (photos.isEmpty()) {
            Text(
                tr("photo_editor_all_removed"),
                modifier = Modifier.padding(top = 6.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = Kondis.colors.textMuted,
            )
            return@Column
        }
        LazyRow(
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            itemsIndexed(photos, key = { _, photo -> photo.id }) { index, photo ->
                val description = tr(if (photo.isVideo) "video_of" else "photo_of", index + 1, photos.size)
                Box(
                    Modifier
                        .size(76.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(Kondis.colors.surfaceMuted)
                        .semantics { contentDescription = description },
                ) {
                    PhotoBitmap(photo, onLoadImage, thumbnail = true)
                    if (index == 0) CoverTag(Modifier.align(Alignment.TopStart).padding(4.dp))
                    VideoPillOverlay(photo, Modifier.align(Alignment.BottomStart), compact = true)
                }
            }
        }
        TextButton(
            onClick = onEdit,
            enabled = enabled,
            contentPadding = PaddingValues(horizontal = 0.dp, vertical = 8.dp),
            modifier = Modifier.testTag("activity-edit-photos"),
        ) { Text(tr("edit_photos")) }
    }
}

/**
 * The activity's photos one under another, full width: the handle on the right drags a photo to a new place and
 * the cross on a photo removes it. The first photo is the cover. Done hands the new list back; closing drops it.
 */
@Composable
internal fun PhotoOrderEditor(
    photos: List<ActivityImage>,
    onLoadImage: LoadImage,
    onDone: (List<ActivityImage>) -> Unit,
    onDismiss: () -> Unit,
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        PhotoOrderList(photos, onLoadImage, onDone, onDismiss)
    }
}

/** The photo editor's screen, outside its dialog so it can be drawn on its own. */
@Composable
internal fun PhotoOrderList(
    photos: List<ActivityImage>,
    onLoadImage: LoadImage,
    onDone: (List<ActivityImage>) -> Unit,
    onDismiss: () -> Unit,
) {
    var items by remember { mutableStateOf(photos) }
    // The photo being dragged, where it started, and how far the finger has taken it.
    var draggingId by remember { mutableStateOf<String?>(null) }
    var dragFrom by remember { mutableStateOf(0) }
    var dragOffset by remember { mutableFloatStateOf(0f) }
    var viewport by remember { mutableStateOf(Rect.Zero) }
    // Where the held photo sits in the list before the finger moves it.
    var draggedBase by remember { mutableStateOf(Rect.Zero) }
    val scroll = rememberScrollState()
    val density = LocalDensity.current
    val slot = with(density) { (PHOTO_ROW_HEIGHT + PHOTO_ROW_GAP).toPx() }
    val edge = with(density) { AUTO_SCROLL_EDGE.toPx() }

    // Where the held photo would land if it were let go now.
    fun dragTarget(): Int =
        if (draggingId == null) {
            dragFrom
        } else {
            (dragFrom + (dragOffset / slot).roundToInt()).coerceIn(0, items.lastIndex)
        }

    fun finishDrag() {
        if (draggingId != null) items = items.moved(dragFrom, dragTarget())
        draggingId = null
        dragOffset = 0f
    }

    // Near the top or bottom of the list a held photo scrolls the list, and moves with it.
    LaunchedEffect(draggingId) {
        if (draggingId == null) return@LaunchedEffect
        while (true) {
            withFrameNanos { }
            val top = draggedBase.top + dragOffset
            val bottom = draggedBase.bottom + dragOffset
            val delta =
                when {
                    top < viewport.top + edge && scroll.canScrollBackward -> -AUTO_SCROLL_PX_PER_FRAME
                    bottom > viewport.bottom - edge && scroll.canScrollForward -> AUTO_SCROLL_PX_PER_FRAME
                    else -> 0f
                }
            if (delta != 0f) {
                val moved = scroll.scrollBy(delta)
                dragOffset += moved
            }
        }
    }

    Surface(Modifier.fillMaxSize(), color = Kondis.colors.page) {
        Column(Modifier.fillMaxSize().systemBarsPadding().testTag("photo-order-editor")) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onDismiss) {
                    Icon(Icons.Rounded.Close, contentDescription = tr("common_cancel"))
                }
                Text(
                    tr("edit_photos"),
                    modifier = Modifier.weight(1f).padding(start = 4.dp),
                    style = MaterialTheme.typography.titleLarge,
                )
                TextButton(
                    onClick = {
                        finishDrag()
                        onDone(items)
                    },
                    modifier = Modifier.testTag("photo-order-done"),
                ) { Text(tr("done")) }
            }
            Text(
                if (items.isEmpty()) tr("photo_editor_all_removed") else tr("photo_editor_cover_hint"),
                modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 12.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = Kondis.colors.textMuted,
            )
            Column(
                Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .onGloballyPositioned { viewport = it.boundsInRoot() }
                    .verticalScroll(scroll)
                    .padding(start = 16.dp, end = 4.dp, bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(PHOTO_ROW_GAP),
            ) {
                val dragTarget = dragTarget()
                items.forEachIndexed { index, photo ->
                    key(photo.id) {
                        val dragging = photo.id == draggingId
                        // The other photos step aside to show where the held one would land.
                        val shift =
                            when {
                                draggingId == null || dragging -> 0f
                                index in (dragFrom + 1)..dragTarget -> -slot
                                index in dragTarget until dragFrom -> slot
                                else -> 0f
                            }
                        val animatedShift by animateFloatAsState(
                            targetValue = shift,
                            animationSpec = if (draggingId == null) snap() else spring(),
                            label = "photo-shift",
                        )
                        PhotoOrderRow(
                            photo = photo,
                            index = index,
                            count = items.size,
                            dragging = dragging,
                            onLoadImage = onLoadImage,
                            onRemove = { items = items.filterNot { it.id == photo.id } },
                            onMove = { to -> items = items.moved(index, to) },
                            onDragStart = {
                                draggingId = photo.id
                                dragFrom = index
                                dragOffset = 0f
                            },
                            onDrag = { dy -> dragOffset += dy },
                            onDragEnd = ::finishDrag,
                            modifier =
                                Modifier
                                    .zIndex(if (dragging) 1f else 0f)
                                    .then(
                                        if (dragging) {
                                            // Not cut off at the screen's edge, which it leaves as the list scrolls.
                                            Modifier.onGloballyPositioned {
                                                draggedBase = Rect(it.positionInRoot(), it.size.toSize())
                                            }
                                        } else {
                                            Modifier
                                        },
                                    ).graphicsLayer {
                                        translationY = if (dragging) dragOffset else animatedShift
                                    },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PhotoOrderRow(
    photo: ActivityImage,
    index: Int,
    count: Int,
    dragging: Boolean,
    onLoadImage: LoadImage,
    onRemove: () -> Unit,
    onMove: (Int) -> Unit,
    onDragStart: () -> Unit,
    onDrag: (Float) -> Unit,
    onDragEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val description = tr(if (photo.isVideo) "video_of" else "photo_of", index + 1, count)
    val moveUp = tr("move_photo_up")
    val moveDown = tr("move_photo_down")
    val remove = if (photo.isVideo) tr("remove_video_number", index + 1) else tr("remove_photo", index + 1)
    val dragLabel = tr("drag_photo", index + 1)
    // The handle's gesture outlives a move, so it reads the latest callbacks rather than those it began with.
    val startDrag by rememberUpdatedState(onDragStart)
    val drag by rememberUpdatedState(onDrag)
    val endDrag by rememberUpdatedState(onDragEnd)
    Row(
        modifier
            .fillMaxWidth()
            .height(PHOTO_ROW_HEIGHT)
            .semantics {
                contentDescription = description
                customActions =
                    buildList {
                        if (index > 0) {
                            add(
                                CustomAccessibilityAction(moveUp) {
                                    onMove(index - 1)
                                    true
                                },
                            )
                        }
                        if (index < count - 1) {
                            add(
                                CustomAccessibilityAction(moveDown) {
                                    onMove(index + 1)
                                    true
                                },
                            )
                        }
                        add(
                            CustomAccessibilityAction(remove) {
                                onRemove()
                                true
                            },
                        )
                    }
            }.testTag("photo-order-row"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .weight(1f)
                .fillMaxHeight()
                .then(if (dragging) Modifier.shadow(12.dp, RoundedCornerShape(12.dp)) else Modifier)
                .clip(RoundedCornerShape(12.dp))
                .background(Kondis.colors.surfaceMuted),
        ) {
            PhotoBitmap(photo, onLoadImage, thumbnail = false)
            if (index == 0) CoverTag(Modifier.align(Alignment.TopStart).padding(8.dp))
            VideoPillOverlay(photo, Modifier.align(Alignment.BottomStart))
            IconButton(
                onClick = onRemove,
                modifier =
                    Modifier
                        .align(Alignment.TopEnd)
                        .padding(4.dp)
                        .testTag("photo-order-remove"),
            ) {
                Box(
                    Modifier.size(30.dp).background(Color.Black.copy(alpha = 0.6f), CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Rounded.Close,
                        contentDescription = remove,
                        tint = Color.White,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
        Box(
            Modifier
                .width(52.dp)
                .fillMaxHeight()
                .pointerInput(photo.id) {
                    detectDragGestures(
                        onDragStart = { startDrag() },
                        onDragEnd = { endDrag() },
                        onDragCancel = { endDrag() },
                        onDrag = { change, amount ->
                            change.consume()
                            drag(amount.y)
                        },
                    )
                }.semantics { contentDescription = dragLabel }
                .testTag("photo-order-handle"),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                Icons.Rounded.DragHandle,
                contentDescription = null,
                tint = if (dragging) Kondis.colors.accentText else Kondis.colors.textMuted,
            )
        }
    }
}

/** The small label on the first photo, the one the map and the feed show. */
@Composable
private fun CoverTag(modifier: Modifier = Modifier) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(6.dp),
        color = Color.Black.copy(alpha = 0.7f),
    ) {
        Text(
            tr("photo_cover"),
            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
            style = MaterialTheme.typography.labelSmall,
            color = Color.White,
        )
    }
}

/** The photo filling its box, once it is loaded: no larger than [size], or as large as the server has it. */
@Composable
internal fun PhotoBitmap(
    photo: ActivityImage,
    onLoadImage: LoadImage,
    thumbnail: Boolean,
    size: IntSize? = null,
) {
    val path =
        if (thumbnail) {
            photo.thumbnail ?: photo.preview ?: photo.original
        } else {
            photo.preview ?: photo.original ?: photo.thumbnail
        }
    val bitmap by produceState<Bitmap?>(initialValue = null, path, size) {
        value = path?.let { runCatching { onLoadImage(it, size) }.getOrNull() }
    }
    bitmap?.let {
        Image(
            bitmap = it.asImageBitmap(),
            contentDescription = null,
            modifier = Modifier.fillMaxSize(),
            contentScale = ContentScale.Crop,
        )
    }
}
