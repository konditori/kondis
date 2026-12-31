package app.kondis.ui.detail

import android.graphics.Bitmap
import android.text.format.DateUtils
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.kondis.model.ActivityDetail
import app.kondis.model.Comment
import app.kondis.model.UnitSystem
import app.kondis.model.displayName
import app.kondis.model.formatDateTime
import app.kondis.model.formatDistance
import app.kondis.ui.components.ActionErrorText
import app.kondis.ui.components.LoadImage
import app.kondis.ui.components.LoadMoreNearEnd
import app.kondis.ui.components.StaticRoutePreview
import app.kondis.ui.components.sportIcon
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit

@Composable
fun ActivityDiscussionRoute(
    id: String,
    units: UnitSystem,
    onBack: () -> Unit,
    viewModel: ActivityDetailViewModel = hiltViewModel(),
) {
    LaunchedEffect(id) { viewModel.load(id) }
    val state by viewModel.state.collectAsStateWithLifecycle()
    ActivityDiscussionScreen(
        state = state,
        units = units,
        onBack = onBack,
        onRefresh = viewModel::refreshDiscussion,
        onLoadMore = viewModel::loadMoreComments,
        onComment = viewModel::addComment,
        onLoadImage = viewModel::loadImage,
    )
}

@Composable
internal fun ActivityDiscussionScreen(
    state: DetailUiState,
    units: UnitSystem,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onLoadMore: () -> Unit,
    onComment: (String) -> Unit,
    onLoadImage: LoadImage,
) {
    val activity = state.activity
    val comments = state.comments
    val loading = state.loading || state.commentsLoading
    var draft by remember(activity?.id) { mutableStateOf("") }
    var sent by remember(activity?.id) { mutableStateOf("") }
    var scrolledTo by remember { mutableStateOf(state.postedCommentId) }
    val commentListState = rememberLazyListState()
    val pullToRefreshState = rememberPullToRefreshState()

    // Those before it may have to load first.
    val posted = state.postedCommentId
    val postedShows = remember(comments, posted) { comments.any { it.id == posted } }
    LaunchedEffect(posted, postedShows) {
        if (!postedShows || posted == scrolledTo) return@LaunchedEffect
        scrolledTo = posted
        commentListState.animateScrollToItem(comments.indexOfFirst { it.id == posted } + ROWS_ABOVE_COMMENTS)
    }
    LoadMoreNearEnd(
        commentListState,
        shown = comments.size,
        nextCursor =
            state.commentsCursor.takeUnless {
                state.commentsLoading || state.loadingMoreComments || state.moreCommentsFailed
            },
        onLoadMore = onLoadMore,
    )

    // Only once the comment is on the server, and without what was typed since.
    LaunchedEffect(state.commentsPosted) {
        draft = draft.removePrefix(sent)
        sent = ""
    }

    Surface(modifier = Modifier.fillMaxSize().imePadding(), color = MaterialTheme.colorScheme.surface) {
        Column {
            Row(
                Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = tr("back"))
                }
                Text(tr("discussion"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            }
            HorizontalDivider()
            if (activity == null) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    if (loading) CircularProgressIndicator()
                }
                return@Surface
            }
            PullToRefreshBox(
                isRefreshing = loading,
                onRefresh = onRefresh,
                state = pullToRefreshState,
                modifier = Modifier.weight(1f),
            ) {
                LazyColumn(modifier = Modifier.fillMaxSize(), state = commentListState) {
                    item { DiscussionActivityHeader(activity, units) }
                    item { HorizontalDivider() }
                    if (loading && comments.isEmpty()) {
                        item { CommentsLoading() }
                    } else if (comments.isEmpty()) {
                        item {
                            Text(
                                tr("no_comments_yet"),
                                modifier = Modifier.padding(20.dp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    } else {
                        items(comments.size, key = { comments[it].id }) { index ->
                            DiscussionComment(comments[index], onLoadImage)
                        }
                        if (state.loadingMoreComments) item(key = "more") { CommentsLoading() }
                        if (state.moreCommentsFailed) {
                            item(key = "more-failed") {
                                Text(
                                    tr("could_not_load_more"),
                                    modifier =
                                        Modifier
                                            .fillMaxWidth()
                                            .clickable(role = Role.Button, onClick = onLoadMore)
                                            .padding(horizontal = 16.dp, vertical = 20.dp),
                                    color = Kondis.colors.danger,
                                    style = MaterialTheme.typography.bodyMedium,
                                )
                            }
                        }
                    }
                }
            }
            HorizontalDivider()
            state.commentError?.let { ActionErrorText(it, Modifier.padding(start = 16.dp, top = 10.dp, end = 16.dp)) }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    value = draft,
                    onValueChange = { draft = it.take(2_000) },
                    modifier = Modifier.weight(1f),
                    placeholder = { Text(tr("add_comment")) },
                    singleLine = true,
                )
                Spacer(Modifier.width(8.dp))
                IconButton(
                    onClick = {
                        sent = draft
                        onComment(draft)
                    },
                    enabled = draft.isNotBlank() && !state.commenting,
                ) {
                    Icon(
                        Icons.AutoMirrored.Rounded.Send,
                        contentDescription = tr("post"),
                        tint = MaterialTheme.colorScheme.primary,
                    )
                }
            }
        }
    }
}

