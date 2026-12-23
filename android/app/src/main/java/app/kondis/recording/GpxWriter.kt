package app.kondis.recording

import java.io.File
import java.io.FileOutputStream
import java.math.BigDecimal
import java.math.RoundingMode
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import javax.inject.Inject

class EmptyRecordingException : IllegalArgumentException()

class GpxWriter
    @Inject
    constructor() {
        fun write(
            destination: File,
            recording: RecordingState,
            sport: String,
            title: String = sport,
        ): File {
            if (recording.points.isEmpty()) throw EmptyRecordingException()
            // Written beside the destination and then renamed, so a crash cannot leave half a workout there.
            val partial = File(destination.path + ".part")
            FileOutputStream(partial).use { output ->
                val writer = output.bufferedWriter()
                writer.write(
                    """<?xml version="1.0" encoding="UTF-8"?>
                    |<gpx version="1.1" creator="Kondis Android" xmlns="http://www.topografix.com/GPX/1/1">
                    |  <metadata><time>${recording.startedAt}</time></metadata>
                    |  <trk><name>${title.xmlEscape()}</name><type>${sport.xmlEscape()}</type><trkseg>
                    |
                    """.trimMargin(),
                )
                for (point in recording.points) {
                    writer.write("      <trkpt lat=\"${point.latitude}\" lon=\"${point.longitude}\">")
                    point.altitude?.takeIf(Double::isFinite)?.let { writer.write("<ele>${it.twoDecimals()}</ele>") }
                    writer.write("<time>${point.recordedAt}</time></trkpt>\n")
                }
                writer.write("  </trkseg></trk>\n</gpx>\n")
                writer.flush()
                output.fd.sync()
            }
            Files.move(partial.toPath(), destination.toPath(), StandardCopyOption.REPLACE_EXISTING)
            return destination
        }

        /** Rounds like `"%.2f".format(Locale.US, this)`, which takes many times longer. */
        private fun Double.twoDecimals(): String =
            BigDecimal.valueOf(this).setScale(2, RoundingMode.HALF_UP).toPlainString()

        private fun String.xmlEscape() =
            replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&apos;")
    }
