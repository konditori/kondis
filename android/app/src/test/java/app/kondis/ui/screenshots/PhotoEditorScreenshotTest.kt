package app.kondis.ui.screenshots

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import app.kondis.model.ActivityImage
import app.kondis.ui.detail.EditorPhotos
import app.kondis.ui.detail.PhotoOrderList
import org.junit.Test
import org.robolectric.annotation.Config

/**
 * Renders the activity editor's photos section and the list that removes and reorders them, in both themes, for
 * design review. Run with `./gradlew :app:recordRoborazziDebug --tests '*PhotoEditorScreenshotTest*'`; images
 * land in app/build/outputs/roborazzi.
 */
@Config(qualifiers = "w412dp-h915dp-xxhdpi")
class PhotoEditorScreenshotTest : ScreenshotTest() {
    @Test
    fun sectionLight() = capture("photo-section-light", padding = 20.dp) { Section(photos(4)) }

    @Test
    fun sectionAllRemovedDark() =
        capture("photo-section-removed-dark", dark = true, padding = 20.dp) { Section(emptyList()) }

    @Test
    fun listLight() = capture("photo-list-light") { List(photos(3)) }

    @Test
    fun listDark() = capture("photo-list-dark", dark = true) { List(photos(5)) }

    @Composable
    private fun Section(photos: List<ActivityImage>) =
        EditorPhotos(
            photos = photos,
            enabled = true,
            onLoadImage = { path, _ -> photo(path) },
            onEdit = {},
        )

    @Composable
    private fun List(photos: List<ActivityImage>) =
        PhotoOrderList(
            photos = photos,
            onLoadImage = { path, _ -> photo(path) },
            onDone = {},
            onDismiss = {},
        )

    private companion object {
        fun photos(count: Int) =
            (1..count).map {
                ActivityImage(
                    id = "p$it",
                    sortOrder = it - 1,
                    preview = "p$it",
                    thumbnail = "p$it",
                    width = 1200,
                    height = 900,
                )
            }
    }
}
