package app.kondis.ui.components

import android.graphics.Bitmap
import androidx.compose.ui.unit.IntSize

/** Loads the image at a path on the server, decoded no larger than it takes to fill the given size, if there is one. */
typealias LoadImage = suspend (path: String, size: IntSize?) -> Bitmap?