@Composable
private fun CommentsLoading() {
    Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
    }
}

@Composable
private fun DiscussionActivityHeader(
    activity: ActivityDetail,
    units: UnitSystem,
) {
    Column(Modifier.fillMaxWidth()) {
        activity.track?.takeIf { it.coordinates.size > 1 }?.let { track ->
            StaticRoutePreview(track = track, modifier = Modifier.fillMaxWidth().height(120.dp))
        }
        Column(Modifier.padding(horizontal = 16.dp, vertical = 14.dp)) {
            Text(
                activity.summary().displayName(),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
            Row(
                modifier = Modifier.padding(top = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(activity.athlete?.name.orEmpty(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(tr("activity_metadata_separator"), color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(discussionActivityDate(activity.startedAt), color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(tr("activity_metadata_separator"), color = MaterialTheme.colorScheme.onSurfaceVariant)
                Icon(
                    sportIcon(activity.sport),
                    contentDescription = null,
                    modifier = Modifier.size(15.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    formatDistance(activity.metrics?.distance, units),
                    modifier = Modifier.padding(start = 5.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(
                modifier = Modifier.padding(top = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Rounded.FavoriteBorder,
                    contentDescription = tr("like_activity"),
                    modifier = Modifier.size(22.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    activity.likeCount.toString(),
                    modifier = Modifier.padding(start = 8.dp),
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }
}

@Composable
private fun DiscussionComment(
    comment: Comment,
    onLoadImage: LoadImage,
) {
    val avatar by produceState<Bitmap?>(initialValue = null, key1 = comment.user.avatarUrl) {
        value = comment.user.avatarUrl?.let { runCatching { onLoadImage(it, null) }.getOrNull() }
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.Top) {
        Avatar(avatar, comment.user.name, Modifier.size(42.dp))
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(comment.user.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                Text(
                    relativeDiscussionTimestamp(comment.createdAt),
                    modifier = Modifier.padding(start = 8.dp),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Text(comment.body, modifier = Modifier.padding(top = 5.dp), style = MaterialTheme.typography.bodyLarge)
        }
    }
}

@Composable
private fun Avatar(
    bitmap: Bitmap?,
    name: String?,
    modifier: Modifier = Modifier,
) {
    Box(modifier.clip(CircleShape), contentAlignment = Alignment.Center) {
        bitmap?.let {
            Image(
                it.asImageBitmap(),
                contentDescription = name,
                modifier = Modifier.fillMaxSize(),
                contentScale = ContentScale.Crop,
            )
        } ?: Icon(
            Icons.Rounded.Person,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onPrimaryContainer,
            modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.primaryContainer).padding(9.dp),
        )
    }
}

/** The activity and the line below it. */
private const val ROWS_ABOVE_COMMENTS = 2

/** How long ago a comment was written, such as "5 minutes ago", or when, once that is over a week. */
@Composable
private fun relativeDiscussionTimestamp(instant: String): String {
    val written = runCatching { Instant.parse(instant) }.getOrNull() ?: return instant
    val now = Instant.now()
    return when {
        written.isAfter(now.minus(1, ChronoUnit.MINUTES)) -> {
            tr("just_now")
        }

        written.isAfter(now.minus(7, ChronoUnit.DAYS)) -> {
            DateUtils
                .getRelativeTimeSpanString(written.toEpochMilli(), now.toEpochMilli(), DateUtils.MINUTE_IN_MILLIS)
                .toString()
        }

        else -> {
            formatDateTime(instant)
        }
    }
}

private fun discussionActivityDate(instant: String): String =
    runCatching {
        DateTimeFormatter
            .ofLocalizedDate(FormatStyle.SHORT)
            .withZone(ZoneId.systemDefault())
            .format(Instant.parse(instant))
    }.getOrDefault(instant)
