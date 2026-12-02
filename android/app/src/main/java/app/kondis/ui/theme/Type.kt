package app.kondis.ui.theme

import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import app.kondis.R

/** The web's display and body face. Its figures are tabular, so live numbers hold still. */
val FamiljenGrotesk =
    FontFamily(
        Font(R.font.familjen_grotesk_regular, FontWeight.Normal),
        Font(R.font.familjen_grotesk_medium, FontWeight.Medium),
        Font(R.font.familjen_grotesk_semibold, FontWeight.SemiBold),
        Font(R.font.familjen_grotesk_bold, FontWeight.Bold),
    )

private fun style(
    size: Int,
    lineHeight: Int,
    weight: FontWeight = FontWeight.Normal,
) = TextStyle(
    fontFamily = FamiljenGrotesk,
    fontWeight = weight,
    fontSize = size.sp,
    lineHeight = lineHeight.sp,
    letterSpacing = 0.sp,
)

// Content text is 14sp (Kumo's content-text-size rule); larger sizes are headings
// and numbers. Headings are semibold, never bold, and tracking is left alone.
val KondisTypography =
    Typography(
        displayLarge = style(72, 72, FontWeight.SemiBold),
        displayMedium = style(44, 48, FontWeight.SemiBold),
        displaySmall = style(34, 40, FontWeight.SemiBold),
        headlineLarge = style(30, 36, FontWeight.SemiBold),
        headlineMedium = style(28, 32, FontWeight.SemiBold),
        headlineSmall = style(24, 30, FontWeight.SemiBold),
        titleLarge = style(21, 26, FontWeight.SemiBold),
        titleMedium = style(16, 22, FontWeight.SemiBold),
        titleSmall = style(14, 20, FontWeight.SemiBold),
        bodyLarge = style(15, 22),
        bodyMedium = style(14, 20),
        bodySmall = style(13, 18),
        labelLarge = style(14, 20, FontWeight.Medium),
        labelMedium = style(13, 18, FontWeight.Medium),
        labelSmall = style(12, 16, FontWeight.Medium),
    )
