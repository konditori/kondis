package app.kondis.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotoEditsTest {
    private val photos =
        listOf(
            ActivityImage("a", sortOrder = 0),
            ActivityImage("b", sortOrder = 1),
            ActivityImage("c", sortOrder = 2),
        )

    @Test
    fun untouchedPhotosAskForNothing() {
        assertTrue(photoChanges(photos, listOf("a", "b", "c")).isEmpty)
    }

    @Test
    fun removingAPhotoLeavesTheOthersNumbersAlone() {
        assertEquals(PhotoChanges(remove = listOf("b")), photoChanges(photos, listOf("a", "c")))
    }

    @Test
    fun reorderingSendsOnlyThePhotosThatMoved() {
        assertEquals(
            PhotoChanges(reorder = listOf("c" to 0, "a" to 2)),
            photoChanges(photos, listOf("c", "b", "a")),
        )
    }

    @Test
    fun keptPhotosAreNumberedFromZeroAfterARemovalAndAMove() {
        val gappy =
            listOf(
                ActivityImage("a", sortOrder = 0),
                ActivityImage("b", sortOrder = 4),
                ActivityImage("c", sortOrder = 9),
            )
        assertEquals(
            PhotoChanges(remove = listOf("b"), reorder = listOf("c" to 0, "a" to 1)),
            photoChanges(gappy, listOf("c", "a")),
        )
    }

    @Test
    fun unknownPhotosAreIgnored() {
        assertTrue(photoChanges(photos, listOf("a", "z", "b", "c")).isEmpty)
    }

    @Test
    fun movedClampsTheTarget() {
        assertEquals(listOf("c", "a", "b"), listOf("a", "b", "c").moved(2, 0))
        assertEquals(listOf("b", "c", "a"), listOf("a", "b", "c").moved(0, 9))
        assertEquals(listOf("a", "b"), listOf("a", "b").moved(5, 0))
    }
}
