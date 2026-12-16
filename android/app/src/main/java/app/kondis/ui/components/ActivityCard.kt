package app.kondis.ui.components

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.kondis.model.Activity
import app.kondis.model.UnitSystem
import app.kondis.model.displayName
import app.kondis.model.formatDateTime
import app.kondis.model.formatDistance
import app.kondis.model.formatDuration
import app.kondis.model.formatPace
import app.kondis.model.formatSpeed
import app.kondis.strength.WorkoutLifts
import app.kondis.strength.strengthBanner
import app.kondis.strength.weightIn
import app.kondis.ui.i18n.tr
import app.kondis.ui.theme.Kondis
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit

@Composable
@OptIn(ExperimentalLayoutApi::class)
fun ActivityCard(
    activity: Activity,
    units: UnitSystem,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    onLike: () -> Unit = {},
    onLoadImage: suspend (String) -> Bitmap? = { null },
) {
    KondisPanel(modifier = modifier.fillMaxWidth(), onClick = onClick) {
        Row(
            Modifier.fillMaxWidth().padding(start = 16.dp, top = 16.dp, end = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            ActivityAvatar(activity, onLoadImage)
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        activity.displayName(),
                        modifier = Modifier.weight(1f, fill = false),
                        style = MaterialTheme.typography.titleLarge,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    AchievementBadges(activity)
                }
                activity.athlete?.name?.takeIf(String::isNotBlank)?.let {
                    Text(
                        it,
                        modifier = Modifier.padding(top = 2.dp),
                        style = MaterialTheme.typography.titleSmall,
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        feedDate(activity.startedAt),
                        style = MaterialTheme.typography.bodySmall,
                        color = Kondis.colors.textMuted,
                    )
                    Icon(
                        sportIcon(activity.sport),
                        contentDescription = null,
                        modifier = Modifier.padding(start = 6.dp).size(15.dp),
                        tint = Kondis.colors.textMuted,
                    )
                }
                if (activity.tags.isNotEmpty()) {
                    FlowRow(
                        modifier = Modifier.padding(top = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        activity.tags.forEach { tag ->
                            TagChip(tag.replace('_', ' ').replaceFirstChar { it.titlecase() })
                        }
                    }
                }
            }
        }
        activity.description?.takeIf(String::isNotBlank)?.let { description ->
            Text(
                description,
                modifier = Modifier.padding(start = 16.dp, top = 12.dp, end = 16.dp),
                style = MaterialTheme.typography.bodyLarge,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Hairline(Modifier.padding(top = 16.dp))
        val metrics = activity.metrics
        val isPace = activity.sport.contains("run") || activity.sport == "walk" || activity.sport == "hike"
        StatStrip(
            activity.strength?.let { strength ->
                listOf(
                    StatItem(tr("strength_duration"), formatDuration(strength.durationSeconds.toDouble())),
                    StatItem(tr("strength_sets"), strength.workingSets.toString()),
                    StatItem(
                        tr("strength_volume"),
                        weightIn(strength.volumeKg, strength.weightUnit ?: units.weightUnit),
                    ),
                )
            } ?: listOf(
                StatItem(tr("distance"), formatDistance(metrics?.distance, units)),
                if (isPace) {
                    StatItem(tr("pace"), formatPace(metrics?.avgSpeed, units))
                } else {
                    StatItem(tr("speed"), formatSpeed(metrics?.avgSpeed, units))
                },
                StatItem(tr("time"), formatDuration(metrics?.movingTime ?: metrics?.elapsedTime)),
            ),
            valueSize = 22.dp,
            horizontalPadding = 14.dp,
        )
        activity.strength?.takeIf { it.exercises.isNotEmpty() }?.let { strength ->
            WorkoutLifts(strength, units)
        }
        ActivityCardVisualPager(activity, onLoadImage)
        val effort = activity.personalRecord()
        val strengthBanner = if (effort == null) activity.strength?.let { strengthBanner(it, units) } else null
        if (effort != null || strengthBanner != null) {
            Hairline()
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (effort != null) {
                    AchievementMedal(effort.overallRank, showRank = true)
                    Text(achievementText(effort), style = MaterialTheme.typography.titleSmall)
                } else if (strengthBanner != null) {
                    // A year's best has no all-time rank to print, so its medal carries only a 2 or a 3.
                    AchievementMedal(strengthBanner.rank, showRank = strengthBanner.record || strengthBanner.rank > 1)
                    Text(strengthBanner.text, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                    if (strengthBanner.more > 0) {
                        Text(
                            tr("strength_achievement_more", strengthBanner.more),
                            style = MaterialTheme.typography.bodyMedium,
                            color = Kondis.colors.textMuted,
                        )
                    }
                }
            }
        }
        Hairline()
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 6.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onLike) {
                Icon(
                    if (activity.viewerLiked) Icons.Rounded.Favorite else Icons.Outlined.FavoriteBorder,
                    contentDescription = if (activity.viewerLiked) tr("unlike_activity") else tr("like_activity"),
                    tint = if (activity.viewerLiked) Kondis.colors.like else Kondis.colors.textMuted,
                    modifier = Modifier.size(20.dp),
                )
            }
            Text(
                activity.likeCount.toString(),
                style = MaterialTheme.typography.labelLarge,
                color = Kondis.colors.textMuted,
            )
            Icon(
                Icons.Outlined.ChatBubbleOutline,
                contentDescription = tr("comments_count", activity.commentCount),
                modifier = Modifier.padding(start = 22.dp).size(19.dp),
                tint = Kondis.colors.textMuted,
            )
            Text(
                activity.commentCount.toString(),
                modifier = Modifier.padding(start = 8.dp),
                style = MaterialTheme.typography.labelLarge,
                color = Kondis.colors.textMuted,
            )
        }
    }
}

