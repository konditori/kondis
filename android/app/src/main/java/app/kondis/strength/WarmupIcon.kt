package app.kondis.strength

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/**
A figure bending to one side with an arm over its head: the mark StrengthLog puts on warm-up sets, drawn here so a
warm-up reads the same in both apps.
*/
val WarmupIcon: ImageVector by lazy {
    val ink = SolidColor(Color.Black)
    ImageVector
        .Builder("Warmup", 24.dp, 24.dp, 24f, 24f)
        .addPath(
            addPathNodes("M5.2 3.4H10.2L14 7.5"),
            stroke = ink,
            strokeLineWidth = 1.25f,
            strokeLineJoin = StrokeJoin.Round,
        ).addPath(
            addPathNodes("M15.3 13.9L9.5 21.4"),
            stroke = ink,
            strokeLineWidth = 1.45f,
            strokeLineCap = StrokeCap.Round,
        ).addPath(addPathNodes("M6.15 6.7a1.95 1.95 0 1 0 3.9 0a1.95 1.95 0 1 0 -3.9 0Z"), fill = ink)
        .addPath(
            addPathNodes(
                "M10.9 4.45L14.1 7.4Q16.2 10.4 17.7 13.5L19.2 16.6V21.5Q19.2 22 18.5 22Q17.9 22 17.8 21.5L17.1 17.3" +
                    "L15.9 14.9L13.6 12.9L9.1 12.3Q8.6 12 8.7 11.5L9.1 10.9L11.25 7.4Z" +
                    "M11.45 9.75L12.75 10.6L11.05 10.95Z",
            ),
            fill = ink,
            pathFillType = PathFillType.EvenOdd,
        ).build()
}
