package app.kondis.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

/**
 * The palette from packages/theme/tokens.css. Components describe roles, so a
 * color change belongs in tokens.css first and here second.
 */
@Immutable
data class KondisPalette(
    val isDark: Boolean,
    /** Orange fill for primary controls. Pair it with [onAccent], never with white. */
    val accent: Color,
    val onAccent: Color,
    /** Orange that is dark (or light) enough for text, icons and links. */
    val accentText: Color,
    val accentSoft: Color,
    val text: Color,
    val textMuted: Color,
    val page: Color,
    val shell: Color,
    val surface: Color,
    val surfaceMuted: Color,
    val raised: Color,
    val border: Color,
    val borderStrong: Color,
    val success: Color,
    val successSoft: Color,
    val warning: Color,
    val warningSoft: Color,
    val danger: Color,
    val dangerSoft: Color,
    val dangerSolid: Color,
    val like: Color,
    val route: Color,
    val medalGold: Color,
    val medalSilver: Color,
    val medalBronze: Color,
)

val LightPalette =
    KondisPalette(
        isDark = false,
        accent = Color(0xFFF6821F),
        onAccent = Color(0xFF292725),
        accentText = Color(0xFFA9430E),
        accentSoft = Color(0xFFFFF0DF),
        text = Color(0xFF292725),
        textMuted = Color(0xFF6B655E),
        page = Color(0xFFF7F6F3),
        shell = Color(0xFFFBFAF8),
        surface = Color(0xFFFFFFFF),
        surfaceMuted = Color(0xFFF0EEE9),
        raised = Color(0xFFFFFFFF),
        border = Color(0xFFD8D4CE),
        borderStrong = Color(0xFFAAA39A),
        success = Color(0xFF28704A),
        successSoft = Color(0xFFE4F4E8),
        warning = Color(0xFF914314),
        warningSoft = Color(0xFFFFF0DF),
        danger = Color(0xFF982F3B),
        dangerSoft = Color(0xFFFBE5E8),
        dangerSolid = Color(0xFFB52238),
        like = Color(0xFF982F56),
        route = Color(0xFFA9430E),
        medalGold = Color(0xFF8A6300),
        medalSilver = Color(0xFF5D6866),
        medalBronze = Color(0xFF88502D),
    )

val DarkPalette =
    KondisPalette(
        isDark = true,
        accent = Color(0xFFF6821F),
        onAccent = Color(0xFF292725),
        accentText = Color(0xFFFFB16E),
        accentSoft = Color(0xFF3A2B20),
        text = Color(0xFFF5F2ED),
        textMuted = Color(0xFFAAA39A),
        page = Color(0xFF20201F),
        shell = Color(0xFF242321),
        surface = Color(0xFF292826),
        surfaceMuted = Color(0xFF242321),
        raised = Color(0xFF2D2B28),
        border = Color(0xFF46433F),
        borderStrong = Color(0xFF81796F),
        success = Color(0xFFA7E0B8),
        successSoft = Color(0xFF19382B),
        warning = Color(0xFFFFC18B),
        warningSoft = Color(0xFF412C20),
        danger = Color(0xFFFFB4B4),
        dangerSoft = Color(0xFF512227),
        dangerSolid = Color(0xFFB52238),
        like = Color(0xFFFFB3C7),
        route = Color(0xFFFFB16E),
        medalGold = Color(0xFFFFD978),
        medalSilver = Color(0xFFC2CBC8),
        medalBronze = Color(0xFFEDB383),
    )

// Kept for call sites that only need the brand colors.
val KondisAccent = LightPalette.accent
val KondisAccentDark = DarkPalette.accentText
val KondisOrange = LightPalette.accentText

val LocalKondisPalette = staticCompositionLocalOf { LightPalette }

object Kondis {
    val colors: KondisPalette
        @Composable
        @ReadOnlyComposable
        get() = LocalKondisPalette.current
}