@Composable
private fun ActivityAvatar(
    activity: Activity,
    onLoadImage: suspend (String) -> Bitmap?,
) {
    UserAvatar(activity.athlete?.name ?: activity.displayName(), activity.athlete?.avatarUrl, onLoadImage)
}

/** A person's profile photo in a circle, or their initial until (or instead of) one. */
@Composable
fun UserAvatar(
    name: String?,
    avatarPath: String?,
    onLoadImage: suspend (String) -> Bitmap?,
    size: Dp = 44.dp,
) {
    val avatarBitmap by produceState<Bitmap?>(initialValue = null, key1 = avatarPath) {
        value = avatarPath?.let { runCatching { onLoadImage(it) }.getOrNull() }
    }
    avatarBitmap?.let {
        Image(
            bitmap = it.asImageBitmap(),
            contentDescription = name,
            modifier = Modifier.size(size).clip(CircleShape),
            contentScale = ContentScale.Crop,
        )
    } ?: InitialAvatar(name, size = size)
}

@Composable
private fun AchievementBadges(activity: Activity) {
    val visibleAchievements = distinctAchievementEfforts(activity.topBestEfforts.orEmpty())
    if (visibleAchievements.isEmpty()) return
    Row(
        modifier = Modifier.padding(start = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        visibleAchievements.forEach { effort -> AchievementBadge(effort) }
        activity.achievementCount?.let { count ->
            if (shouldShowAchievementCount(count, activity.topBestEfforts.orEmpty())) {
                Text(
                    count.toString(),
                    modifier = Modifier.padding(start = 2.dp),
                    style = MaterialTheme.typography.labelMedium,
                    color = Kondis.colors.textMuted,
                )
            }
        }
    }
}

@Composable
private fun feedDate(instant: String): String {
    val today = tr("today")
    val yesterday = tr("yesterday")
    return runCatching {
        val zone = ZoneId.systemDefault()
        val activityTime = Instant.parse(instant).atZone(zone)
        val daysAgo = ChronoUnit.DAYS.between(activityTime.toLocalDate(), java.time.LocalDate.now(zone))
        val time = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).format(activityTime)
        when (daysAgo) {
            0L -> "$today $time"
            1L -> "$yesterday $time"
            else -> formatDateTime(instant)
        }
    }.getOrElse { formatDateTime(instant) }
}

@Composable
private fun ActivityCardVisualPager(
    activity: Activity,
    onLoadImage: suspend (String) -> Bitmap?,
) {
    val hasMap =
        activity.track
            ?.coordinates
            ?.size
            ?.let { it > 1 } == true
    val pageCount = (if (hasMap) 1 else 0) + activity.images.size
    if (pageCount == 0) return

    val pagerState = rememberPagerState(pageCount = { pageCount })
    Hairline()
    Box {
        HorizontalPager(
            state = pagerState,
            modifier = Modifier.fillMaxWidth().height(200.dp),
            contentPadding = PaddingValues(horizontal = 0.dp),
            pageSpacing = 4.dp,
        ) { page ->
            if (hasMap && page == 0) {
                activity.track.let { track ->
                    StaticRoutePreview(track = track, modifier = Modifier.fillMaxWidth().height(200.dp))
                }
            } else {
                ActivityImageSlide(
                    image = activity.images[page - if (hasMap) 1 else 0],
                    onLoadImage = onLoadImage,
                    modifier = Modifier.fillMaxWidth().height(200.dp),
                )
            }
        }
        if (pageCount > 1) {
            Row(
                modifier =
                    Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 10.dp)
                        .background(Kondis.colors.surface.copy(alpha = 0.9f), RoundedCornerShape(50))
                        .padding(horizontal = 6.dp, vertical = 5.dp),
                horizontalArrangement = Arrangement.Center,
            ) {
                repeat(pageCount) { page ->
                    val selected = page == pagerState.currentPage
                    Surface(
                        modifier = Modifier.padding(horizontal = 2.dp).size(if (selected) 14.dp else 5.dp, 5.dp),
                        shape = RoundedCornerShape(3.dp),
                        color = if (selected) Kondis.colors.accent else Kondis.colors.borderStrong,
                    ) {}
                }
            }
        }
    }
}