// Material components use `primary` for both fills and text. The web keeps those
// apart, so primary is the readable orange; filled buttons get the bright fill
// from KondisButton instead.
internal fun KondisPalette.toColorScheme() =
    if (isDark) {
        darkColorScheme(
            primary = accentText,
            onPrimary = onAccent,
            primaryContainer = accentSoft,
            onPrimaryContainer = accentText,
            inversePrimary = LightPalette.accentText,
            secondary = textMuted,
            onSecondary = page,
            secondaryContainer = accentSoft,
            onSecondaryContainer = text,
            tertiary = medalGold,
            onTertiary = onAccent,
            tertiaryContainer = Color(0xFF413721),
            onTertiaryContainer = medalGold,
            background = page,
            onBackground = text,
            surface = surface,
            onSurface = text,
            surfaceVariant = surfaceMuted,
            onSurfaceVariant = textMuted,
            surfaceTint = Color.Transparent,
            inverseSurface = LightPalette.surface,
            inverseOnSurface = LightPalette.text,
            error = danger,
            onError = onAccent,
            errorContainer = dangerSoft,
            onErrorContainer = danger,
            outline = borderStrong,
            outlineVariant = border,
            scrim = Color.Black,
            surfaceBright = raised,
            surfaceDim = page,
            surfaceContainerLowest = page,
            // Bottom sheets sit on this role and take their text color from contentColorFor, which matches
            // by value and checks surfaceVariant first. Dark shell equals surfaceMuted, so sheets got the
            // muted text; surface keeps them on body text and a step above the page.
            surfaceContainerLow = surface,
            surfaceContainer = surface,
            surfaceContainerHigh = raised,
            surfaceContainerHighest = raised,
        )
    } else {
        lightColorScheme(
            primary = accentText,
            onPrimary = Color.White,
            primaryContainer = accentSoft,
            onPrimaryContainer = accentText,
            inversePrimary = DarkPalette.accentText,
            secondary = textMuted,
            onSecondary = Color.White,
            secondaryContainer = accentSoft,
            onSecondaryContainer = text,
            tertiary = medalGold,
            onTertiary = Color.White,
            tertiaryContainer = Color(0xFFFFF2D5),
            onTertiaryContainer = medalGold,
            background = page,
            onBackground = text,
            surface = surface,
            onSurface = text,
            surfaceVariant = surfaceMuted,
            onSurfaceVariant = textMuted,
            surfaceTint = Color.Transparent,
            inverseSurface = DarkPalette.surface,
            inverseOnSurface = DarkPalette.text,
            error = danger,
            onError = Color.White,
            errorContainer = dangerSoft,
            onErrorContainer = danger,
            outline = borderStrong,
            outlineVariant = border,
            scrim = Color.Black,
            surfaceBright = surface,
            surfaceDim = surfaceMuted,
            surfaceContainerLowest = surface,
            surfaceContainerLow = shell,
            surfaceContainer = surface,
            surfaceContainerHigh = surface,
            surfaceContainerHighest = surfaceMuted,
        )
    }

/** 7dp matches the web's --radius for controls; 10dp its --panel-radius. */
val KondisShapes =
    Shapes(
        extraSmall = RoundedCornerShape(7.dp),
        small = RoundedCornerShape(7.dp),
        medium = RoundedCornerShape(10.dp),
        large = RoundedCornerShape(14.dp),
        extraLarge = RoundedCornerShape(18.dp),
    )

@Composable
fun KondisTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    val palette = if (darkTheme) DarkPalette else LightPalette
    CompositionLocalProvider(LocalKondisPalette provides palette) {
        MaterialTheme(
            colorScheme = palette.toColorScheme(),
            typography = KondisTypography,
            shapes = KondisShapes,
        ) {
            // Text outside a Surface would otherwise fall back to black, which vanishes in dark mode.
            CompositionLocalProvider(LocalContentColor provides palette.text, content = content)
        }
    }
}
